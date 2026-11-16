// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../embedder/modules/DesktopEngine.sys.mjs", import.meta.url), "utf8");
function section(first, last) {
  const start = source.indexOf(first), end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start, first);
  return source.slice(start, end);
}
const SET_LINK_STATUS = Symbol(), SET_SESSION_ACTIVE = Symbol(), SET_VIEW_STATE = Symbol();
const { install, Session } = vm.runInNewContext(`
  ${section("function callDelegate(", "function freezeMediaState(")}
  ${section("function installDesktopLinkStatus(", "function isPrivateWindow(")}
  class Session {
    #closed = false; #active = false; #view = null; #state = {}; #contentDelegate;
    constructor(delegate) { this.#contentDelegate = delegate; }
    close() { this.#closed = true; }
    ${section("  [SET_SESSION_ACTIVE](active)", "  [GET_CORE_SESSION_ID]()")}
  }
  ({install: installDesktopLinkStatus, Session});`, {
  SET_LINK_STATUS, SET_SESSION_ACTIVE, SET_VIEW_STATE,
  Ci: {nsIInterfaceRequestor: "requestor", nsIAppWindow: "app-window"},
  ChromeUtils: {generateQI: () => function() { return this; }}, console,
});

test("native window bridge forwards link status, preserves tooltip ownership and restores its previous interface", () => {
  const calls = [], previous = {showTooltip: (...args) => calls.push(args), hideTooltip: () => calls.push("hide")};
  const app = {XULBrowserWindow: previous};
  const owner = {docShell: {treeOwner: {
    QueryInterface(type) { assert.equal(type, "requestor"); return this; },
    getInterface(type) { assert.equal(type, "app-window"); return app; },
  }}};
  const links = [], release = install(owner, value => links.push(value));
  app.XULBrowserWindow.setOverLink("https://example.test/完整?query=1#section");
  app.XULBrowserWindow.setOverLink("");
  assert.deepEqual(links, ["https://example.test/完整?query=1#section", ""]);
  app.XULBrowserWindow.showTooltip(1, 2, "title", "ltr", owner);
  app.XULBrowserWindow.hideTooltip();
  assert.deepEqual(calls, [[1, 2, "title", "ltr", owner], "hide"]);
  release(); release(); assert.equal(app.XULBrowserWindow, previous);
  const releaseOther = install(owner, () => {}), replacement = {};
  app.XULBrowserWindow = replacement; releaseOther();
  assert.equal(app.XULBrowserWindow, replacement, "Cleanup cannot remove a later native owner");
});

test("ContentDelegate receives immutable bounded text, clears on deactivation and ignores a closed Session", () => {
  const values = [], session = new Session({onLinkHovered(value) { assert.equal(Object.isFrozen(value), true); values.push(value.url); }});
  const url = "https://example.test/" + "path/".repeat(500) + "?complete=1#end";
  session[SET_LINK_STATUS](url);
  assert.equal(values[0], url, "Do not replace the full target with just its origin");
  session[SET_SESSION_ACTIVE](false); assert.equal(values.at(-1), "");
  session[SET_LINK_STATUS]("x".repeat(65537)); assert.equal(values.at(-1), "");
  session[SET_LINK_STATUS]({spec: "secret native object"}); assert.equal(values.at(-1), "");
  const count = values.length; session.close(); session[SET_LINK_STATUS](url);
  assert.equal(values.length, count);
  assert.doesNotThrow(() => new Session(null)[SET_LINK_STATUS](url));
});
