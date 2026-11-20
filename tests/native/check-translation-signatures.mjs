// SPDX-License-Identifier: MPL-2.0
import { CanonicalJSON } from "resource://gre/modules/CanonicalJSON.sys.mjs";

/** Called by an isolated privileged native fixture with the frozen source manifest. */
export async function verifyTranslationSignatures(manifest) {
  const verifier = Cc["@mozilla.org/security/contentsignatureverifier;1"].createInstance(Ci.nsIContentSignatureVerifier);
  const result = [];
  for (const entry of manifest.collections) {
    if (!["main/translations-models-v2", "main/translations-wasm-v2"].includes(entry.collection)) throw new Error("Unexpected collection");
    const response = await fetch(`resource://app/defaults/settings/${entry.collection}.json`);
    const bytes = await response.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("");
    if (hash !== entry.sha256) throw new Error("Packaged catalog hash differs");
    const snapshot = JSON.parse(new TextDecoder().decode(bytes));
    const data = snapshot.data.toSorted((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const canonical = CanonicalJSON.stringify({ data, last_modified: String(snapshot.timestamp) });
    const check = text => verifier.asyncVerifyContentSignature(text, "p384ecdsa=" + entry.signature.signature,
      entry.certificate_chain, manifest.signer, Ci.nsIContentSignatureVerifier.ContentSignatureProdRoot);
    if (!await check(canonical) || await check(canonical + " ")) throw new Error("Content signature or tamper control failed");
    result.push(Object.freeze({ collection: entry.collection, records: data.length, verified: true }));
  }
  if (result.length !== 2) throw new Error("Incomplete translation catalog inventory");
  return Object.freeze(result);
}
