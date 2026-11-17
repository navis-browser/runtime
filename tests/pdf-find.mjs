// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
test("PDF find commands authenticate the actual viewer and reuse its controls", () => {
  const calls = [];
  const nodes = new Map(["findInput", "findbar", "viewFindButton", "findNextButton", "findPreviousButton"].map(id => [id, {
    classList: { contains: () => true }, click: () => calls.push(id), focus: () => calls.push("focus"), select: () => calls.push("select"),
  }]));
  const document = { nodePrincipal: { isContentPrincipal: true, URI: { spec: "resource://pdf.js/web/viewer.html" } },
    getElementById: id => nodes.get(id) };
  const source = fs.readFileSync(new URL("../embedder/modules/NavisPdfjsChild.sys.mjs", import.meta.url), "utf8")
    .replace(/^import .*;\n/m, "").replace("export class PdfjsChild", "class PdfjsChild");
  const C = vm.runInNewContext(source + "\nPdfjsChild", { EnginePdfjsChild: class { receiveMessage() { return "upstream"; } } });
  const actor = new C(); actor.contentWindow = { document };
  const query = action => actor.receiveMessage({ name: "NavisPDF:Find", data: { action } });
  assert.equal(query("open"), true); assert.deepEqual(calls, ["viewFindButton", "focus", "select"]);
  calls.length = 0; nodes.get("findbar").classList.contains = () => false;
  query("next"); query("previous"); assert.deepEqual(calls, ["findNextButton", "findPreviousButton"]);
  assert.equal(query("script"), false);
  document.nodePrincipal.URI.spec = "https://example.test/viewer.html";
  calls.length = 0; assert.equal(query("open"), false); assert.deepEqual(calls, []);
  assert.equal(actor.receiveMessage({ name: "PDFJS:Other" }), "upstream");
});
