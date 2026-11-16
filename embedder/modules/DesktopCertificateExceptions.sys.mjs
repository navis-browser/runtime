/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const privateId = entry => entry.originAttributes.privateBrowsingId || 0;
const normalizedPort = port => port === -1 ? 443 : port;
const entryKey = entry => JSON.stringify([
  entry.asciiHost, normalizedPort(entry.port), privateId(entry), entry.fingerprint,
]);

// Gecko owns persistence, private lifetime, certificate matching and TLS cache
// invalidation. Offers identify native records; this is not another trust store.
export class DesktopCertificateExceptions {
  #offers = new Map();

  get #service() {
    return Cc["@mozilla.org/security/certoverride;1"].getService(Ci.nsICertOverrideService);
  }

  snapshot() {
    const entries = this.#service.getOverrides().filter(entry => !privateId(entry));
    const liveKeys = new Set(entries.map(entryKey));
    for (const [id, key] of this.#offers) {
      if (!liveKeys.has(key)) this.#offers.delete(id);
    }
    const ids = new Map([...this.#offers].map(([id, key]) => [key, id]));
    return Object.freeze(entries.sort((a, b) => a.hostPort.localeCompare(b.hostPort)).map(entry => {
      const key = entryKey(entry);
      const id = ids.get(key) || Services.uuid.generateUUID().toString();
      this.#offers.set(id, key);
      return Object.freeze({id, hostPort: entry.hostPort, fingerprint: entry.fingerprint});
    }));
  }

  revoke(id) {
    const key = this.#offers.get(id);
    const entry = key && this.#service.getOverrides().find(candidate => entryKey(candidate) === key);
    if (!entry) throw new TypeError("Invalid or stale certificate exception");
    this.#service.clearValidityOverride(entry.asciiHost, entry.port, entry.originAttributes);
    this.#offers.delete(id);
  }

  #current(browser, state, site) {
    if (!site || state.loading || state.crashed || state.pendingURL != null ||
        !site.principal.URI.schemeIs("https") ||
        !(browser.securityUI?.state & Ci.nsIWebProgressListener.STATE_CERT_USER_OVERRIDDEN)) {
      return null;
    }
    const cert = browser.securityUI.secInfo?.serverCert;
    const uri = site.principal.URI;
    const attrs = site.principal.originAttributes;
    const temporary = {};
    if (!cert || !this.#service.hasMatchingOverride(uri.asciiHost, uri.port, attrs, cert, temporary)) {
      return null;
    }
    // The pinned native key retains only privateBrowsingId; lookup falls back
    // to normal browsing when no private entry exists. Remove matching fallback
    // records too, or reloading the private page could still accept this cert.
    const entries = this.#service.getOverrides().filter(entry =>
      entry.asciiHost === uri.asciiHost && normalizedPort(entry.port) === normalizedPort(uri.port) &&
      entry.fingerprint === cert.sha256Fingerprint &&
      (!privateId(entry) || privateId(entry) === (attrs.privateBrowsingId || 0)));
    if (!entries.length) return null;
    return {entries, projection: Object.freeze({
      available: true, navigationId: state.navigationId, hostPort: entries[0].hostPort,
      fingerprint: cert.sha256Fingerprint, temporary: temporary.value,
      sharedWithRegularBrowsing: Boolean(attrs.privateBrowsingId && entries.some(entry => !privateId(entry))),
    })};
  }

  state(browser, state, site) {
    return this.#current(browser, state, site)?.projection ||
      Object.freeze({available: false, navigationId: state.navigationId});
  }

  revokeCurrent(browser, state, site, request) {
    const current = this.#current(browser, state, site);
    if (!current || request?.navigationId !== state.navigationId ||
        request.fingerprint !== current.projection.fingerprint ||
        request.sharedWithRegularBrowsing !== current.projection.sharedWithRegularBrowsing) {
      throw new TypeError("Invalid or stale current-site certificate exception");
    }
    for (const entry of current.entries) {
      this.#service.clearValidityOverride(entry.asciiHost, entry.port, entry.originAttributes);
    }
    return current.projection;
  }
}
