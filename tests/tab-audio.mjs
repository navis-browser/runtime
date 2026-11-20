// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(process.env.NAVIS_AUDIO_TEST_SOURCE || new URL("../embedder/modules/DesktopEngine.sys.mjs", import.meta.url), "utf8");
function section(first, last) {
  const a = source.indexOf(first), b = source.indexOf(last, a);
  assert.ok(a >= 0 && b > a, first);
  return source.slice(a, b);
}
const methods = section("  setAudioMuted(muted)", "  fillCredential(id)");
const bind = section("    // Toolkit events are invalidations", "    this.#releaseDocuments =");
const nativeSnapshot = section("function hasTabAudio(", "function freezeSessionState(");
const Session = vm.runInNewContext(`${nativeSnapshot}\nclass Session {
  #browser; #closed = false; #state = {audio: {audible: false, muted: false}, crashed: false}; #releaseAudio;
  changes = [];
  constructor(browser) { this.attach(browser); }
  get state() { return Object.freeze({...this.#state, audio: Object.freeze({...this.#state.audio})}); }
  #assertOpen() { if(this.#closed) throw new Error('Closed Session'); }
  #patchState(patch) { Object.assign(this.#state, patch); this.changes.push(this.state); }
  attach(browser) { this.#releaseAudio?.(); this.#browser = browser; ${bind} }
  crash() { this.#state.crashed = true; this.#updateAudioState(); }
  recover(browser) { this.#state.crashed = false; this.attach(browser); }
  close() { this.#closed = true; this.#releaseAudio(); }
  ${methods}
}; Session;`);
const tick = () => new Promise(resolve => setImmediate(resolve));
function frame(audible = false) {
  const actor = {_hasAudioPlayback: audible};
  return {children: [], currentWindowGlobal: {isCurrentGlobal: true, getExistingActor(name) {
    assert.equal(name, "AudioPlayback"); return actor;
  }}, actor};
}
function browser(audible = false) {
  const context = frame(audible);
  return Object.assign(new EventTarget(), { calls: [], browsingContext: context,
    mute() { this.calls.push(true); this.audioMuted = true; },
    unmute() { this.calls.push(false); this.audioMuted = false; },
    update(value, target = context) {
      target.actor._hasAudioPlayback = value;
      this.dispatchEvent(new Event(value ? "DOMAudioPlaybackStarted" : "DOMAudioPlaybackStopped"));
    },
  });
}
const a = browser(), b = browser(true), one = new Session(a), two = new Session(b);
assert.equal(two.state.audio.audible, true, "Read existing native state at attachment");
a.update(true); await tick(); assert.equal(one.state.audio.audible, true);
assert.ok(Object.isFrozen(one.state.audio));
assert.equal(one.setAudioMuted(true), true);
assert.deepEqual(structuredClone(one.state.audio), {audible: false, muted: true});
assert.equal(a.audioMuted, true); assert.equal(b.audioMuted, false, "Mute only the owning tab");
a.update(true); await tick(); assert.equal(one.state.audio.audible, false, "Queued audible event cannot override mute");
const calls = a.calls.length; assert.equal(one.setAudioMuted(true), false); assert.equal(a.calls.length, calls);
assert.throws(() => one.setAudioMuted("true"), /boolean/);
assert.equal(one.setAudioMuted(false), true); assert.equal(one.state.audio.audible, true);
a.update(false); await tick(); assert.equal(one.state.audio.audible, false, "Pause or navigation clears audibility");
one.setAudioMuted(true);
const destination = browser(true); one.attach(destination);
assert.equal(destination.audioMuted, true, "View transfer reapplies native whole-tab mute");
const count = one.changes.length; a.update(true); await tick(); assert.equal(one.changes.length, count, "Retire old controller subscription");
const first = frame(true), second = frame(true);
destination.browsingContext.children = [first, second];
one.setAudioMuted(false); destination.update(false); await tick();
assert.equal(one.state.audio.audible, true, "A stopped parent cannot hide remote-frame sound");
destination.update(false, first); await tick();
assert.equal(one.state.audio.audible, true, "Stopping one frame cannot hide another audible frame");
second.currentWindowGlobal.isCurrentGlobal = false; destination.update(false, first); await tick();
assert.equal(one.state.audio.audible, false, "Ignore retiring documents");
one.setAudioMuted(true);
one.crash(); assert.deepEqual(structuredClone(one.state.audio), {audible: false, muted: true});
one.setAudioMuted(false); one.recover(browser(true)); assert.equal(one.state.audio.audible, true);
one.close(); destination.update(true); await tick(); assert.throws(() => one.setAudioMuted(true), /Closed/);
two.close();
console.log("PASS tab audio: native initial/events, isolation, immutable state, mute, pause/navigation, transfer, crash and teardown");
