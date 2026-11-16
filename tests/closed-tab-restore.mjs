// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";

const source = await readFile(new URL("../embedder/modules/DesktopEngine.sys.mjs", import.meta.url), "utf8");
const start = source.indexOf("  async restoreClosedTab({ view })");
const end = source.indexOf("  async saveSessionState(", start);
assert.ok(start >= 0 && end > start);
const GET_VIEW_WINDOW = Symbol();
class EngineView {
  constructor(window) { this.window = window; this.session = null; }
  [GET_VIEW_WINDOW]() { return this.window; }
}

function fixture({ privateMode = false, empty = false, failOpen = false, wait = false } = {}) {
  const window = { privateMode, closed: false }, context = { releasing: false }, calls = [];
  const record = { url: "file:///tmp/local.html", index: 2 };
  let resume;
  const blocked = wait ? new Promise(resolve => { resume = resolve; }) : Promise.resolve();
  const Runtime = vm.runInNewContext(`class Runtime {
    #windows; #profileStore; closed = false;
    constructor(window, context, store) { this.#windows = new Map([[window, context]]); this.#profileStore = store; }
    #assertOpen() { if (this.closed) throw new Error("Closed Runtime"); }
    createSession({ view }) {
      calls.push("create");
      const session = {
        open(url) { calls.push(url); if (failOpen) throw new Error("Native load rejected"); },
        close() { calls.push("close"); view.session = null; },
      };
      view.session = session;
      return session;
    }
    ${source.slice(start, end)}
  }; Runtime;`, {
    EngineView, GET_VIEW_WINDOW, calls, failOpen,
    isPrivateWindow: value => value.privateMode,
    DesktopExtensionTabs: {
      moveSession(session, index) { assert.equal(index, 2); calls.push("move"); },
      unregisterSession(session, windowClosing) { assert.equal(windowClosing, true); calls.push("discard"); },
    },
  });
  const store = { async restoreClosedTab(restore) {
    calls.push("read"); await blocked;
    if (empty) return null;
    const result = restore(record); calls.push("consume"); return result;
  } };
  const runtime = new Runtime(window, context, store);
  return { runtime, window, context, calls, view: new EngineView(window), resume };
}

test("Runtime restores through its owned Session/View and returns a frozen position result", async () => {
  const f = fixture(), restored = await f.runtime.restoreClosedTab({ view: f.view });
  assert.ok(Object.isFrozen(restored));
  assert.equal(restored.session, f.view.session); assert.equal(restored.index, 2);
  assert.deepEqual(f.calls, ["read", "create", "file:///tmp/local.html", "move", "consume"]);
});

test("empty and private restores do not create Sessions; private windows never read the store", async () => {
  for (const options of [{ empty: true }, { privateMode: true }]) {
    const f = fixture(options);
    assert.equal(await f.runtime.restoreClosedTab({ view: f.view }), null);
    assert.deepEqual(f.calls, options.privateMode ? [] : ["read"]);
    assert.equal(f.view.session, null);
  }
});

test("invalid or stale window/View/Runtime rejects without consuming a record", async () => {
  const mutations = [
    f => { f.view = {}; },
    f => { f.view.session = {}; },
    f => { f.view.window = {}; },
    f => { f.context.releasing = true; },
    f => { f.window.closed = true; },
    f => { f.runtime.closed = true; },
  ];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f);
    await assert.rejects(f.runtime.restoreClosedTab({ view: f.view }));
    assert.deepEqual(f.calls, []);
  }
  for (const mutate of [...mutations.slice(1), f => { f.window.privateMode = true; }]) {
    const f = fixture({ wait: true }), pending = f.runtime.restoreClosedTab({ view: f.view });
    mutate(f); f.resume(); await assert.rejects(pending);
    assert.deepEqual(f.calls, ["read"], "Revalidate after waiting for the shared store queue");
  }
});

test("a native restoration failure releases its new Session without adding a new closed record", async () => {
  const f = fixture({ failOpen: true });
  await assert.rejects(f.runtime.restoreClosedTab({ view: f.view }), /Native load rejected/);
  assert.deepEqual(f.calls, ["read", "create", "file:///tmp/local.html", "discard", "close"]);
  assert.equal(f.view.session, null);
});

test("extension restoration shares the store operation and retains its original caller principal", async () => {
  const adapter = await readFile(new URL("../embedder/extensions/ext-sessions.js", import.meta.url), "utf8");
  const calls = [], window = {}, principal = {}, nativeTab = {}, converted = {};
  let available = true, present = true;
  const store = {
    async restoreClosedTab(restore, id) {
      calls.push(id);
      if (!present) return null;
      const value = restore({ windowId: 42, url: "https://closed.test/" });
      calls.push("consume"); return value;
    },
  };
  const scope = {
    ChromeUtils: { defineESModuleGetters(target) { Object.assign(target, {
      getDesktopProfileStore: () => store,
      DesktopExtensionTabs: {
        windows: [window],
        createTab(owner, url, active, caller) {
          assert.equal(owner, window); assert.equal(url, "https://closed.test/");
          assert.equal(active, true); assert.equal(caller, principal);
          calls.push("create"); return nativeTab;
        },
      },
    }); } },
    ExtensionAPIPersistent: class {}, ExtensionError: Error,
    EventManager: class { api() { return {}; } },
    windowTracker: { getId: () => 42, getCurrentWindow: () => available ? window : null },
    tabTracker: {},
  };
  vm.runInNewContext(adapter, scope);
  const api = new scope.sessions().getAPI({
    canAccessWindow: () => available, principal,
    extension: { tabManager: { convert(tab) { assert.equal(tab, nativeTab); return converted; } } },
  }).sessions;
  assert.equal((await api.restore()).tab, converted);
  assert.deepEqual(calls.splice(0), [null, "create", "consume"]);
  assert.equal((await api.restore("specific-id")).tab, converted);
  assert.deepEqual(calls.splice(0), ["specific-id", "create", "consume"]);
  available = false;
  await assert.rejects(api.restore(), /accessible browser window/);
  assert.deepEqual(calls.splice(0), [null]);
  present = false;
  await assert.rejects(api.restore("missing-id"), /missing-id/);
  assert.deepEqual(calls, ["missing-id"]);
});
