/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const EVENTS = Object.freeze([
  "DOMUpdateBlockedRedirect",
  "DOMUpdateBlockedPopups",
]);

function webOrigin(principal) {
  if (!principal?.isContentPrincipal || principal.addonId) {
    return null;
  }
  const uri = principal.URI;
  return uri && (uri.schemeIs("https") || uri.schemeIs("http"))
    ? principal.originNoSuffix
    : null;
}

/** Projects Gecko's recorded blocks; Gecko still owns detection and replay. */
export class DesktopBlockedNavigation {
  #browser;
  #showRequest;
  #listener;
  #closed = false;
  #reported = new WeakMap();
  #pending = new Set();

  constructor(browser, showRequest) {
    this.#browser = browser;
    this.#showRequest = showRequest;
    this.#listener = event => {
      if (event.target === browser) {
        const kind = event.type === EVENTS[0] ? "redirect" : "popup";
        this.#inspect(kind).catch(error => {
          // A source document may disappear during the actor query.
          console.warn("Navis could not inspect a blocked navigation", error);
        });
      }
    };
    for (const event of EVENTS) {
      browser.addEventListener(event, this.#listener);
    }
  }

  close() {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    for (const event of EVENTS) {
      this.#browser.removeEventListener(event, this.#listener);
    }
  }

  async #inspect(kind) {
    const browser = this.#browser;
    const top = browser.browsingContext;
    const topWindow = top?.currentWindowGlobal;
    if (this.#closed || !browser.isConnected || !topWindow ||
        this.#pending.has(kind) || this.#reported.get(topWindow)?.has(kind)) {
      return;
    }
    const origin = webOrigin(topWindow.documentPrincipal);
    if (!origin) {
      return;
    }
    const blocker = browser.popupAndRedirectBlocker;
    this.#pending.add(kind);
    let record;
    try {
      record = kind === "redirect"
        ? await blocker.getBlockedRedirect()
        : (await blocker.getBlockedPopups())[0];
    } finally {
      this.#pending.delete(kind);
    }
    const source = record?.browsingContext;
    const sourceWindow = source?.currentWindowGlobal;
    const frameOrigin = webOrigin(sourceWindow?.documentPrincipal);
    if (!record || !frameOrigin || this.#closed || !browser.isConnected ||
        browser.browsingContext !== top || top.currentWindowGlobal !== topWindow ||
        source.top !== top || sourceWindow.innerWindowId !== record.innerWindowId) {
      return;
    }
    const target = kind === "redirect"
      ? record.redirectURISpec : record.popupWindowURISpec;
    let destinationOrigin;
    try {
      const uri = Services.io.newURI(target);
      if (uri.schemeIs("https") || uri.schemeIs("http")) {
        destinationOrigin = uri.prePath;
      } else if (kind === "popup" && target === "about:blank") {
        destinationOrigin = target;
      } else {
        return;
      }
    } catch {
      return;
    }
    const reported = this.#reported.get(topWindow) ?? new Set();
    reported.add(kind);
    this.#reported.set(topWindow, reported);
    let settled = false;
    this.#showRequest(Object.freeze({
      kind,
      origin,
      frameOrigin,
      destinationOrigin,
      respond: allow => {
        if (settled) {
          return false;
        }
        settled = true;
        if (allow !== true || this.#closed || !browser.isConnected ||
            browser.browsingContext !== top || top.currentWindowGlobal !== topWindow ||
            source.top !== top || source.currentWindowGlobal !== sourceWindow) {
          return false;
        }
        if (kind === "redirect") {
          blocker.unblockRedirect(source, record.innerWindowId, target);
        } else {
          blocker.unblockPopup(source, record.innerWindowId, record.reportIndex);
        }
        return true;
      },
    }));
  }
}
