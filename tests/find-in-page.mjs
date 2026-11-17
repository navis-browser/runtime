// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

function fixture() {
  const calls = [], natives = [];
  let current = { documentPrincipal: { isContentPrincipal: true, URI: { spec: "https://example.test/" } } };
  class Finder {
    constructor() { this.listeners = new Set(); natives.push(this); }
    addResultListener(x) { this.listeners.add(x); }
    removeResultListener(x) { this.listeners.delete(x); }
    onFindbarOpen() { calls.push("open"); }
    onFindbarClose() { calls.push("close"); }
    onModalHighlightChange() {}
    onHighlightAllChange(x) { calls.push(["highlight", x]); }
    removeSelection() { calls.push("remove"); }
    highlight(enabled, query) { calls.push(["native-highlight", enabled, query]); }
    async getInitialSelection() { return { selectedText: "中文" }; }
    async doFind(again, options) {
      calls.push({ again, ...options });
      if (this.wait) await this.wait;
      for (const listener of this.listeners) {
        listener.onFindResult({ searchString: options.searchString, result: 0 });
        listener.onMatchesCountResult({ searchString: options.searchString, current: 2, total: 3, limit: 1000 });
      }
    }
  }
  const browser = { isConnected: true, ownerDocument: { defaultView: { setTimeout, clearTimeout } }, focus() { calls.push("focus"); },
    browsingContext: { get currentWindowGlobal() { return current; } } };
  const source = fs.readFileSync(new URL("../embedder/modules/NavisFind.sys.mjs", import.meta.url), "utf8")
    .replace(/^import .*;\n/m, "").replace("export class NavisFind", "class NavisFind");
  const realm = { FinderParent: Finder, DOMException, Ci: { nsITypeAheadFind: { FIND_WRAPPED: 2 } } };
  const C = vm.runInNewContext(source + "\nNavisFind", realm);
  const find = new C(browser);
  return { find, browser, calls, natives, replace() { current = {}; },
    pdf(reply = async () => true) { current = { documentPrincipal: { isContentPrincipal: true, URI: { spec: "resource://pdf.js/web/viewer.html" } },
      getActor(name) { assert.equal(name, "Pdfjs"); return { async sendQuery(name, data) { calls.push([name, data.action]); return reply(); } }; } }; } };
}

test("find opens with native selection and returns frozen plain counts", async () => {
  const f = fixture();
  assert.equal((await f.find.open()).selection, "中文");
  const result = await f.find.search("  中文  ");
  assert.equal(result.query, "  中文  ");
  assert.equal(result.current, 2); assert.equal(result.total, 3);
  assert.ok(Object.isFrozen(result));
  assert.ok(f.calls.some(x => x[0] === "native-highlight" && x[1] && x[2] === "  中文  "));
  assert.equal(f.natives[0].listeners.size, 0);
  await f.find.search("  中文  ", { again: true, backwards: true });
  assert.ok(f.calls.some(x => x.again && x.findBackwards));
  f.find.clear({ focus: true });
  assert.ok(f.calls.includes("remove")); assert.ok(f.calls.includes("focus"));
});

test("rapid repeated next commands retain every requested native step", async () => {
  const f = fixture(); await f.find.search("term");
  await Promise.all([f.find.search("term", { again: true }), f.find.search("term", { again: true })]);
  assert.equal(f.calls.filter(x => x.again).length, 2);
});

test("clear or navigation rejects in-flight results and removes listeners", async () => {
  for (const invalidate of [f => f.find.clear(), f => f.replace(), f => f.find.close()]) {
    const f = fixture(); await f.find.open();
    let release; f.natives[0].wait = new Promise(resolve => { release = resolve; });
    const result = f.find.search("secret"); const rejected = assert.rejects(result, { name: "AbortError" });
    await new Promise(setImmediate); invalidate(f); release(); await rejected;
    assert.equal(f.natives[0].listeners.size, 0);
  }
});

test("new queries supersede queued work without mixing repeated query counts", async () => {
  const f = fixture(); await f.find.open();
  let release; f.natives[0].wait = new Promise(resolve => { release = resolve; });
  const first = f.find.search("a"); const rejected = assert.rejects(first, { name: "AbortError" });
  await new Promise(setImmediate);
  const second = f.find.search("b"); const skipped = assert.rejects(second, { name: "AbortError" });
  const last = f.find.search("a"); release();
  await Promise.all([rejected, skipped]); assert.equal((await last).query, "a");
});

test("invalid input, native presentation and closed bindings fail before searching", async () => {
  const f = fixture();
  for (const query of [null, 2, "x".repeat(8193)]) assert.throws(() => f.find.search(query), { name: "TypeError" });
  f.browser.navisNativePresentation = true;
  assert.throws(() => f.find.search("x"), { name: "AbortError" });
  f.browser.navisNativePresentation = false; f.find.close(); f.find.close();
  assert.throws(() => f.find.search("x"), { name: "AbortError" });
  assert.equal(f.natives.length, 0);
});

test("PDF open and next/previous use only the authenticated reader actor", async () => {
  const f = fixture(); f.pdf();
  assert.equal((await f.find.open()).presentation, "document");
  await f.find.open({ again: true }); await f.find.open({ again: true, backwards: true });
  assert.deepEqual(f.calls, [["NavisPDF:Find", "open"], ["NavisPDF:Find", "next"], ["NavisPDF:Find", "previous"]]);
  assert.throws(() => f.find.search("reader"), /PDF reader/);
  assert.equal(f.natives.length, 0);
});

test("clear invalidates a pending reader open and rejects invalid options", async () => {
  const f = fixture(); let finish;
  f.pdf(() => new Promise(resolve => { finish = resolve; }));
  const pending = f.find.open(); const rejected = assert.rejects(pending, { name: "AbortError" });
  f.find.clear(); finish(true); await rejected;
  await assert.rejects(f.find.open({ again: 1 }), { name: "TypeError" });
});
