// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import {selectedTextURL} from "../embedder/modules/DesktopAddressInput.sys.mjs";
import {installSelectionURIFixture} from "./fixtures/selection-url-environment.mjs";
const {fixups} = await installSelectionURIFixture();
for (const [value, expected] of [
  [" example.com ", "https://example.com/"],
  ["https://example.com/a?b=c#d", "https://example.com/a?b=c#d"],
  ["HTTP://example.com/", "http://example.com/"],
  ["例子.中国/路径", "https://xn--fsqu00a.xn--fiqs8s/%E8%B7%AF%E5%BE%84"],
  ["localhost", "http://localhost/"], ["localhost:8123/path", "http://localhost:8123/path"],
  ["127.0.0.1:8123", "http://127.0.0.1:8123/"], ["[::1]:8123/path", "http://[::1]:8123/path"],
  ["192.168.1.1:9000", "https://192.168.1.1:9000/"],
  ["https://example.com/" + "x".repeat(5000), "https://example.com/" + "x".repeat(5000)],
]) assert.equal(selectedTextURL(value), expected, value);
const before = fixups.length;
for (const value of ["", " ", "search", "alice@example.com", "example.com other.com", "Visit https://example.com", "https://example.com/\nhttps://other.com/", "https://user:pass@example.com/", "file:///tmp/a", "navis://newtab/", "about:config", "javascript:alert(1)", "data:text/html,test", "blob:https://example.com/id", "https://example.com/\u0000", "https://example.com/"+"x".repeat(8193)]) {
  assert.equal(selectedTextURL(value), null, JSON.stringify(value));
}
assert.equal(selectedTextURL("https://example.com/", {password:true}),null);
assert.equal(selectedTextURL("https://example.com/", {hasSelection:false}),null);
assert.equal(fixups.length,before,"Rejected candidates never enter URI fixup");
assert.ok(fixups.every(call => call.flags === 0), "Keyword lookup and typo correction are not enabled");
Services.uriFixup.getFixupURIInfo = () => {throw Error("fixup failed");};
assert.equal(selectedTextURL("example.com"),null,"Parser failure omits the action");
console.log("Selection URL policy: upstream heuristics, local/Unicode/full targets, rejection and no-keyword fixup passed");
