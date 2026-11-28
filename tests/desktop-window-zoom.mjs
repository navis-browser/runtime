// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../embedder/modules/DesktopEngine.sys.mjs", import.meta.url), "utf8");
function part(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
}

test("an explicitly opened normal window has its own startup and private-mode facts", () => {
  const opened = [];
  const fixture = vm.runInNewContext(`
    const platformOpenedWindows = new WeakSet();
    class Runtime {
      #assertOpen() {}
      ${part("  getWindowState(", "  get ready()")}
    }
    new Runtime()
  `, {
    isPrivateWindow: window => window.private,
    normalizeURI: spec => ({ schemeIs: scheme => scheme === "chrome" && spec.startsWith("chrome:"), spec }),
    Services: { ww: { openWindow(owner, uri, name, features) {
      assert.equal(name, "_blank");
      assert.match(features, /resizable=yes/);
      const window = { document: {}, private: features.split(",").includes("private") };
      opened.push({ owner, uri, features, window });
      return window;
    } } },
  });
  const existing = { private: true, document: {} };
  const uri = "chrome://navis/content/main.xhtml";
  assert.equal(fixture.getWindowState(existing).openedByPlatform, false);
  assert.equal(fixture.openPlatformWindow({ ownerWindow: existing, uri }), true);
  assert.equal(opened[0].owner, existing);
  assert.equal(opened[0].uri, uri);
  assert.match(opened[0].features, /,non-private$/);
  assert.deepEqual(structuredClone(fixture.getWindowState(opened[0].window)),
    { private: false, openedByPlatform: true });
  fixture.openPlatformWindow({ ownerWindow: existing, uri, privateMode: true });
  assert.deepEqual(structuredClone(fixture.getWindowState(opened[1].window)),
    { private: true, openedByPlatform: true });
});

test("page zoom acts on the live Session and dispatches PDF viewer commands", () => {
  const calls = [];
  const classSource = `
    ${part("const PDF_ZOOM_MESSAGE =", "const zoom =")}
    class Session {
      #state; #browser;
      constructor(state, browser) { this.#state = state; this.#browser = browser; }
      #assertOpen() {}
      ${part("  zoomPage(", "  openFindInPage(")}
    }
    Session
  `;
  const Session = vm.runInNewContext(classSource, {
    zoom: { manager: {
      enlargeForBrowser: browser => calls.push(["in", browser]),
      reduceForBrowser: browser => calls.push(["out", browser]),
      setZoomForBrowser: (browser, scale) => calls.push(["set", browser, scale]),
    } },
  });
  const state = { crashed: false, pendingURL: null };
  const document = {
    documentPrincipal: { isContentPrincipal: true, URI: { spec: "https://example.invalid/" } },
    getActor(name) {
      assert.equal(name, "Pdfjs");
      return { sendAsyncMessage: message => calls.push(message) };
    },
  };
  const browser = { isConnected: true, browsingContext: { currentWindowGlobal: document } };
  const session = new Session(state, browser);
  for (const action of ["in", "out", "reset"]) assert.equal(session.zoomPage(action), true);
  assert.deepEqual(calls.splice(0), [["in", browser], ["out", browser], ["set", browser, 1]]);
  document.documentPrincipal.URI.spec = "resource://pdf.js/web/viewer.html";
  for (const action of ["in", "out", "reset"]) assert.equal(session.zoomPage(action), true);
  assert.deepEqual(calls.splice(0), ["PDFJS:ZoomIn", "PDFJS:ZoomOut", "PDFJS:ZoomReset"]);
  assert.throws(() => session.zoomPage("constructor"), /Unknown page zoom action/);
  state.pendingURL = "https://pending.invalid/";
  assert.equal(session.zoomPage("in"), false);
  state.pendingURL = null;
  state.crashed = true;
  assert.equal(session.zoomPage("out"), false);
  assert.deepEqual(calls, []);
});
