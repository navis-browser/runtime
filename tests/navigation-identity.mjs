// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../embedder/modules/DesktopEngine.sys.mjs", import.meta.url), "utf8");
const start = source.indexOf("function authenticatedNavigationIdentity(");
const end = source.indexOf("function readSecurityValue(", start);
assert.ok(start >= 0 && end > start);
const identify = vm.runInNewContext(`${source.slice(start, end)}; authenticatedNavigationIdentity;`, {
  CORE_NAVIGATION_IDENTITY_IDS: { unknown: 0, web: 1, "internal-page": 2, "built-in-extension": 3, "internal-error": 4 },
  authenticatedInternalPage: browser => browser.internalPage ?? null,
  authenticatedWebPrincipal: browser => browser.webPrincipal ?? null,
  applicationBuiltInIds: () => new Set(["builtin@example.test"]),
  aboutModuleId: uri => uri.schemeIs("about") ? uri.spec.slice(6) : null,
  isNavisInternalErrorId: id => id === "neterror",
});

function uri(spec) {
  const url = new URL(spec);
  return { spec, asciiHost: url.hostname, schemeIs: scheme => url.protocol === `${scheme}:`,
    equalsExceptRef: other => spec.split("#")[0] === other.spec.split("#")[0] };
}
function browser(spec = "file:///tmp/local%20page.html#section") {
  return { documentURI: uri(spec), contentPrincipal: {
    isContentPrincipal: true, isSystemPrincipal: false, addonId: "", URI: uri(spec.split("#")[0]),
    checkMayLoad(target, allowInheritedPrincipal) {
      assert.equal(arguments.length, 2);
      assert.equal(allowInheritedPrincipal, false);
      if (!this.URI.equalsExceptRef(target) && !this.allowedTargets?.includes(target.spec)) {
        throw Error("File principal cannot load this document");
      }
    },
  } };
}
const identity = value => JSON.parse(JSON.stringify(identify(value)));

test("loaded file documents get a frozen file identity, including fragments and Unicode paths", () => {
  for (const spec of ["file:///tmp/local%20page.html#section", "file:///tmp/%E4%B8%AD%E6%96%87.html?query#ref", "file:///C:/Users/Test/page.html", "file://server/share/page.html"]) {
    const value = identify(browser(spec));
    assert.ok(Object.isFrozen(value));
    assert.deepEqual({ ...value }, { id: 1, key: "local-file" });
  }
});

test("file navigation can retain a principal authorized for the new file", () => {
  const value = browser("file:///tmp/first.html");
  value.documentURI = uri("file:///tmp/second.html");
  value.contentPrincipal.allowedTargets = [value.documentURI.spec];
  assert.deepEqual(identity(value), { id: 1, key: "local-file" });
  value.contentPrincipal.allowedTargets = [];
  assert.deepEqual(identity(value), { id: 1, key: "" });
});

test("display URLs, mismatched documents and privileged principals cannot claim file identity", () => {
  for (const change of [
    value => { value.documentURI = uri("https://example.test/page"); },
    value => { value.contentPrincipal.URI = uri("file:///tmp/other.html"); },
    value => { value.contentPrincipal.URI = uri("https://example.test/page"); },
    value => { value.contentPrincipal.URI = uri("resource://pdf.js/web/viewer.html?fake=1"); },
    value => { value.contentPrincipal.URI = uri("resource://pdf.js/web/other.html"); },
    value => { value.contentPrincipal.URI = null; },
    value => { value.contentPrincipal.isSystemPrincipal = true; },
    value => { value.contentPrincipal.isContentPrincipal = false; },
    value => { value.contentPrincipal.addonId = "extension@example.test"; },
    value => { Object.defineProperty(value.contentPrincipal, "URI", { get() { throw Error("unavailable"); } }); },
  ]) {
    const value = browser(); value.currentURI = value.documentURI; change(value);
    assert.deepEqual(identity(value), { id: 1, key: "" });
  }
  assert.deepEqual(identity({}), { id: 0, key: "" });
  assert.deepEqual(identity({ documentURI: uri("file:///tmp/page.html") }), { id: 0, key: "" });
});

test("the authenticated built-in PDF viewer retains the file source identity", () => {
  const value = browser("file:///tmp/local.pdf#page=2");
  value.contentPrincipal.URI = uri("resource://pdf.js/web/viewer.html");
  assert.deepEqual(identity(value), { id: 1, key: "local-file" });
  value.documentURI = uri("https://example.test/remote.pdf");
  assert.deepEqual(identity(value), { id: 1, key: "" });
  value.documentURI = uri("resource://pdf.js/web/viewer.html");
  assert.deepEqual(identity(value), { id: 1, key: "" });
});

test("internal, loopback, built-in extension and error identities retain their authority", () => {
  const internal = browser("navis://settings/"); internal.internalPage = { key: "settings" };
  assert.deepEqual(identity(internal), { id: 2, key: "settings" });
  const loopback = browser("http://127.0.0.1/"); loopback.webPrincipal = { loopback: true };
  assert.deepEqual(identity(loopback), { id: 1, key: "local-page" });
  const extension = browser("moz-extension://generated/index.html");
  Object.assign(extension.contentPrincipal, { addonId: "builtin@example.test", addonPolicy: {
    active: true, id: "builtin@example.test", mozExtensionHostname: "generated",
  } });
  assert.deepEqual(identity(extension), { id: 3, key: "builtin@example.test" });
  assert.deepEqual(identity(browser("about:neterror")), { id: 4, key: "neterror" });
  for (const spec of ["https://example.test/", "http://example.test/", "data:text/html,file:///tmp/page.html", "about:blank"]) {
    assert.deepEqual(identity(browser(spec)), { id: 1, key: "" });
  }
});
