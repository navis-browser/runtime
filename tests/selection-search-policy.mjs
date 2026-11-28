// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import {classifyAddressInput, projectSelectionSearch} from "../embedder/modules/DesktopAddressInput.sys.mjs";
const provider = {id: "custom", name: "My engine"};
const selected = text => ({text, password: false, hasSelection: true});
assert.deepEqual(projectSelectionSearch(selected(" hello "), provider), {
  text: "hello", providerId: "custom", providerName: "My engine", excerpt: "hello",
});
assert.equal(projectSelectionSearch({...selected("secret"), password: true}, provider), null);
assert.equal(projectSelectionSearch({...selected("hello"), hasSelection: false}, provider), null);
assert.equal(projectSelectionSearch(selected(" "), provider), null);
assert.equal(projectSelectionSearch(selected("x".repeat(8193)), provider), null);
const long = projectSelectionSearch(selected("字".repeat(100)), provider);
assert.equal(long.text.length, 100);
assert.equal(long.excerpt.length, 41);
assert.equal(projectSelectionSearch(selected("https://example.com"), provider).text, "https://example.com");
assert.equal(classifyAddressInput("https://example.com").kind, "url");
assert.deepEqual(classifyAddressInput("你好 world"), {kind: "search", query: "你好 world"});

const engine = await readFile(new URL("../embedder/modules/DesktopEngine.sys.mjs", import.meta.url), "utf8");
const start = engine.indexOf("  openSelectedText(session, text) {");
const end = engine.indexOf("  get appearanceSettings()", start);
assert.ok(start >= 0 && end > start);
const opens = [];
const ownerWindow = {};
const browser = { documentGlobal: ownerWindow };
const principal = {};
const GET_BROWSER = Symbol(), OPEN_FROM_GECKO = Symbol();
const runtime = vm.runInNewContext(`new class {
  #assertOpen() {}
  #assertOwnedSession() {}
  searchText(text, { providerId, privateMode }) {
    assert.equal(text, "sample text");
    assert.equal(providerId, "custom");
    assert.equal(privateMode, true);
    return { url: "https://example.com/?q=sample+text" };
  }
  [OPEN_FROM_GECKO](request) {
    opens.push(request);
    return request.ownerWindow === ownerWindow ? {} : null;
  }
  ${engine.slice(start, end)}
}()`, {
  assert, GET_BROWSER, OPEN_FROM_GECKO, opens, ownerWindow,
  selectedTextURL: text => text === "https://example.com/" ? text : null,
  Ci: { nsIBrowserDOMWindow: { OPEN_NEW: 0, OPEN_NEWTAB_FOREGROUND: 6 } },
  Services: {
    io: { newURI: spec => ({ spec }) },
    scriptSecurityManager: { getSystemPrincipal: () => principal },
  },
});
const session = { [GET_BROWSER]: () => browser, state: { private: true } };
assert.equal(runtime.searchSelectedText(session, "sample text", "custom"), true);
assert.equal(runtime.openSelectedText(session, "https://example.com/"), true);
assert.deepEqual(opens.map(request => request.uri.spec), ["https://example.com/?q=sample+text", "https://example.com/"]);
assert.ok(opens.every(request => request.openerBrowser === browser && request.triggeringPrincipal === principal));
console.log("Selection search policy: focused assertions passed");
