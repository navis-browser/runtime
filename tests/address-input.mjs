// SPDX-License-Identifier: MPL-2.0

import assert from "node:assert/strict";

import {
  DESKTOP_SEARCH_PROVIDERS,
  classifyAddressInput,
  resolveDesktopAddressInput,
} from "../embedder/modules/DesktopAddressInput.sys.mjs";

assert.deepEqual(
  DESKTOP_SEARCH_PROVIDERS.map((provider) => provider.id),
  ["google", "baidu", "bing", "duckduckgo"],
);
assert.ok(Object.isFrozen(DESKTOP_SEARCH_PROVIDERS));
assert.ok(DESKTOP_SEARCH_PROVIDERS.every(Object.isFrozen));

const cases = [
  ["https://example.com/path", "google", "url", "https://example.com/path"],
  ["localhost:8080/path", "google", "url", "http://localhost:8080/path"],
  ["app.localhost", "google", "url", "http://app.localhost"],
  ["127.9.8.7:3000", "google", "url", "http://127.9.8.7:3000"],
  ["192.0.2.1", "google", "url", "https://192.0.2.1"],
  ["[::1]:8000", "google", "url", "http://[::1]:8000"],
  ["::1", "google", "url", "http://[::1]"],
  ["[0:0:0:0:0:0:0:1]:8000", "google", "url", "http://[0:0:0:0:0:0:0:1]:8000"],
  ["2001:db8::1", "google", "url", "https://[2001:db8::1]"],
  ["example.com/a", "google", "url", "https://example.com/a"],
  ["localhost.evil", "google", "url", "https://localhost.evil"],
  ["navis://settings/", "google", "url", "navis://settings/"],
  ["file:///tmp/document.html", "google", "url", "file:///tmp/document.html"],
  ["file:///tmp/中文 file.html", "google", "url", "file:///tmp/中文 file.html"],
  ["file:///tmp/%E4%B8%AD%E6%96%87%20file.html", "google", "url", "file:///tmp/%E4%B8%AD%E6%96%87%20file.html"],
  ["file:///tmp/", "google", "url", "file:///tmp/"],
  ["file:///", "google", "url", "file:///"],
  ["FILE:///tmp/document.html#section", "google", "url", "FILE:///tmp/document.html#section"],
  ["file:///C:/Users/Owner/My%20Documents/document.pdf", "google", "url", "file:///C:/Users/Owner/My%20Documents/document.pdf"],
  ["file://server/share/document.html", "google", "url", "file://server/share/document.html"],
  [
    "Navis browser",
    "google",
    "search",
    "https://www.google.com/search?q=Navis%20browser",
  ],
  [
    "小红书",
    "baidu",
    "search",
    "https://www.baidu.com/s?wd=%E5%B0%8F%E7%BA%A2%E4%B9%A6",
  ],
  ["a&b", "bing", "search", "https://www.bing.com/search?q=a%26b"],
  ["privacy", "unknown", "search", "https://www.google.com/search?q=privacy"],
  [
    "999.1.1.1",
    "google",
    "search",
    "https://www.google.com/search?q=999.1.1.1",
  ],
];

for (const [input, provider, kind, url] of cases) {
  const resolved = resolveDesktopAddressInput(input, provider);
  assert.equal(resolved.kind, kind, input);
  assert.equal(resolved.url, url, input);
  assert.ok(Object.isFrozen(resolved), input);
  if (kind === "url") {
    assert.deepEqual(classifyAddressInput(input), {kind: "url", providerId: "", url});
  }
}

assert.throws(() => resolveDesktopAddressInput(null, "google"), TypeError);
assert.throws(() => resolveDesktopAddressInput("", "google"), TypeError);
assert.throws(
  () => resolveDesktopAddressInput("x".repeat(8193), "google"),
  TypeError,
);
for (const address of [
  "javascript:alert(1)",
  "data:text/html,unsafe",
  "chrome://global/content/",
  "resource://gre/modules/",
]) {
  assert.throws(
    () => resolveDesktopAddressInput(address, "google"),
    /scheme is not available/u,
    address,
  );
}

for (const address of [
  "http://[navis-invalid",
  "https://example.com:70000",
  "http://",
  "navis://[invalid",
  "file://[invalid/path",
  "file://localhost:8080/path",
  "file://owner:password@localhost/path",
]) {
  assert.throws(
    () => resolveDesktopAddressInput(address, "google"),
    /address is malformed/u,
    address,
  );
}

console.log("Navis address-input pure module tests passed.");
