// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../embedder/modules/NavisTranslations.sys.mjs", import.meta.url), "utf8")
  .replace(/^import .*;\n/gm, "").replace("export class NavisTranslations", "class NavisTranslations");

function fixture() {
  const calls = [], changes = [], listeners = new Map(), prefs = new Map();
  let supported = true, languages;
  const catalog = { sourceLanguages: [{ langTag: "es" }, { langTag: "en" }, { langTag: "fr", variant: "experimental" }],
    targetLanguages: [{ langTag: "en" }, { langTag: "zh-Hans" }] };
  const parent = {
    BERGAMOT_MAJOR_VERSION: 4,
    getIsTranslationsEngineSupported: () => supported,
    async getSupportedLanguages() { calls.push("catalog"); return languages ? languages() : catalog; },
    async getExpectedTranslationDownloadSize(from, to) { calls.push(["size", from, to]); return 12; },
    async getMaxSupportedVersionRecords() { return [{ attachment: { size: 3 } }]; },
  };
  const deps = { TranslationsParent: parent,
    TranslationsUtils: { translationsWasmCollectionName: "translations-wasm-v2",
      langTagsMatch: (a, b) => a.split("-")[0].toLowerCase() === b.split("-")[0].toLowerCase() },
    RemoteSettings: () => ({ attachments: { async isDownloaded() { calls.push("cached"); return false; } } }),
  };
  const C = vm.runInNewContext(source + "\nNavisTranslations", {
    AppConstants: { MOZ_DESKTOP_EMBEDDER: true }, DOMException,
    ChromeUtils: { defineESModuleGetters(object) { Object.assign(object, deps); } },
    Services: { locale: { appLocaleAsBCP47: "zh-CN" }, prefs: {
      getStringPref: (key, fallback) => prefs.get(key) ?? fallback,
      setStringPref: (key, value) => prefs.set(key, value),
    } },
  });
  const browser = { isConnected: true, documentContentType: "text/html", browsingContext: {},
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => { assert.equal(listeners.get(name), fn); listeners.delete(name); },
  };
  function document(scheme = "https") {
    const doc = { documentPrincipal: { isContentPrincipal: true }, documentURI: { scheme },
      getActor(name) { assert.equal(name, "Translations"); return actor; } };
    const actor = { manager: doc, languageState: { detectedLanguages: { docLangTag: "es" } },
      async queryDocumentElementLang() { return "es"; },
      async getDetectedLanguages() { return { docLangTag: "es" }; },
      async translate(pair, auto) { calls.push(["translate", pair, auto]); this.languageState.requestedLanguagePair = pair; this.languageState.error = null; notify(actor); },
      restorePage() { calls.push("native-restore"); },
    };
    return { doc, actor };
  }
  const notify = actor => listeners.get("TranslationsParent:LanguageState")?.({ detail: { actor } });
  const first = document(); browser.browsingContext.currentWindowGlobal = first.doc;
  const binding = new C(browser, () => true, state => changes.push(state));
  return { binding, browser, actor: first.actor, notify, document, calls, changes, prefs,
    set supported(value) { supported = value; }, set languages(value) { languages = value; } };
}

test("opening only detects language and returns frozen language IDs; the last target is remembered", async () => {
  const f = fixture();
  assert.equal(f.binding.available, true);
  const prepared = await f.binding.prepare();
  assert.deepEqual([...prepared.sourceLanguages], ["es", "en"]);
  assert.deepEqual([...prepared.targetLanguages], ["en", "zh-Hans"]);
  assert.equal(prepared.targetLanguage, "zh-Hans");
  assert.equal(prepared.detectedLanguage, "es");
  assert.ok(Object.isFrozen(prepared) && Object.isFrozen(prepared.sourceLanguages));
  assert.deepEqual(f.calls, ["catalog"]);
  await f.binding.translate({ targetLanguage: "en" });
  assert.equal(f.prefs.get("navis.translations.targetLanguage"), "en");
  assert.equal(f.binding.state.phase, "downloading");
  assert.equal(f.binding.state.downloadBytes, 15);
  assert.equal(f.binding.state.sourceLanguage, "es");
  assert.deepEqual(f.calls.find(value => Array.isArray(value) && value[0] === "size"), ["size", "es", "en"]);
});

test("native engine readiness and failure update only the owning current document", async () => {
  const f = fixture(); await f.binding.translate({ sourceLanguage: "es", targetLanguage: "en" });
  f.actor.languageState.isEngineReady = true; f.notify(f.actor);
  assert.equal(f.binding.state.phase, "translated");
  assert.ok(Object.isFrozen(f.binding.state));
  f.actor.languageState.error = "engine-load-failure"; f.notify(f.actor);
  assert.equal(f.binding.state.phase, "error");
  assert.equal(f.binding.state.error, "engine-load-failure");
  const next = f.document(); f.browser.browsingContext.currentWindowGlobal = next.doc; f.binding.reset();
  f.notify(f.actor);
  assert.equal(f.binding.state.phase, "original");
  await f.binding.prepare();
  f.notify(f.actor);
  assert.equal(f.binding.state.phase, "original");
});

test("unsupported and malformed pairs fail before model acquisition", async () => {
  const f = fixture();
  await assert.rejects(f.binding.translate({ sourceLanguage: "es", targetLanguage: "es" }), { name: "NotSupportedError" });
  await assert.rejects(f.binding.translate({ sourceLanguage: "unknown", targetLanguage: "en" }), { name: "NotSupportedError" });
  await assert.rejects(f.binding.translate({ targetLanguage: "x".repeat(81) }), { name: "TypeError" });
  assert.ok(!f.calls.includes("cached") && !f.calls.some(value => Array.isArray(value) && value[0] === "translate"));
});

test("a native translation queued across reload binds its replacement document without reopening the panel", async () => {
  const f = fixture();
  await f.binding.translate({ sourceLanguage: "es", targetLanguage: "en" });
  const next = f.document();
  f.browser.browsingContext.currentWindowGlobal = next.doc;
  f.binding.reset();
  next.actor.languageState.requestedLanguagePair = { sourceLanguage: "es", targetLanguage: "zh-Hans" };
  next.actor.languageState.isEngineReady = true;
  f.notify(next.actor);
  assert.equal(f.binding.state.phase, "translated");
  assert.equal(f.binding.state.targetLanguage, "zh-Hans");
  f.notify(f.actor);
  assert.equal(f.binding.state.targetLanguage, "zh-Hans");
  f.binding.close();
  f.notify(next.actor);
  assert.equal(f.binding.state.phase, "original");
});

test("navigation and close reject late preparation without changing a replacement document", async () => {
  for (const close of [false, true]) {
    const f = fixture(); let resolve;
    f.languages = () => new Promise(done => { resolve = done; });
    const pending = f.binding.prepare();
    await new Promise(setImmediate);
    if (close) { f.binding.close(); f.binding.close(); }
    else { f.browser.browsingContext.currentWindowGlobal = f.document().doc; f.binding.reset(); }
    resolve({ sourceLanguages: [{ langTag: "es" }], targetLanguages: [{ langTag: "en" }] });
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(f.binding.state.phase, "original");
    assert.ok(!f.calls.some(value => Array.isArray(value) && value[0] === "translate"));
    if (close) assert.equal(f.binding.available, false);
  }
});

test("internal, PDF, disconnected and native presentation documents have no translation authority", async () => {
  for (const change of [f => f.browser.documentContentType = "application/pdf", f => f.browser.isConnected = false,
    f => f.browser.navisNativePresentation = true, f => f.browser.browsingContext.currentWindowGlobal = f.document("navis").doc]) {
    const f = fixture(); change(f);
    assert.equal(f.binding.available, false);
    await assert.rejects(f.binding.prepare());
    assert.deepEqual(f.calls, []);
  }
  const f = fixture(); f.supported = false;
  await assert.rejects(f.binding.prepare(), { name: "NotSupportedError" });
  assert.equal(f.binding.state.error, "unsupported-device");
});

test("show original delegates to upstream reload and does not synthesize content restoration", async () => {
  const f = fixture(); assert.equal(f.binding.restore(), false);
  await f.binding.translate({ targetLanguage: "en" });
  assert.equal(f.binding.restore(), true);
  assert.equal(f.calls.filter(value => value === "native-restore").length, 1);
  f.binding.close();
  assert.throws(() => f.binding.restore(), { name: "AbortError" });
});
