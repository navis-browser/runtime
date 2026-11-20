// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {selectedTextURL} from "../embedder/modules/DesktopAddressInput.sys.mjs";
import {installSelectionURIFixture} from "./fixtures/selection-url-environment.mjs";
await installSelectionURIFixture();

async function actorClass(name, globals) {
  const source = await readFile(
    new URL(`../embedder/components/${name}.sys.mjs`, import.meta.url),
    "utf8",
  );
  return vm.runInNewContext(
    source.replace(/^import[\s\S]*?;\n/gmu, "")
      .replace(`export class ${name}`, `class ${name}`) + `\n${name};`,
    globals,
    { timeout: 1000 },
  );
}

const Child = await actorClass("DesktopContextMenuChild", {
  JSWindowActorChild: class {},
  selectedTextURL,
  E10SUtils: { wrapHandlingUserInput: (_window, _active, run) => run() },
  ContentDOMReference: { get: () => ({}) },
  Ci: {nsIDocumentViewerEdit: {COPY_IMAGE_DATA:4, COPY_IMAGE_HTML:2}},
  console,
});
const Parent = await actorClass("DesktopContextMenuParent", {
  JSWindowActorParent: class {},
  projectDesktopCopiedLink: value => value,
  Cc: { "@mozilla.org/widget/clipboardhelper;1": {
    getService: () => ({ copyString(value, manager) { manager.copied.push(value); } }),
  } },
  Ci: { nsIClipboardHelper: {} },
});

async function menu(kind = "link", selected = "", imageState = {}) {
  const opened = [], edits = [], images = [];
  let commandNode = null;
  const window = {
    URL,
    open: (...args) => opened.push(args),
    getSelection: () => ({ isCollapsed: !selected, toString: () => selected }),
    HTMLAnchorElement: { isInstance: node => node?.kind === "link" },
    HTMLAreaElement: { isInstance: () => false },
    HTMLImageElement: { isInstance: node => node?.kind === "image" },
    HTMLMediaElement: { isInstance: node => node?.kind === "media" },
    HTMLVideoElement: { isInstance: node => node?.kind === "media" },
    HTMLInputElement: { isInstance: () => false },
    HTMLTextAreaElement: { isInstance: () => false },
  };
  const document = {
    documentURIObject: { scheme: "https" },
    baseURI: "https://origin.example/",
    defaultView: window,
    queryCommandEnabled: () => false,
    execCommand: command => edits.push(command),
  };
  window.document = document;
  const target = {
    kind, nodeType: 1, ELEMENT_NODE: 1, TEXT_NODE: 3,
    ownerDocument: document, documentGlobal: window, isConnected: true,
    href: "https://link.example/original",
    src: "https://media.example/original", textContent: "Hover link",
    complete: true, naturalWidth: 2,
    ...imageState,
    paused: true, muted: false, controls: false,
    isContentEditable: kind === "editable",
    pause() { this.paused = true; },
    play() { this.paused = false; },
  };
  const child = new Child(), parent = new Parent();
  const shown = [], childResults = [];
  parent.manager = {
    isCurrentGlobal: true, browsingContext: { id: 1 }, copied: [],
    rootFrameLoader: { ownerElement: {
      documentGlobal: { mozInnerScreenX: 0, mozInnerScreenY: 0 },
      desktopEmbedderContextMenu: (_actor, data) => shown.push(data),
    } },
  };
  child.contentWindow = window;
  child.docShell = {docViewer: {QueryInterface() {return this;},
    setCommandNode(node) {commandNode = node;},
    copyImage(flags) {images.push({target:commandNode,flags});}}};
  child.sendAsyncMessage = (name, data) => parent.receiveMessage({ name, data });
  parent.sendAsyncMessage = (name, data) => {
    childResults.push(child.receiveMessage({ name, data }));
  };
  function show() {
    child.handleEvent({
      type: "contextmenu", isTrusted: true, defaultPrevented: false,
      composedTarget: target, screenX: 10, screenY: 10, clientX: 10, clientY: 10,
      preventDefault() {}, stopPropagation() {},
    });
  }
  show();
  await new Promise(setImmediate);
  assert.equal(shown.length, 1);
  const token = shown[0].token;
  return {
    child, parent, target, document, window, opened, edits, shown, childResults, images,
    get commandNode() {return commandNode;},
    show, token, select: value => { selected = value; },
    execute: command => parent.execute(token, command),
  };
}

for (const kind of ["link", "image", "media"]) {
  for (const change of ["hidden", "removed", "adopted"]) {
    test(`${kind} address snapshot survives ${change} target`, async () => {
      const f = await menu(kind);
      const expected = kind === "link" ? f.target.href : f.target.src;
      f.target.href = f.target.src = "https://changed.example/";
      if (change === "hidden") f.target.hidden = true;
      if (change === "removed") f.target.isConnected = false;
      if (change === "adopted") {
        f.target.ownerDocument = {
          defaultView: { open() { assert.fail("Opened under the adopted document"); } },
        };
      }
      assert.equal(f.execute(`open-${kind}-new-tab`), true);
      assert.equal(f.childResults.at(-1), true);
      assert.deepEqual(f.opened, [[expected, "_blank", "noopener"]]);
      assert.equal(f.execute(`open-${kind}-new-tab`), false);
    });
  }
}

test("copy address remains independent of the original target", async () => {
  const f = await menu();
  f.target.isConnected = false;
  assert.equal(f.execute("copy-link-address"), true);
  assert.deepEqual(f.parent.manager.copied, ["https://link.example/original"]);
  assert.equal(f.execute("copy-link-address"), false);
});

test("removed or adopted targets cannot receive element mutations", async () => {
  for (const change of ["removed", "adopted"]) {
    const f = await menu("media");
    if (change === "removed") f.target.isConnected = false;
    else f.target.ownerDocument = {};
    f.execute("mute-media");
    assert.equal(f.childResults.at(-1), false);
    assert.equal(f.target.muted, false);
    assert.equal(f.execute("open-media-new-tab"), false);
    assert.equal(f.opened.length, 0);
  }
});

test("same-document element mutations remain available", async () => {
  const f = await menu("media");
  f.execute("mute-media");
  assert.equal(f.childResults.at(-1), true);
  assert.equal(f.target.muted, true);
});

test("dismissed, replaced, destroyed and navigated menus cannot open an address", async () => {
  for (const retire of ["dismiss", "replace", "destroy", "navigate", "document-replaced"]) {
    const f = await menu();
    if (retire === "dismiss") f.parent.dismiss(f.token);
    if (retire === "destroy") f.child.didDestroy();
    if (retire === "navigate") f.parent.manager.isCurrentGlobal = false;
    if (retire === "document-replaced") f.window.document = {};
    if (retire === "replace") {
      f.show();
      await new Promise(setImmediate);
      assert.equal(f.shown.length, 2);
    }
    f.execute("open-link-new-tab");
    assert.equal(f.opened.length, 0, retire);
  }
});

test("unoffered commands and foreign tokens cannot use saved addresses", async () => {
  const f = await menu();
  assert.equal(f.execute("open-image-new-tab"), false);
  assert.equal(f.parent.execute(f.token + 1, "open-link-new-tab"), false);
  assert.equal(f.child.receiveMessage({ name: "DesktopContextMenu:Execute",
    data: { token: f.token + 1, command: "open-link-new-tab" } }), false);
  assert.equal(f.opened.length, 0);
  assert.equal(f.execute("open-link-new-tab"), true);
  assert.equal(f.opened.length, 1);
});

test("disabled editing commands remain rejected", async () => {
  const f = await menu("editable");
  assert.equal(f.shown[0].items.find(item => item.id === "undo").enabled, false);
  f.execute("undo");
  assert.equal(f.childResults.at(-1), false);
  assert.deepEqual(f.edits, []);
});

for (const change of ["selection", "hidden", "removed", "adopted"]) {
  test(`selected URL snapshot survives ${change}`, async () => {
    const f = await menu("editable", "https://example.com/" + "x".repeat(5000));
    const expected = "https://example.com/" + "x".repeat(5000);
    f.select("https://changed.example/");
    if (change === "hidden") f.target.hidden = true;
    if (change === "removed") f.target.isConnected = false;
    if (change === "adopted") f.target.ownerDocument = {};
    assert.equal(f.execute("open-selection-new-tab"), true);
    assert.equal(f.childResults.at(-1), true);
    assert.deepEqual(f.opened, [[expected, "_blank", "noopener"]]);
    assert.equal(f.execute("open-selection-new-tab"), false);
  });
}

test("selected URL refuses stale document, token and an unoffered action", async () => {
  const f = await menu("editable", "https://example.com/");
  f.window.document = {};
  f.execute("open-selection-new-tab");
  assert.equal(f.childResults.at(-1), false);
  assert.equal(f.opened.length, 0);
  const plain = await menu("editable", "alice@example.com");
  assert.equal(plain.execute("open-selection-new-tab"), false);
  const link = await menu("link", "https://example.com/");
  assert.equal(link.execute("open-selection-new-tab"), false, "Real links keep their existing action");
});

test("loaded images expose actual native image copying with target cleanup", async () => {
  const f = await menu("image");
  const item = f.shown[0].items.find(item => item.id === "copy-image");
  assert.ok(item && item.group === "image" && item.enabled);
  assert.deepEqual(Array.from(f.shown[0].items.filter(item => item.group === "image"), item => item.id),
    ["open-image-new-tab", "copy-image", "copy-image-address"]);
  assert.equal(f.execute("copy-image"), true);
  assert.equal(f.childResults.at(-1), true);
  assert.deepEqual(f.images, [{target:f.target,flags:6}]);
  assert.equal(f.commandNode, null);
  assert.equal(f.execute("copy-image"), false);
});
test("bitmap copying does not require a projected image address", async () => {
  for (const src of ["file:///tmp/picture.png", "data:image/png;base64,"+"A".repeat(5000)]) {
    const f = await menu("image", "", {src});
    assert.equal(f.shown[0].context.image, true);
    assert.ok(f.shown[0].items.some(item => item.id === "copy-image" && item.enabled));
    f.execute("copy-image");
    assert.equal(f.images.length, 1);
  }
});
test("loading and broken images cannot issue native clipboard writes", async () => {
  for (const imageState of [{complete:false},{naturalWidth:0}]) {
    const f = await menu("image", "", imageState);
    const item = f.shown[0].items.find(item => item.id === "copy-image");
    assert.ok(item && !item.enabled);
    f.execute("copy-image");
    assert.equal(f.childResults.at(-1), false);
    assert.equal(f.images.length, 0);
  }
});
test("image copying keeps hidden targets and rejects stale or foreign targets", async () => {
  const hidden = await menu("image"); hidden.target.hidden = true;
  hidden.execute("copy-image"); assert.equal(hidden.images.length,1);
  for (const state of ["removed","adopted","navigated"]) {
    const f = await menu("image");
    if(state==="removed") f.target.isConnected=false;
    if(state==="adopted") f.target.ownerDocument={};
    if(state==="navigated") f.window.document={};
    f.execute("copy-image"); assert.equal(f.images.length,0,state);
  }
  const text = await menu("link");
  assert.equal(text.execute("copy-image"),false);
  assert.equal(text.images.length,0);
});

test("native image copy failure clears the command target and consumes the child token", async () => {
  const f = await menu("image");
  f.child.docShell.docViewer.copyImage = () => {throw new Error("Clipboard write failed");};
  assert.throws(() => f.execute("copy-image"), /Clipboard write failed/);
  assert.equal(f.commandNode, null);
  assert.equal(f.child.receiveMessage({name:"DesktopContextMenu:Execute",data:{token:f.token,command:"copy-image"}}), false);
});
