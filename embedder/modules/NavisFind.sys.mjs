// SPDX-License-Identifier: MPL-2.0

import { FinderParent } from "resource://gre/modules/FinderParent.sys.mjs";

const PDF_VIEWER = "resource://pdf.js/web/viewer.html";
const MAX_QUERY_LENGTH = 8192;
const FIND_TIMEOUT_MS = 10_000;

function cancelled() {
  return new DOMException("The find document or request changed", "AbortError");
}

/** Owns a native finder, not document text, for one private browser binding. */
export class NavisFind {
  #browser;
  #available;
  #finder = null;
  #generation = 0;
  #query = "";
  #tail = Promise.resolve();
  #cancel = null;
  #closed = false;

  constructor(browser, available = () => true) {
    this.#browser = browser;
    this.#available = available;
  }

  #document() {
    if (this.#closed || !this.#available() || !this.#browser.isConnected ||
        this.#browser.navisNativePresentation === true) {
      throw cancelled();
    }
    const document = this.#browser.browsingContext?.currentWindowGlobal;
    if (!document) throw cancelled();
    return document;
  }

  #isCurrent(document, generation = this.#generation) {
    try {
      return generation === this.#generation && this.#document() === document;
    } catch {
      return false;
    }
  }

  #native() {
    return this.#finder ??= new FinderParent(this.#browser);
  }

  async open({ again = false, backwards = false } = {}) {
    if (typeof again !== "boolean" || typeof backwards !== "boolean") {
      throw new TypeError("Find requires boolean options");
    }
    const document = this.#document();
    const generation = this.#generation;
    const principal = document.documentPrincipal;
    if (principal?.isContentPrincipal && principal.URI?.spec === PDF_VIEWER) {
      const action = again ? backwards ? "previous" : "next" : "open";
      const handled = await document.getActor("Pdfjs").sendQuery("NavisPDF:Find", { action });
      if (!this.#isCurrent(document, generation) || handled !== true) throw cancelled();
      return Object.freeze({ presentation: "document", selection: "" });
    }
    const finder = this.#native();
    finder.onFindbarOpen();
    this.#browser.navisFindOpen = true;
    this.#translationFindState(true);
    const selection = await finder.getInitialSelection();
    if (!this.#isCurrent(document, generation)) throw cancelled();
    return Object.freeze({ presentation: "browser",
      selection: String(selection?.selectedText ?? "").slice(0, MAX_QUERY_LENGTH) });
  }

  search(query, { again = false, backwards = false } = {}) {
    if (typeof query !== "string" || query.length > MAX_QUERY_LENGTH ||
        typeof again !== "boolean" || typeof backwards !== "boolean") {
      throw new TypeError("Find requires a bounded string and boolean options");
    }
    const document = this.#document();
    if (document.documentPrincipal?.URI?.spec === PDF_VIEWER) {
      throw new TypeError("The PDF reader owns its find operation");
    }
    if (!query) {
      this.clear();
      return Promise.resolve(Object.freeze({ query, current: 0, total: 0, limit: 0, wrapped: false }));
    }
    if (!again || query !== this.#query) {
      this.#generation++;
      this.#cancel?.();
    }
    this.#query = query;
    const generation = this.#generation;
    const task = this.#tail.then(() => this.#search(document, generation, query, again, backwards));
    this.#tail = task.catch(() => {});
    return task;
  }

  async #search(document, generation, query, again, backwards) {
    if (!this.#isCurrent(document, generation)) throw cancelled();
    const finder = this.#native();
    let found = null, counts = null, settle;
    let completed = false;
    const result = new Promise((resolve, reject) => {
      settle = () => {
        if (!this.#isCurrent(document, generation)) {
          reject(cancelled());
          return;
        }
        if (!found || !counts) return;
        const total = Math.max(-1, Number.isSafeInteger(counts.total) ? counts.total : 0);
        resolve(Object.freeze({ query,
          current: Math.max(0, Number.isSafeInteger(counts.current) ? counts.current : 0),
          total,
          limit: Math.max(0, Number.isSafeInteger(counts.limit) ? counts.limit : 0),
          wrapped: found.result === Ci.nsITypeAheadFind.FIND_WRAPPED }));
      };
      this.#cancel = () => reject(cancelled());
    });
    // A cancelled result can precede the native IPC completion. Keep the queue
    // serialized until the native operation has stopped issuing its messages.
    result.catch(() => {});
    const cancel = this.#cancel;
    const listener = {
      onFindResult(value) { if (value.searchString === query) { found = value; settle(); } },
      onMatchesCountResult(value) { if (value.searchString === query) { counts = value; settle(); } },
      onHighlightFinished() {},
      onCurrentSelection() {},
    };
    const window = this.#browser.ownerDocument.defaultView;
    const timeout = window.setTimeout(() => {
      if (this.#cancel === cancel) this.#generation++;
      cancel();
    }, FIND_TIMEOUT_MS);
    finder.addResultListener(listener);
    try {
      finder.caseSensitive = false;
      finder.entireWord = false;
      finder.matchDiacritics = false;
      finder.onModalHighlightChange(false);
      finder.onHighlightAllChange(true);
      finder.onFindbarOpen();
      this.#browser.navisFindOpen = true;
      this.#translationFindState(true);
      await finder.doFind(again, {
        searchString: query, findBackwards: backwards, linksOnly: false, drawOutline: false,
      });
      if (!found) throw cancelled();
      const value = await result;
      // The native highlighter is lazy: its first construction can occur after
      // HighlightAllChange. Explicit highlighting also covers that first find.
      finder.highlight(true, query, false);
      completed = true;
      return value;
    } finally {
      window.clearTimeout(timeout);
      finder.removeResultListener(listener);
      if (this.#cancel === cancel) this.#cancel = null;
      if (!completed || !this.#isCurrent(document, generation)) {
        this.#clearNative(finder);
        if (this.#finder === finder) this.#finder = null;
      }
    }
  }

  #clearNative(finder = this.#finder) {
    if (!finder) return;
    try {
      finder.onHighlightAllChange(false);
      finder.removeSelection();
      finder.highlight(false, "", false);
      finder.onFindbarClose();
    } catch {
      // A destroyed frame has already discarded its native selection.
    }
  }

  clear({ focus = false } = {}) {
    this.#generation++;
    this.#query = "";
    this.#cancel?.();
    this.#clearNative();
    this.#finder = null;
    this.#browser.navisFindOpen = false;
    this.#translationFindState(false);
    if (focus && !this.#closed && this.#browser.isConnected) this.#browser.focus();
    return true;
  }

  #translationFindState(open) {
    try {
      this.#browser.browsingContext?.currentWindowGlobal?.getExistingActor?.("Translations")
        ?.sendAsyncMessage(open ? "Translations:FindBarOpen" : "Translations:FindBarClose");
    } catch (error) {
      if (!["NotFoundError", "InvalidStateError"].includes(error.name)) throw error;
    }
  }

  close() {
    if (this.#closed) return;
    this.clear();
    this.#closed = true;
    this.#finder = null;
  }
}
