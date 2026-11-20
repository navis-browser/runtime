// SPDX-License-Identifier: MPL-2.0
// Run production deferral, navigation and persistence methods with native peers.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../embedder/modules/DesktopEngine.sys.mjs", import.meta.url), "utf8");
function section(first, last) {
  const start = source.indexOf(first), end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start, first);
  return source.slice(start, end);
}
const CREATE_BROWSER = Symbol(), BEGIN_CORE_NAVIGATION = Symbol(), UPDATE_CORE_NAVIGATION = Symbol(), GET_CORE_NAVIGATION_STATE = Symbol();
const normalizeURI = value => {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("Invalid URL");
  return { spec: new URL(value).href };
};
const { Runtime, Session } = vm.runInNewContext(`class Runtime {
  #sessions; #profileStore; closed = false;
  constructor(sessions, store) { this.#sessions = new Set(sessions); this.#profileStore = store; }
  #assertOpen() { if(this.closed) throw new Error("Closed Runtime"); }
  ${section("  async saveSessionState(", "  async clearSiteData(")}
}
class Session {
  #browser = null; #closed = false; #state; #runtime; #contextMenuRequest = null; #translations = null;
  hosts = 0; navigations = 0; fail = false;
  constructor() {
    this.#state = {url: "about:blank", pendingURL: null, navigationId: 0, loading: false, private: false};
    this.#runtime = {
      [GET_CORE_NAVIGATION_STATE]: () => this.#state,
      [BEGIN_CORE_NAVIGATION]: (session, command, url) => {
        assert.equal(command, "load"); Object.assign(this.#state, {url, navigationId: this.#state.navigationId + 1, loading: true});
        return this.#state.navigationId;
      },
      [UPDATE_CORE_NAVIGATION]: () => { this.#state.loading = false; },
    };
  }
  get state() { return this.#state; }
  #assertOpen() { if (this.#closed) throw new Error("Closed Session"); }
  #patchState(patch) { Object.assign(this.#state, patch); }
  #dismissContextMenu() { assert.fail("No context menu in this fixture"); }
  observeNavigation(url) {
    Object.assign(this.#state, {url, navigationId: this.#state.navigationId + 1, loading: true});
    this.#syncNavigationState();
  }
  ${section("  #syncNavigationState(extraPatch", "  #assertOpen() {\n    if (this.#closed || !this.#browser)")}
  [CREATE_BROWSER](options) {
    assert.equal(options.skipLoad, true);
    if (!this.#browser) { ++this.hosts; this.#browser = {}; }
  }
  loadUri(uri) {
    return this.#performCoreNavigation("load", normalizeURI(uri).spec, () => {
      ++this.navigations; if (this.fail) throw new Error("Native load failed");
    });
  }
  close() { this.#closed = true; }
  ${section("  open(uri,", "  close() {\n    if (this.#closed)")}
  ${section("  reload(", "  print() {")}
  ${section("  #performCoreNavigation(", "  #syncNavigationState(")}
}
({ Runtime, Session });`, { normalizeURI, CREATE_BROWSER, BEGIN_CORE_NAVIGATION, UPDATE_CORE_NAVIGATION,
  assert, GET_CORE_NAVIGATION_STATE, DEFAULT_TITLE: "New tab", Cr: { NS_ERROR_FAILURE: 1 } });

{
  const session = new Session();
  assert.equal(session.open("https://pending.invalid/a", { defer: true }), true);
  assert.equal(session.hosts, 1, "Prepare the real tab host before loading");
  assert.equal(session.navigations, 0);
  assert.deepEqual(structuredClone(session.state), {
    url: "about:blank", pendingURL: "https://pending.invalid/a", navigationId: 0, loading: false, private: false,
  }, "Restoration intent must not invent a navigation fact");
  session.open("https://different.invalid/", { defer: true });
  assert.equal(session.hosts, 1, "Preparing twice keeps the native tab identity");
  session.open("https://different.invalid/");
  assert.equal(session.navigations, 1); assert.equal(session.state.pendingURL, null);
  assert.equal(session.state.url, "https://different.invalid/");
  assert.throws(() => session.open("https://late.invalid/", { defer: true }), /unopened/);
}
{
  const session = new Session(); session.open("https://reload.invalid/", { defer: true });
  assert.equal(session.reload(), true); assert.equal(session.navigations, 1);
  assert.equal(session.state.url, "https://reload.invalid/"); assert.equal(session.state.pendingURL, null);
}
{
  const session = new Session();
  assert.throws(() => session.open("", { defer: true }));
  assert.equal(session.hosts, 0); assert.equal(session.state.pendingURL, null);
  session.open("https://failure.invalid/", { defer: true }); session.fail = true;
  assert.throws(() => session.open(session.state.pendingURL), /Native load failed/);
  assert.equal(session.state.pendingURL, null); assert.equal(session.state.loading, false);
  session.close(); assert.throws(() => session.open("https://closed.invalid/", { defer: true }), /closed/);
}
{
  const session = new Session(); session.open("https://queued.invalid/", { defer: true });
  session.observeNavigation("https://native-navigation.invalid/");
  assert.equal(session.state.pendingURL, null, "Engine-originated navigation must retire the queued address too");
  assert.equal(session.state.url, "https://native-navigation.invalid/");
}
function fixture() {
  const pending = new Session(), active = new Session();
  pending.open("https://pending.invalid/a", { defer: true }); active.open("https://active.invalid/");
  const saved = [], runtime = new Runtime([pending, active], { saveSessionState(entries) { saved.push(structuredClone(entries)); } });
  return { pending, active, saved, runtime, request: { sessions: [pending, active], selectedSession: active } };
}
{
  const f = fixture(); await f.runtime.saveSessionState(f.request);
  assert.deepEqual(f.saved, [[{ url: "https://pending.invalid/a", selected: false }, { url: "https://active.invalid/", selected: true }]]);
  assert.equal(f.pending.state.url, "about:blank");
}
for (const mutate of [
  f => { f.request.selectedSession = {}; },
  f => { f.request.sessions = []; },
  f => { f.request.sessions.push({state: {private: false}}); },
  f => { f.pending.state.private = true; },
  f => { f.runtime.closed = true; },
]) {
  const f = fixture(); mutate(f); await assert.rejects(f.runtime.saveSessionState(f.request));
  assert.equal(f.saved.length, 0, "Rejected input cannot mutate persisted state");
}
{
  const f = fixture(); f.pending.state.private = true; f.active.state.private = true;
  assert.equal(await f.runtime.saveSessionState(f.request), false); assert.equal(f.saved.length, 0);
}
console.log("Deferred first load: native host, navigation facts, replacement/failure and persistent/private state passed");
