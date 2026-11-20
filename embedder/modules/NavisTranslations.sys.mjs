// SPDX-License-Identifier: MPL-2.0

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  TranslationsParent: "resource://gre/actors/TranslationsParent.sys.mjs",
  TranslationsUtils: "chrome://global/content/translations/TranslationsUtils.mjs",
  RemoteSettings: "resource://services-settings/remote-settings.sys.mjs",
});

const TARGET_PREF = "navis.translations.targetLanguage";
const original = () => Object.freeze({ phase: "original", detectedLanguage: "", sourceLanguage: "",
  targetLanguage: "", downloadBytes: 0, error: null });
const cancelled = () => new DOMException("The translation document changed", "AbortError");

/** One native actor/document binding. No page text or native object leaves it. */
export class NavisTranslations {
  #browser;
  #available;
  #changed;
  #document = null;
  #state = original();
  #closed = false;
  #operation = 0;
  #listener;

  constructor(browser, available = () => true, changed = () => {}) {
    this.#browser = browser;
    this.#available = available;
    this.#changed = changed;
    this.#listener = event => {
      const actor = event.detail?.actor;
      let document;
      try { document = this.#nativeDocument(); } catch { return; }
      if (!actor || actor.manager !== document) return;
      if (document !== this.#document) {
        this.reset();
        this.#document = document;
      }
      this.#readActor(actor);
    };
    browser.addEventListener("TranslationsParent:LanguageState", this.#listener);
  }

  get available() {
    try { this.#nativeDocument(); return true; } catch { return false; }
  }

  get state() { return this.#state; }

  #nativeDocument() {
    if (!AppConstants.MOZ_DESKTOP_EMBEDDER || this.#closed || !this.#available() || !this.#browser.isConnected || this.#browser.navisNativePresentation) throw cancelled();
    const document = this.#browser.browsingContext?.currentWindowGlobal;
    const uri = document?.documentURI;
    if (!document?.documentPrincipal?.isContentPrincipal || !["http", "https", "file"].includes(uri?.scheme) ||
        !["text/html", "application/xhtml+xml"].includes(this.#browser.documentContentType)) {
      throw new DOMException("This document cannot be translated", "NotSupportedError");
    }
    return document;
  }

  #current(document, operation = this.#operation) {
    try { return operation === this.#operation && this.#nativeDocument() === document; } catch { return false; }
  }

  #update(patch) {
    const next = Object.freeze({ ...this.#state, ...patch });
    if (Object.keys(next).every(key => next[key] === this.#state[key])) return;
    this.#state = next;
    this.#changed(next);
  }

  #actor() {
    const document = this.#nativeDocument();
    if (document !== this.#document) {
      this.reset();
      this.#document = document;
    }
    return document.getActor("Translations");
  }

  #readActor(actor) {
    const state = actor.languageState;
    if (!state) return;
    const pair = state.requestedLanguagePair;
    this.#update({
      detectedLanguage: state.detectedLanguages?.docLangTag ?? this.#state.detectedLanguage,
      ...(pair ? { sourceLanguage: pair.sourceLanguage, targetLanguage: pair.targetLanguage } : {}),
      phase: state.error ? "error" : pair ? state.isEngineReady || state.hasVisibleChange ? "translated" :
        this.#state.downloadBytes > 0 ? "downloading" : "translating" : this.#state.phase,
      error: state.error ? "engine-load-failure" : pair ? null : this.#state.error,
    });
  }

  async prepare() {
    const actor = this.#actor(), document = this.#document, operation = this.#operation;
    if (!lazy.TranslationsParent.getIsTranslationsEngineSupported()) {
      this.#update({ phase: "error", error: "unsupported-device" });
      throw new DOMException("Translation requires WebAssembly SIMD", "NotSupportedError");
    }
    try {
      const [languages, detected] = await Promise.all([
        lazy.TranslationsParent.getSupportedLanguages(),
        actor.getDetectedLanguages(await actor.queryDocumentElementLang()),
      ]);
      if (!this.#current(document, operation)) throw cancelled();
      const sourceLanguages = [...new Set(languages.sourceLanguages.filter(row => !row.variant).map(row => row.langTag))];
      const targetLanguages = [...new Set(languages.targetLanguages.filter(row => !row.variant).map(row => row.langTag))];
      if (!sourceLanguages.length || !targetLanguages.length) throw new Error("Translation catalog is empty");
      const preferred = Services.prefs.getStringPref(TARGET_PREF, "") || Services.locale.appLocaleAsBCP47;
      const target = this.#state.targetLanguage || targetLanguages.find(tag => lazy.TranslationsUtils.langTagsMatch(tag, preferred)) ||
        (targetLanguages.includes("en") ? "en" : targetLanguages[0]);
      this.#update({ detectedLanguage: detected?.docLangTag ?? "", targetLanguage: target });
      this.#readActor(actor);
      return Object.freeze({ sourceLanguages: Object.freeze(sourceLanguages), targetLanguages: Object.freeze(targetLanguages),
        ...this.#state });
    } catch (error) {
      if (this.#current(document, operation)) this.#update({ phase: "error", error: "language-load-failure" });
      throw error;
    }
  }

  async translate({ sourceLanguage = "", targetLanguage } = {}) {
    if (typeof sourceLanguage !== "string" || typeof targetLanguage !== "string" ||
        sourceLanguage.length > 80 || targetLanguage.length > 80) throw new TypeError("Invalid translation language");
    const prepared = await this.prepare();
    const actor = this.#actor(), document = this.#document, operation = ++this.#operation;
    sourceLanguage ||= prepared.detectedLanguage;
    if (!prepared.sourceLanguages.includes(sourceLanguage) || !prepared.targetLanguages.includes(targetLanguage) ||
        lazy.TranslationsUtils.langTagsMatch(sourceLanguage, targetLanguage)) {
      this.#update({ phase: "error", error: "unsupported-language" });
      throw new DOMException("Unsupported translation language pair", "NotSupportedError");
    }
    try {
      const client = lazy.RemoteSettings(lazy.TranslationsUtils.translationsWasmCollectionName);
      const major = lazy.TranslationsParent.BERGAMOT_MAJOR_VERSION;
      const [models, wasm] = await Promise.all([
        lazy.TranslationsParent.getExpectedTranslationDownloadSize(sourceLanguage, targetLanguage),
        lazy.TranslationsParent.getMaxSupportedVersionRecords(client, { filters: { name: "bergamot-translator" },
          minSupportedMajorVersion: major, maxSupportedMajorVersion: major }),
      ]);
      let downloadBytes = models;
      for (const record of wasm) if (!await client.attachments.isDownloaded(record)) downloadBytes += record.attachment.size;
      if (!this.#current(document, operation)) throw cancelled();
      this.#update({ phase: downloadBytes ? "downloading" : "translating", sourceLanguage, targetLanguage, downloadBytes, error: null });
      await actor.translate({ sourceLanguage, targetLanguage }, false);
      if (!this.#current(document, operation)) throw cancelled();
      Services.prefs.setStringPref(TARGET_PREF, targetLanguage);
      this.#readActor(actor);
      return this.#state;
    } catch (error) {
      if (this.#current(document, operation)) this.#update({ phase: "error", error: "engine-load-failure" });
      throw error;
    }
  }

  restore() {
    const actor = this.#actor();
    if (!actor.languageState?.requestedLanguagePair) return false;
    // Native navigation owns reload and before-unload; completion belongs to
    // the replacement document, not to this synchronous request.
    actor.restorePage();
    return true;
  }

  reset() {
    this.#operation++;
    this.#document = null;
    this.#state = original();
    if (!this.#closed) this.#changed(this.#state);
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#browser.removeEventListener("TranslationsParent:LanguageState", this.#listener);
    this.reset();
  }
}
