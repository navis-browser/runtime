// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import vm from "node:vm";

const source = await readFile(new URL("../embedder/modules/DesktopExtensionTabs.sys.mjs", import.meta.url), "utf8");
const saved = [];
const domWindow = {
  OPEN_NEW: 0,
  OPEN_NEWTAB_BACKGROUND: 5,
  OPEN_NEWTAB_FOREGROUND: 6,
  OPEN_NEWTAB_AFTER_CURRENT: 7,
};
const registry = vm.runInNewContext(source.replace(/^import .*;\n/gm, "").replace("export const", "const") + "\nDesktopExtensionTabs;", {
  EventEmitter, TextEncoder, console,
  Ci: { nsIBrowserDOMWindow: domWindow },
  Services: { io: { newURI: spec => ({ spec }) } },
  PrivateBrowsingUtils: { isBrowserPrivate: () => false },
  getDesktopProfileStore: () => ({ addClosedTab(row) { saved.push(structuredClone(row)); return Promise.resolve(); } }),
});
const window = { docShell: {outerWindowID: 42} }, runtime = {};
const sessions = ["first", "selected", "third"].map(name => ({
  state: {pendingURL: `https://${name}.invalid/`, url: "about:blank", title: "", private: false},
}));
const tabs = sessions.map(session => registry.registerSession(session, runtime, {
  documentGlobal: window, isConnected: false, getAttribute: () => "", currentURI: {spec: "about:blank"},
}));
assert.deepEqual([...registry.tabsForWindow(window)], tabs, "Pending hosts have complete stable tab order");
assert.ok(tabs.every((tab, i) => tab.index === i && tab.label === sessions[i].state.pendingURL));
assert.equal(registry.activateSession(sessions[1]), true);
assert.equal(registry.activeTabForWindow(window), tabs[1]);
assert.equal(registry.registerSession(sessions[0], runtime, tabs[0].browser), tabs[0]);
assert.equal(registry.tabsForWindow(window).length, 3, "Starting a load keeps the same identity");
registry.unregisterSession(sessions[0]);
assert.equal(saved[0].url, "https://first.invalid/", "Recently closed pending tabs retain their intended address");
sessions[2].state.private = true;
registry.unregisterSession(sessions[2]); assert.equal(saved.length, 1, "Private pending tabs do not enter durable history");

for (const url of ["file:///tmp/local.pdf", "navis://newtab/", "NAVIS://settings/", "about:blank", "javascript:alert(1)", "data:text/html,test"]) {
  const session = { state: { url, title: "Fixture", private: false } };
  const browser = { documentGlobal: window, isConnected: false, getAttribute: () => "", currentURI: { spec: url } };
  registry.registerSession(session, runtime, browser);
  registry.moveSession(session, 0);
  assert.equal(registry.tabsForWindow(window)[0].session, session);
  const prior = saved.length;
  registry.unregisterSession(session);
  assert.equal(saved.length, prior + Number(/^(file|navis):/i.test(url)), url);
  if (saved.length > prior) assert.equal(saved.at(-1).url, url);
}
{
  const session = { state: { url: "https://window-close.invalid/", title: "", private: false } };
  registry.registerSession(session, runtime, { documentGlobal: window, isConnected: false });
  const prior = saved.length;
  registry.unregisterSession(session, true);
  assert.equal(saved.length, prior, "Window teardown must not populate recently closed tabs");
}

// Keep permission checks in the inherited public getter; override only its data.
const adapter = await readFile(new URL("../embedder/extensions/ext-navis.js", import.meta.url), "utf8");
const start = adapter.indexOf("  class Tab extends TabBase {"), end = adapter.indexOf("  /** Stores action state", start);
assert.ok(start > 0 && end > start);
class TabBase {
  constructor(tab) { this.nativeTab = tab; this.permission = false; }
  get _url() { return this.nativeTab.browser.currentURI.spec; }
  get _uri() { return this.nativeTab.browser.currentURI; }
  get url() { return this.permission ? this._url : undefined; }
}
const Tab = vm.runInNewContext(adapter.slice(start, end) + "\nTab;", {
  TabBase, Services: {io: {newURI: spec => ({spec})}},
});
const wrapper = new Tab(tabs[1]);
assert.equal(wrapper.url, undefined, "A pending address cannot bypass tab permission");
wrapper.permission = true;
assert.equal(wrapper.url, "https://selected.invalid/");
assert.equal(wrapper._uri.spec, wrapper.url, "Host permission matching sees the intended origin");
sessions[1].state.pendingURL = null; tabs[1].browser.currentURI = {spec: "https://loaded.invalid/"};
assert.equal(wrapper.url, "https://loaded.invalid/");
wrapper.permission = false; assert.equal(wrapper.url, undefined);

const opens = [];
window.browserDOMWindow = {
  openURI(uri, openerInfo, where, flags, principal, policyContainer) {
    opens.push({ uri, openerInfo, where, flags, principal, policyContainer });
    const browsingContext = {};
    const session = { state: { url: uri.spec, private: false } };
    registry.registerSession(session, runtime, { documentGlobal: window, browsingContext });
    return browsingContext;
  },
};
const principal = {};
const resultURL = "https://search.invalid/?q=test";
const resultTab = registry.createTab(window, resultURL, true, principal, { afterCurrent: true });
assert.equal(resultTab.session.state.url, resultURL);
registry.createTab(window, resultURL, true, principal);
registry.createTab(window, resultURL, false, principal);
assert.deepEqual(opens.map(open => open.where), [
  domWindow.OPEN_NEWTAB_AFTER_CURRENT,
  domWindow.OPEN_NEWTAB_FOREGROUND,
  domWindow.OPEN_NEWTAB_BACKGROUND,
]);
assert.ok(opens.every(open => open.principal === principal && open.openerInfo === null));
console.log("Pending extension tabs: inventory/order, stable identity, private/recent close and inherited URL permissions passed");
