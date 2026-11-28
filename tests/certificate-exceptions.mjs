// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { randomUUID } from "node:crypto";

const source = (await readFile(new URL("../embedder/modules/DesktopCertificateExceptions.sys.mjs", import.meta.url), "utf8"))
  .replace("export class", "class");
const engine = await readFile(new URL("../embedder/modules/DesktopEngine.sys.mjs", import.meta.url), "utf8");
const part = (start, end) => engine.slice(engine.indexOf(start), engine.indexOf(end, engine.indexOf(start)));
const privateId = row => row.originAttributes.privateBrowsingId || 0;
const port = value => value === -1 ? 443 : value;
const row = (host = "site.test", p = 443, fingerprint = "AA", pb = 0) => ({
  asciiHost: host, port: p, fingerprint, hostPort: `${host}:${port(p)}`,
  originAttributes: {privateBrowsingId: pb, userContextId: 7},
});

function fixture() {
  const rows = [row(), row("other.test"), row("site.test", 8443), row("private.test", 443, "AA", 1)];
  const cleared = [], reloads = [];
  let rejectClear = false;
  const service = {
    getOverrides: () => rows,
    hasMatchingOverride(host, p, attrs, cert, temporary) {
      const sameSite = r => r.asciiHost === host && port(r.port) === port(p);
      const exact = rows.find(r => sameSite(r) && privateId(r) === (attrs.privateBrowsingId || 0));
      const match = exact || rows.find(r => sameSite(r) && !privateId(r));
      temporary.value = !!privateId(match || {originAttributes: {}});
      return match?.fingerprint === cert.sha256Fingerprint;
    },
    clearValidityOverride(host, p, attrs) {
      if (rejectClear) throw new Error("native failure");
      cleared.push([host, port(p), attrs.privateBrowsingId || 0]);
      const index = rows.findIndex(r => r.asciiHost === host && port(r.port) === port(p) && privateId(r) === (attrs.privateBrowsingId || 0));
      if (index >= 0) rows.splice(index, 1);
    },
  };
  const GET_BROWSER = Symbol("browser");
  const context = vm.createContext({
    Cc: {"@mozilla.org/security/certoverride;1": {getService: () => service}},
    Ci: {nsICertOverrideService: "overrides", nsIWebProgressListener: {STATE_CERT_USER_OVERRIDDEN: 1},
      nsIWebNavigation: {LOAD_FLAGS_BYPASS_CACHE: 2, LOAD_FLAGS_BYPASS_PROXY: 4}},
    Services: {uuid: {generateUUID: randomUUID}}, GET_BROWSER,
    authenticatedWebPrincipal: browser => browser.site,
  });
  vm.runInContext(`${source}
    class Runtime {
      #sessions = new Set(); #closed = false;
      #certificateExceptions = new DesktopCertificateExceptions();
      #assertOpen() { if(this.#closed) throw new Error("closed"); }
      register(session) { this.#sessions.add(session); }
      close() { this.#closed = true; }
      ${part("  getCertificateExceptionState(", "  getSitePermissionState(")}
    }
    globalThis.Runtime = Runtime;
    globalThis.manager = new DesktopCertificateExceptions();
    class ReloadSession {
      #state = {pendingURL: null, crashed: false};
      #browser = {
        reload: () => calls.push("browser.reload"),
        reloadWithFlags: flags => calls.push("browser.reloadWithFlags", flags),
      };
      #assertOpen() {}
      #performCoreNavigation(kind, uri, run) { calls.push(kind); run(); return true; }
      ${part("  reload(", "  print(")}
    }
    globalThis.ReloadSession = ReloadSession;`, Object.assign(context, {calls: reloads}));
  const runtime = new context.Runtime();
  function session(host = "site.test", p = 443, pb = 0) {
    const uri = {asciiHost: host, port: p, schemeIs: scheme => scheme === "https"};
    const browser = {
      site: {principal: {URI: uri, originAttributes: {privateBrowsingId: pb, userContextId: 99}}},
      securityUI: {state: 1, secInfo: {serverCert: {sha256Fingerprint: "AA"}}},
    };
    const session = {state: {navigationId: 9, pendingURL: null, loading: false, crashed: false},
      [GET_BROWSER]: () => browser, browser, reload: options => reloads.push(options)};
    runtime.register(session); return session;
  }
  const request = session => {
    const state = runtime.getCertificateExceptionState(session);
    return {navigationId: state.navigationId, fingerprint: state.fingerprint,
      sharedWithRegularBrowsing: state.sharedWithRegularBrowsing};
  };
  return {context, manager: context.manager, runtime, rows, cleared, reloads, session, request,
    rejectNative: () => { rejectClear = true; }};
}

test("current-site removal uses the native host/port scope and reloads through the owned Session", () => {
  const f = fixture(), session = f.session();
  const state = f.runtime.getCertificateExceptionState(session);
  assert.equal(state.available, true); assert.equal(state.temporary, false);
  assert(Object.isFrozen(state));
  f.runtime.revokeCertificateExceptionForSession(session, f.request(session));
  assert.deepEqual(f.cleared, [["site.test", 443, 0]]);
  assert.deepEqual(structuredClone(f.reloads), [{bypassCache: true}]);
  assert.equal(f.rows.length, 3); // Other host, port and private entry survive.
  assert.equal(f.runtime.getCertificateExceptionState(session).available, false);
});

test("foreign, closed, stale-navigation, replaced-cert and changed-private-scope requests cannot mutate", () => {
  for (const change of [
    (f, s) => { s.state.navigationId++; },
    (f, s) => { s.browser.securityUI.secInfo.serverCert.sha256Fingerprint = "BB"; },
    (f, s) => { s.browser.securityUI.state = 0; },
    (f, s) => { s.state.loading = true; },
    (f, s) => { s.state.pendingURL = "https://next.test/"; },
    (f, s) => { s.browser.site = null; },
    (f, s) => { s.browser.site.principal.URI.schemeIs = () => false; },
    f => f.runtime.close(),
  ]) {
    const f = fixture(), s = f.session(), request = f.request(s);
    change(f, s);
    assert.throws(() => f.runtime.revokeCertificateExceptionForSession(s, request));
    assert.equal(f.cleared.length, 0); assert.equal(f.reloads.length, 0);
  }
  const f = fixture(), s = f.session();
  assert.throws(() => f.runtime.getCertificateExceptionState({}));
  assert.throws(() => f.runtime.revokeCertificateExceptionForSession({}, f.request(s)));
  assert.equal(f.cleared.length, 0);
});

test("private removal accounts for native fallback without removing a different certificate", () => {
  for (const own of [false, true]) {
    const f = fixture(), s = f.session("site.test", 443, 1);
    if (own) f.rows.push(row("site.test", 443, "AA", 1));
    const offered = f.request(s);
    assert.equal(offered.sharedWithRegularBrowsing, true);
    f.runtime.revokeCertificateExceptionForSession(s, offered);
    assert(!f.rows.some(r => r.asciiHost === "site.test" && port(r.port) === 443));
    assert.equal(f.reloads.length, 1);
  }
  const f = fixture(), s = f.session("site.test", 443, 1);
  f.rows[0].fingerprint = "BB"; f.rows.push(row("site.test", 443, "AA", 1));
  const offered = f.request(s);
  assert.equal(offered.sharedWithRegularBrowsing, false);
  f.runtime.revokeCertificateExceptionForSession(s, offered);
  assert.equal(f.rows[0].fingerprint, "BB"); assert.equal(f.cleared.length, 1);

  const g = fixture(), privateSession = g.session("private.test", 443, 1);
  const before = g.request(privateSession);
  g.rows.push(row("private.test")); // A newly inherited normal exception needs new consent.
  assert.throws(() => g.runtime.revokeCertificateExceptionForSession(privateSession, before));
  assert.equal(g.cleared.length, 0);
});

test("management offers immutable normal entries, rejects forged/stale IDs and preserves unrelated rows", () => {
  const f = fixture(), entries = f.runtime.getCertificateExceptions();
  assert.equal(entries.length, 3); assert(Object.isFrozen(entries));
  assert(entries.every(Object.isFrozen));
  assert(!JSON.stringify(entries).includes("originAttributes"));
  assert(!JSON.stringify(entries).includes("private.test"));
  assert.throws(() => f.runtime.revokeCertificateException("forged"));
  const target = entries.find(r => r.hostPort === "site.test:443");
  assert.equal(f.runtime.getCertificateExceptions().find(r => r.hostPort === target.hostPort).id, target.id);
  f.rows[0].fingerprint = "BB";
  assert.throws(() => f.runtime.revokeCertificateException(target.id));
  assert.equal(f.cleared.length, 0);
  const next = f.runtime.getCertificateExceptions().find(r => r.hostPort === target.hostPort);
  assert.notEqual(next.id, target.id);
  f.runtime.revokeCertificateException(next.id);
  assert.deepEqual(f.cleared, [["site.test", 443, 0]]); assert.equal(f.rows.length, 3);
  assert.throws(() => f.runtime.revokeCertificateException(next.id));
});

test("native failure is surfaced without reload, and bypass-cache reload keeps Core lifecycle", () => {
  const f = fixture(), s = f.session(); f.rejectNative();
  assert.throws(() => f.runtime.revokeCertificateExceptionForSession(s, f.request(s)), /native failure/);
  assert.equal(f.reloads.length, 0);
  const reloader = new f.context.ReloadSession();
  reloader.reload(); reloader.reload({bypassCache: true});
  assert.deepEqual(f.reloads, ["reload", "browser.reload", "reload", "browser.reloadWithFlags", 6]);
});
