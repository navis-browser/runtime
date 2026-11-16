// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import {selectedTextURL} from "../embedder/modules/DesktopAddressInput.sys.mjs";
import {installSelectionURIFixture} from "./fixtures/selection-url-environment.mjs";
await installSelectionURIFixture();
const source = await readFile(new URL("../gecko/mobile/shared/actors/ContentDelegateChild.sys.mjs", import.meta.url), "utf8");
const Child = vm.runInNewContext(source.replace(/^import.*;\n/gmu, "").replace("export class ContentDelegateChild", "class ContentDelegateChild") + "\nContentDelegateChild;", {
  GeckoViewActorChild: class {static initLogging() {return {debug() {}, warn() {}};}},
  ChromeUtils: {
    defineESModuleGetters(target) {Object.assign(target, {selectedTextURL,
      E10SUtils: {wrapHandlingUserInput: (_win, _trusted, run) => run()},
      WebNavigationFrames: {getFrameId: () => 0}});},
    getClassName: () => "HTMLDivElement",
  },
  Services,
  URL,
});
function fixture(text = "https://example.com/original", kind = "text") {
  const opened = [], messages = [];
  let selected = text;
  const win = {
    getSelection: () => ({toString: () => selected}),
    HTMLTextAreaElement: {isInstance: node => node.kind === "textarea"},
    HTMLInputElement: {isInstance: node => ["input", "password"].includes(node.kind), [Symbol.hasInstance]: () => false},
    HTMLMediaElement: {isInstance: () => false},
    open: (...args) => opened.push(args),
    location: {href: "https://origin.example/"},
  };
  const document = {defaultView: win, baseURIObject: {displaySpec: win.location.href},
    location: win.location, queryCommandEnabled: () => true};
  win.document = document;
  const target = {kind, ownerDocument: document, isConnected: true, nodeType: 1,
    hasAttribute: () => false, getAttribute: () => null, parentNode: null,
    mozIsTextField: () => true, type: kind === "password" ? "password" : "text",
    value: text, selectionStart: 0, selectionEnd: text.length};
  const child = new Child(); child.contentWindow = win;
  child.sendAsyncMessage = (name, data) => messages.push({name, data});
  Services.focus = {focusedElement: target};
  function show(caret = false) {
    child.handleEvent(caret ? {type:"mozcaretstatechanged", isTrusted:true, collapsed:false, reason:"releasecaret"}
      : {type:"contextmenu", isTrusted:true, defaultPrevented:false, pointerType:"touch", composedTarget:target, preventDefault() {}});
  }
  show();
  const token = messages.at(-1).data.targetToken;
  return {child, win, document, target, opened, messages, show, select: value => {selected = value;},
    execute: (id = "open-selection-new-tab", override = token) => child.receiveMessage({name:"NavisAndroid:ContextAction", data:{token:override, command:id}})};
}
for (const change of ["selection", "hidden", "removed", "adopted"]) {
  test(`Android selected URL snapshot survives ${change} and consumes its token`, async () => {
    const f = fixture();
    assert.ok(f.messages.at(-1).data.pageActions.some(action => action.id === "open-selection-new-tab"));
    f.select("https://changed.example/");
    if (change === "hidden") f.target.hidden = true;
    if (change === "removed") f.target.isConnected = false;
    if (change === "adopted") f.target.ownerDocument = {};
    assert.equal((await f.execute()).handled, true);
    assert.deepEqual(f.opened, [["https://example.com/original", "_blank", "noopener"]]);
    assert.equal((await f.execute()).handled, false);
  });
}
test("Android caret and editable selections use the ordinary action channel", () => {
  const f = fixture("例子.中国/路径", "input"); f.show(true);
  assert.ok(f.messages.at(-1).data.pageActions.some(action => action.id === "open-selection-new-tab"));
});
test("Android passwords, invalid text and stale documents cannot open", async () => {
  for (const [text, kind] of [["https://example.com", "password"], ["alice@example.com", "text"], ["example.com other.com", "text"]]) {
    const f = fixture(text, kind);
    assert.ok(!f.messages.at(-1).data.pageActions.some(action => action.id === "open-selection-new-tab"));
    assert.equal((await f.execute()).handled, false);
  }
  const f = fixture(); f.win.document = {};
  assert.equal((await f.execute()).handled, false); assert.equal(f.opened.length, 0);
});
