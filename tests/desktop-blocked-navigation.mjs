// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { DesktopBlockedNavigation } from "../embedder/modules/DesktopBlockedNavigation.sys.mjs";

const uri = value => {
  const parsed = new URL(value);
  return { prePath: parsed.origin, schemeIs: scheme => parsed.protocol === `${scheme}:` };
};
globalThis.Services = { io: { newURI: uri } };
const principal = value => ({
  isContentPrincipal: true,
  URI: uri(value),
  originNoSuffix: new URL(value).origin,
});
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(kind = "redirect") {
  const requests = [], calls = [];
  const top = { currentWindowGlobal: { documentPrincipal: principal("https://account.example.com") } };
  top.top = top;
  const source = { top, currentWindowGlobal: {
    innerWindowId: 7, documentPrincipal: principal("https://passport.example.com"),
  } };
  const record = { browsingContext: source, innerWindowId: 7,
    redirectURISpec: "https://console.example.com/?secret=fixture",
    popupWindowURISpec: "https://console.example.com/?secret=fixture", reportIndex: 2 };
  const blocker = {
    getBlockedRedirect: async () => record,
    getBlockedPopups: async () => [record],
    unblockRedirect: (...args) => calls.push(["redirect", ...args]),
    unblockPopup: (...args) => calls.push(["popup", ...args]),
  };
  const browser = Object.assign(new EventTarget(), {
    browsingContext: top, isConnected: true, popupAndRedirectBlocker: blocker,
  });
  const adapter = new DesktopBlockedNavigation(browser, request => requests.push(request));
  const update = async () => {
    browser.dispatchEvent(new Event(kind === "redirect" ? "DOMUpdateBlockedRedirect" : "DOMUpdateBlockedPopups"));
    await tick();
  };
  return { browser, top, source, record, blocker, requests, calls, adapter, update };
}

for (const kind of ["redirect", "popup"]) {
  const f = fixture(kind);
  await f.update(); await f.update();
  assert.equal(f.requests.length, 1, "Repeated notifications offer one request per document and kind");
  const r = f.requests[0];
  assert.ok(Object.isFrozen(r));
  assert.equal(r.frameOrigin, "https://passport.example.com");
  assert.equal(r.destinationOrigin, "https://console.example.com", "Display data excludes the secret query");
  assert.deepEqual(f.calls, [], "Detection does not replay anything");
  assert.equal(r.respond(true), true);
  assert.deepEqual(f.calls, [[kind, f.source, 7,
    kind === "redirect" ? f.record.redirectURISpec : 2]]);
  assert.equal(r.respond(true), false, "An answer is consumed once");
  f.adapter.close(); f.adapter.close();
}
for (const decision of [false, undefined, "allow", 1]) {
  const f = fixture(); await f.update();
  assert.equal(f.requests[0].respond(decision), false);
  assert.deepEqual(f.calls, []);
  f.adapter.close();
}
for (const invalidate of [
  f => { f.source.currentWindowGlobal = { ...f.source.currentWindowGlobal, innerWindowId: 8 }; },
  f => { f.top.currentWindowGlobal = { ...f.top.currentWindowGlobal }; },
  f => { f.source.top = {}; },
  f => { f.browser.browsingContext = {}; },
  f => { f.browser.isConnected = false; },
  f => f.adapter.close(),
]) {
  const f = fixture(); await f.update(); invalidate(f);
  assert.equal(f.requests[0].respond(true), false, "Stale and closed source cannot be replayed");
  assert.deepEqual(f.calls, []);
  f.adapter.close();
}
for (const invalidate of [
  f => { f.record.innerWindowId = 9; },
  f => { f.source.currentWindowGlobal.documentPrincipal.addonId = "extension@example.com"; },
  f => { f.top.currentWindowGlobal.documentPrincipal.isContentPrincipal = false; },
  f => { f.record.redirectURISpec = "javascript:alert(1)"; },
  f => { f.record.redirectURISpec = "file:///etc/passwd"; },
  f => { f.record.redirectURISpec = "navis://settings/"; },
]) {
  const f = fixture(); invalidate(f); await f.update();
  assert.deepEqual(f.requests, []);
  f.adapter.close();
}
{
  const f = fixture();
  let resolve;
  f.blocker.getBlockedRedirect = () => new Promise(r => { resolve = r; });
  const update = f.update();
  await tick(); f.top.currentWindowGlobal = { ...f.top.currentWindowGlobal };
  resolve(f.record); await update;
  assert.deepEqual(f.requests, [], "A document change during the actor query rejects the result");
  f.adapter.close();
}
{
  const f = fixture(); await f.update();
  f.top.currentWindowGlobal = { ...f.top.currentWindowGlobal };
  await f.update();
  assert.equal(f.requests.length, 2, "A new page can report its own blocked navigation");
  f.adapter.close(); await f.update();
  assert.equal(f.requests.length, 2, "Closing removes listeners");
}
console.log("PASS blocked-navigation adapter: native replay, explicit consent, deduplication, source/top races, shutdown and scheme boundaries");
