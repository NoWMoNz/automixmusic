import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// ---------- fakes for Audio / Web Audio ----------
class FakeParam {
  constructor(v) { this.value = v; this.events = []; }
  setValueAtTime(v, t) { this.value = v; this.events.push(["set", v, t]); }
  setValueCurveAtTime(c, t, d) { this.value = c[c.length - 1]; this.events.push(["curve", c[0], c[c.length - 1], t, d]); }
  linearRampToValueAtTime(v, t) { this.value = v; this.events.push(["ramp", v, t]); }
  exponentialRampToValueAtTime(v, t) { this.value = v; this.events.push(["xramp", v, t]); }
  cancelScheduledValues() { this.events.push(["cancel"]); }
}
class FakeCtx {
  constructor() { this.currentTime = 0; this.destination = {}; this.state = "running"; }
  createGain() { return { gain: new FakeParam(1), connect: (n) => n }; }
  createBiquadFilter() { return { type: "", frequency: new FakeParam(0), gain: new FakeParam(0), Q: new FakeParam(1), connect: (n) => n }; }
  createMediaElementSource() { return { connect: (n) => n }; }
  resume() { callOrder.push("ctx.resume"); return Promise.resolve(); }
}
const callOrder = [];
class FakeAudio extends EventTarget {
  static playError = null;
  constructor() {
    super();
    this.src = ""; this.currentTime = 0; this.duration = NaN; this.paused = true; this.readyState = 0;
    this.muted = false; this.playLog = [];
  }
  setAttribute() {}
  removeAttribute(k) { if (k === "src") this.src = ""; }
  load() { this.readyState = 0; }
  play() {
    this.playLog.push({ muted: this.muted, src: this.src });
    callOrder.push(this.muted ? "unlock.play" : "audio.play");
    FakeAudio.stateLog.push(["play", this]);
    if (FakeAudio.playError) { this.paused = true; return Promise.reject(FakeAudio.playError); }
    this.paused = false;
    return Promise.resolve();
  }
  pause() { this.paused = true; FakeAudio.stateLog.push(["pause", this]); }
  static stateLog = [];
  fire(type) { this.dispatchEvent(new Event(type)); }
}
globalThis.window = { AudioContext: FakeCtx };
globalThis.Audio = FakeAudio;
globalThis.MediaMetadata = class { constructor(m) { Object.assign(this, m); } };
const fakeSession = {
  metadata: null, playbackState: "none", position: null, handlers: {},
  setActionHandler(a, f) { this.handlers[a] = f; },
  setPositionState(s) { this.position = s; },
};
Object.defineProperty(globalThis.navigator, "mediaSession", { value: fakeSession, configurable: true });

const { Player } = await import("../player.js");
const { Queue } = await import("../queue.js");

const flush = () => new Promise((r) => setImmediate(r));
const TR = ["a", "b", "c", "d"].map((id) => ({ id, title: id.toUpperCase(), channel: "", thumbnail: "" }));

function makeApi(infos = {}, { healthy = true, prefix = "u", djs = {} } = {}) {
  const calls = []; // one entry per server request (info is cached per track, like api.js)
  const cache = new Map();
  return {
    calls,
    dj: (id) => Promise.resolve(djs[id] ?? null),
    trackUrl: (id) => `${prefix}/${id}`,
    info: (id) => {
      if (!cache.has(id)) {
        calls.push(id);
        cache.set(id, Promise.resolve(infos[id] ?? { loudness: -14, start: 0, end: 200, duration: 200 }));
      }
      return cache.get(id);
    },
    health: () => (healthy ? Promise.resolve() : Promise.reject(new Error("down"))),
    // in-memory audio, like api.js: audioUrl downloads once, readyAudioUrl answers synchronously
    mem: new Map(), ready: new Map(), released: [], blockAudio: false,
    audioUrl(id) {
      if (!this.mem.has(id)) {
        this.mem.set(id, new Promise((res) => {
          const done = () => { const u = `mem:${prefix}/${id}`; this.ready.set(id, u); res(u); };
          if (this.blockAudio) this.unblock = done; else Promise.resolve().then(done);
        }));
      }
      return this.mem.get(id);
    },
    readyAudioUrl(id) { return this.ready.get(id) ?? null; },
    release(keep) { this.released.push([...keep]); },
  };
}

/** Reorder so `id` comes next and let the player re-prepare its silent deck. */
function makeNext(p, id) {
  const q = p.queue;
  const t = q.tracks.splice(q.tracks.findIndex((x) => x.id === id), 1)[0];
  q.tracks.splice(q.index + 1, 0, t);
  p.queueChanged();
}

function record(p) {
  const ev = [];
  for (const t of ["track", "error", "mix", "mixend", "offline", "state", "skipwait"]) p.addEventListener(t, (e) => ev.push([t, e.detail]));
  return ev;
}

async function playing(api, fadeSec = 8) {
  const p = new Player({ api, queue: new Queue(TR), fadeSec });
  const ev = record(p);
  await p.play();
  await flush();
  return { p, ev };
}

/** Get the player into the middle of an auto mix from a → b. */
async function mixing(api, fadeSec = 8) {
  const { p, ev } = await playing(api, fadeSec);
  const out = p.activeDeck;
  out.audio.duration = 200;
  out.audio.currentTime = 199.97; // past any planned mix point (plans end by 200 s)
  p.idleDeck.audio.readyState = 4;
  out.audio.fire("timeupdate");
  assert.ok(p.mix, "mix should have started");
  return { p, ev };
}

beforeEach(() => { FakeAudio.playError = null; });

// ---------- loudness on hard start (review #4) ----------
test("hard start asks for info once and applies the loudness gain", async () => {
  const api = makeApi({ a: { loudness: -8, start: 1, end: 100, duration: 101 } });
  const { p } = await playing(api);
  await flush();
  assert.equal(api.calls.filter((id) => id === "a").length, 1);
  assert.ok(Math.abs(p.activeDeck.gain.gain.value - 0.501) < 0.01, `gain ${p.activeDeck.gain.gain.value}`);
  assert.equal(p.activeDeck.audio.currentTime, 1, "starts after leading silence");
});

// ---------- short incoming track (review #5) ----------
test("mix length is clamped by a short incoming track", async () => {
  const api = makeApi({ b: { loudness: -14, start: 0, end: 6, duration: 6 } });
  const { p } = await mixing(api, 12);
  assert.ok(p.mix.len <= 2 + 1e-9, `len ${p.mix.len}`);
});

test("incoming deck ending during a mix finishes the mix and advances", async () => {
  const api = makeApi({ b: { loudness: -14, start: 0, end: 6, duration: 6 } });
  const { p, ev } = await mixing(api, 12);
  const inc = p.mix.inc;
  inc.audio.fire("ended");
  await flush();
  assert.equal(p.mix, null);
  assert.ok(ev.some(([t]) => t === "mixend"));
  assert.equal(p.queue.current().id, "c");
  assert.equal(p.activeDeck.audio.paused, false);
});

// ---------- AbortError is not a broken track (review #6) ----------
test("play() rejected with AbortError does not report an error", async () => {
  FakeAudio.playError = new DOMException("interrupted", "AbortError");
  const p = new Player({ api: makeApi(), queue: new Queue(TR) });
  const ev = record(p);
  await p.play();
  await flush();
  assert.deepEqual(ev.filter(([t]) => t === "error"), []);
});

// ---------- jump / prev during a mix (review #11) ----------
test("jump during a mix ends the mix first", async () => {
  const { p, ev } = await mixing(makeApi());
  const done = p.jump(3);
  await flush();
  p.idleDeck.audio.readyState = 4;
  p.idleDeck.audio.fire("canplay");
  await done;
  assert.ok(ev.some(([t]) => t === "mixend"), "the running mix was finished first");
  assert.equal(p.mix?.inc.track.id, "d", "then d is mixed in");
  assert.equal(p.queue.current().id, "d");
});

test("prev during a mix ends the mix first", async () => {
  const { p } = await mixing(makeApi());
  await p.prev();
  assert.equal(p.mix, null);
});

// ---------- server down mid-session (review #2) ----------
test("media error while the server is down reports offline and keeps the queue", async () => {
  const api = makeApi();
  const { p, ev } = await playing(api);
  api.health = () => Promise.reject(new Error("down"));
  p.activeDeck.audio.fire("error");
  await flush(); await flush();
  assert.ok(ev.some(([t]) => t === "offline"), "offline event");
  assert.deepEqual(ev.filter(([t]) => t === "error"), []);
  assert.equal(p.queue.tracks.length, 4);
  assert.equal(p.queue.current().id, "a");
  assert.ok(p.decks.every((d) => d.audio.paused));
});

test("preloaded deck error while the server is down does not drop tracks", async () => {
  const api = makeApi();
  const { p, ev } = await playing(api);
  api.health = () => Promise.reject(new Error("down"));
  p.idleDeck.audio.fire("error");
  await flush(); await flush();
  const out = p.activeDeck;
  out.audio.duration = 200; out.audio.currentTime = 199;
  for (let i = 0; i < 5; i++) out.audio.fire("timeupdate");
  assert.equal(p.queue.tracks.length, 4);
  assert.ok(ev.some(([t]) => t === "offline"));
});

test("media error while the server is up still skips the track", async () => {
  const { p, ev } = await playing(makeApi());
  p.activeDeck.audio.fire("error");
  await flush(); await flush();
  assert.ok(ev.some(([t]) => t === "error"));
  assert.equal(p.queue.current().id, "b");
});

// ---------- lock screen "Now Playing" (iOS) ----------
// Device findings: iOS binds the lock screen to whichever element changed play state last
// (a pause too), and starting/stopping elements around a transition makes audio stutter.
// Design: both decks keep running; the idle deck plays silently (gain 0, looping) in standby.
const label = (p, el) => (el === p.decks[0].audio ? "deck0" : "deck1");

test("while playing, the idle deck runs silently in standby", async () => {
  const { p } = await playing(makeApi());
  const idle = p.idleDeck;
  assert.equal(idle.audio.paused, false, "idle running");
  assert.equal(idle.audio.loop, true, "idle loops so it never ends");
  assert.equal(idle.gain.gain.value, 0, "idle silent");
  assert.equal(idle.audio.muted, false);
});

test("first play starts the idle deck before the active deck, inside the tap", async () => {
  FakeAudio.stateLog.length = 0;
  const p = new Player({ api: makeApi(), queue: new Queue(TR) });
  const started = p.play();
  const plays = FakeAudio.stateLog.filter(([op]) => op === "play").map(([, el]) => el);
  assert.ok(plays.includes(p.idleDeck.audio), "idle started synchronously");
  assert.equal(plays.at(-1), p.activeDeck.audio, "active deck started last");
  await started;
});

test("starting a mix does not start or stop any element (no stutter on skip)", async () => {
  const { p } = await playing(makeApi());
  const out = p.activeDeck;
  out.audio.duration = 200;
  out.audio.currentTime = 192.5;
  p.idleDeck.audio.readyState = 4;
  FakeAudio.stateLog.length = 0;
  out.audio.fire("timeupdate");
  assert.ok(p.mix, "mix started");
  assert.deepEqual(FakeAudio.stateLog.map(([op, el]) => `${op}:${label(p, el)}`), []);
  assert.equal(p.mix.inc.audio.loop, false, "incoming no longer loops");
  assert.equal(p.mix.inc.audio.currentTime, p.mix.inStart, "incoming jumped to its start");
});

test("finishing a mix never pauses the audible deck and ends with every deck running", async () => {
  const { p } = await mixing(makeApi());
  const inc = p.mix.inc;
  FakeAudio.stateLog.length = 0;
  inc.audio.currentTime = p.mix.inStart + p.mix.len + 0.1;
  inc.audio.fire("timeupdate"); // finishes the mix
  assert.equal(p.mix, null);
  assert.ok(!FakeAudio.stateLog.some(([, el]) => el === inc.audio), "audible deck untouched");
  assert.ok(p.decks.every((d) => !d.audio.paused), "both decks running");
  assert.equal(p.idleDeck.gain.gain.value, 0, "old deck silent");
  assert.equal(p.idleDeck.audio.loop, true, "old deck in standby");
  assert.equal(FakeAudio.stateLog.at(-1)?.[0] ?? "play", "play", "last change is a play");
});

test("pause stops both decks; play resumes both with the active deck last", async () => {
  const { p } = await playing(makeApi());
  p.pause();
  assert.ok(p.decks.every((d) => d.audio.paused));
  FakeAudio.stateLog.length = 0;
  await p.play();
  assert.ok(p.decks.every((d) => !d.audio.paused), "both running again");
  const plays = FakeAudio.stateLog.filter(([op]) => op === "play").map(([, el]) => el);
  assert.equal(plays.at(-1), p.activeDeck.audio, "active deck started last");
});

test("lock screen shows the playing track once audio actually starts", async () => {
  const { p } = await playing(makeApi());
  fakeSession.metadata = null;
  fakeSession.playbackState = "none";
  p.activeDeck.audio.duration = 163;
  p.activeDeck.audio.fire("playing");
  assert.equal(fakeSession.metadata?.title, "A");
  assert.equal(fakeSession.playbackState, "playing");
  assert.equal(fakeSession.position?.duration, 163);
});

test("lock screen follows the incoming track after a mix", async () => {
  const { p } = await mixing(makeApi());
  fakeSession.metadata = null;
  p.mix.inc.audio.duration = 190;
  p.mix.inc.audio.fire("playing");
  assert.equal(fakeSession.metadata?.title, "B");
});

// iOS binds the lock screen to whichever starts last: the audio element must start after the AudioContext.
test("first play resumes the AudioContext before starting the audio element", async () => {
  callOrder.length = 0;
  const p = new Player({ api: makeApi(), queue: new Queue(TR) });
  await p.play();
  const first = callOrder.indexOf("ctx.resume");
  assert.ok(first >= 0, "ctx resumed");
  assert.ok(first < callOrder.indexOf("audio.play"), callOrder.join(" → "));
  assert.equal(callOrder.lastIndexOf("ctx.resume") < callOrder.lastIndexOf("audio.play"), true, callOrder.join(" → "));
});

test("resume after pause resumes the AudioContext before the audio element", async () => {
  const { p } = await playing(makeApi());
  p.pause();
  callOrder.length = 0;
  await p.play();
  assert.ok(callOrder.indexOf("ctx.resume") >= 0, "ctx resumed");
  assert.ok(callOrder.lastIndexOf("ctx.resume") < callOrder.lastIndexOf("audio.play"), callOrder.join(" → "));
});

// On device, Safari flipped playbackState to "paused" when the idle deck paused after its
// silent unlock, while the active deck kept playing (lock screen showed ▶ during playback).
test("idle deck pausing does not leave the lock screen saying paused", async () => {
  const { p } = await playing(makeApi());
  fakeSession.playbackState = "paused"; // what Safari did
  p.idleDeck.audio.fire("pause");
  assert.equal(fakeSession.playbackState, "playing");
});

test("lock screen state is re-asserted while the active deck plays", async () => {
  const { p } = await playing(makeApi());
  fakeSession.playbackState = "paused";
  p.activeDeck.audio.duration = 200;
  p.activeDeck.audio.currentTime = 10;
  p.activeDeck.audio.fire("timeupdate");
  assert.equal(fakeSession.playbackState, "playing");
});

test("lock screen says paused when the user pauses", async () => {
  const { p } = await playing(makeApi());
  p.pause();
  p.activeDeck.audio.fire("pause");
  assert.equal(fakeSession.playbackState, "paused");
});

test("lock screen uses the square artwork once it's ready", async () => {
  const { p } = await playing(makeApi());
  const t = p.queue.current();
  t.squareArt = "blob:square-a";
  p.refreshMetadata(t);
  assert.deepEqual(fakeSession.metadata.artwork.map((a) => [a.src, a.sizes]), [["blob:square-a", "512x512"]]);
  p.refreshMetadata(p.queue.peekNext()); // not the current track: ignored
  assert.equal(fakeSession.metadata.title, "A");
});

test("lock screen buttons are (re)registered once audio actually starts", async () => {
  const { p } = await playing(makeApi());
  fakeSession.handlers = {};
  p.activeDeck.audio.fire("playing");
  for (const a of ["play", "pause", "nexttrack", "previoustrack", "seekto"]) {
    assert.equal(typeof fakeSession.handlers[a], "function", a);
  }
});

test("lock screen next/previous buttons are wired", async () => {
  await playing(makeApi());
  for (const a of ["play", "pause", "nexttrack", "previoustrack", "seekto"]) {
    assert.equal(typeof fakeSession.handlers[a], "function", a);
  }
});

// ---------- play from memory: instant seeks (prev / scrub / mix start) ----------
test("a track already in memory is played from memory", async () => {
  const api = makeApi();
  const p = new Player({ api, queue: new Queue(TR) }); // warms a and b into memory
  await flush();
  await p.play();
  assert.equal(p.activeDeck.audio.src, "mem:u/a");
});

test("the preloaded next track is played from memory", async () => {
  const { p } = await playing(makeApi());
  await flush();
  assert.equal(p.idleDeck.audio.src, "mem:u/b");
});

test("while the next track downloads, the idle deck is left running untouched", async () => {
  const api = makeApi();
  const { p } = await playing(api);
  await flush();
  const idle = p.idleDeck;
  assert.equal(idle.audio.paused, false);
  api.blockAudio = true;
  FakeAudio.stateLog.length = 0;
  const srcBefore = idle.audio.src;
  makeNext(p, "d"); // idle must switch from b to d, which isn't in memory yet
  await flush();
  assert.equal(p.idleDeck.audio.src, srcBefore, "old track keeps playing silently until d is ready");
  assert.ok(!FakeAudio.stateLog.some(([op, el]) => op === "pause" && el === p.idleDeck.audio), "idle not paused while waiting");
  api.unblock();
  await flush();
  assert.equal(p.idleDeck.audio.src, "mem:u/d");
  assert.equal(p.idleDeck.audio.paused, false, "back in standby with the new track");
});

test("no mix starts while the next track is still downloading", async () => {
  const api = makeApi();
  const { p } = await playing(api);
  await flush();
  api.blockAudio = true;
  makeNext(p, "d"); // idle now needs d, which nothing has downloaded yet (c already was, as "after next")
  await flush();
  assert.equal(p.idleDeck.pending, true, "setup: d still downloading");
  const out = p.activeDeck;
  out.audio.duration = 200;
  out.audio.currentTime = 199;
  p.idleDeck.audio.readyState = 4;
  out.audio.fire("timeupdate");
  assert.equal(p.mix, null, "waits for the download instead of mixing in stale audio");
  api.unblock();
});

test("memory is released for tracks no longer near the playhead", async () => {
  const api = makeApi();
  const { p } = await mixing(api);
  p.mix.inc.audio.currentTime = p.mix.inStart + p.mix.len + 0.1;
  p.mix.inc.audio.fire("timeupdate");
  await flush();
  const keep = api.released.at(-1);
  assert.ok(keep.includes("b") && keep.includes("c"), JSON.stringify(keep));
  assert.ok(!keep.includes("a"), "the finished track is released");
});

// ---------- DJ transitions ----------
const beatGrid = (bpm, first, n, downbeat, camelot) =>
  ({ bpm, beats: Array.from({ length: n }, (_, i) => +(first + i * 60 / bpm).toFixed(4)), downbeat, camelot });
const DJ = {
  a: beatGrid(128, 1.0, 420, 0, "8A"), // outgoing, 200 s audible
  b: beatGrid(124, 0.5, 400, 0, "9A"), // incoming: tempo within 8%, compatible key
};
const DJ_INFO = { a: { loudness: -14, start: 0, end: 200, duration: 202 }, b: { loudness: -14, start: 0, end: 190, duration: 190 } };

async function djPlaying(djs = DJ) {
  const api = makeApi(DJ_INFO, { djs });
  const { p, ev } = await playing(api, 12); // 12 s setting allows up to 36 s → a 16-bar blend
  await flush();
  const out = p.activeDeck;
  out.audio.duration = 202;
  p.idleDeck.audio.readyState = 4;
  return { p, ev, out, api };
}

/** Let the player plan the transition, then put the outgoing track just past the planned start. */
function toMixPoint(p, out) {
  out.audio.currentTime = 100;
  out.audio.fire("timeupdate");
  assert.ok(p.plan, "plan ready");
  out.audio.currentTime = p.plan.outStart + 0.1;
  out.audio.fire("timeupdate");
}

test("beatmatched mix starts on the planned phrase, time-stretched and beat-aligned", async () => {
  const { p, out, ev } = await djPlaying();
  const bar = 240 / 128;
  // planned start: latest 4-bar phrase with 16 bars (30 s) left before 200 s
  out.audio.currentTime = 160;
  out.audio.fire("timeupdate");
  assert.equal(p.mix, null, "not before the planned phrase");
  out.audio.currentTime = 200 - 16 * bar; // past the phrase boundary
  out.audio.fire("timeupdate");
  assert.ok(p.mix, "mix started");
  const mixEv = ev.find(([t]) => t === "mix")[1];
  assert.equal(mixEv.type, "beatmatch");
  const inc = p.mix.inc.audio;
  assert.ok(Math.abs(inc.playbackRate - 128 / 124) < 1e-9, `rate ${inc.playbackRate}`);
  assert.equal(inc.preservesPitch, true);
  const late = out.audio.currentTime - p.mix.outStart;
  assert.ok(Math.abs(inc.currentTime - (0.5 + late * (128 / 124))) < 1e-6, "incoming aligned to the beat");
});

test("beatmatch swaps the bass halfway through", async () => {
  const { p, out } = await djPlaying();
  toMixPoint(p, out);
  const { inc, len } = p.mix;
  const outDeck = p.mix.out;
  const swapRamps = (d) => d.low.gain.events.filter(([k]) => k === "ramp");
  assert.ok(swapRamps(inc).some(([, v]) => v === 0), "incoming bass restored");
  assert.ok(swapRamps(outDeck).some(([, v]) => v <= -20), "outgoing bass cut");
  const incCut = inc.low.gain.events.find(([k, v]) => k === "set" && v <= -20);
  assert.ok(incCut, "incoming starts with its bass cut");
  const restoreAt = swapRamps(inc).find(([, v]) => v === 0)[2];
  assert.ok(restoreAt > len * 0.4 && restoreAt < len * 0.7, `swap at ${restoreAt} of ${len}`);
});

test("beatmatch keeps the incoming deck locked to the beat", async () => {
  const { p, out } = await djPlaying();
  toMixPoint(p, out);
  const inc = p.mix.inc.audio;
  out.audio.currentTime += 4;
  inc.currentTime = p.mix.inStart + (out.audio.currentTime - p.mix.outStart) * p.mix.rate + 0.1; // 100 ms ahead
  inc.fire("timeupdate");
  assert.ok(inc.playbackRate < p.mix.rate, "slowed down to fall back into phase");
});

test("tempos too far apart → AutoMix filter blend at normal speed", async () => {
  const djs = { a: DJ.a, b: beatGrid(95, 0.5, 300, 0, "8A") };
  const { p, out, ev } = await djPlaying(djs);
  out.audio.currentTime = 199;
  out.audio.fire("timeupdate");
  assert.equal(ev.find(([t]) => t === "mix")[1].type, "blend");
  assert.equal(p.mix.inc.audio.playbackRate, 1);
  const sweep = p.mix.out.lp.frequency.events.find(([k]) => k === "xramp");
  assert.ok(sweep && sweep[1] < 1000, "outgoing song is low-pass swept away");
});

test("crossfade mode: plain fade, no tempo change", async () => {
  const { p, out, ev } = await djPlaying();
  p.setMode("crossfade");
  p.setFade(5);
  out.audio.currentTime = 100;
  out.audio.fire("timeupdate");
  out.audio.currentTime = 195.05;
  out.audio.fire("timeupdate");
  const m = ev.find(([t]) => t === "mix")[1];
  assert.equal(m.type, "fade");
  assert.ok(Math.abs(m.len - 5) < 1e-9, `len ${m.len}`);
  assert.equal(p.mix.inc.audio.playbackRate, 1);
});

test("repeat one loops the current track instead of mixing", async () => {
  const { p, out } = await djPlaying();
  p.queue.setRepeat("one");
  out.audio.currentTime = 199.9;
  out.audio.fire("timeupdate");
  assert.equal(p.mix, null);
  assert.equal(out.audio.loop, true);
  out.audio.currentTime = 200.1; // past the audible end
  out.audio.fire("timeupdate");
  assert.equal(out.audio.currentTime, 0);
  p.queue.setRepeat("off");
  out.audio.currentTime = 100;
  out.audio.fire("timeupdate");
  assert.equal(out.audio.loop, false);
});

test("volume goes through a master gain on a perceptual curve", async () => {
  const { p } = await playing(makeApi());
  p.setVolume(0.5);
  assert.ok(Math.abs(p.master.gain.value - 0.25) < 1e-9);
});

test("after a beatmatched mix the tempo glides back to normal", async () => {
  const { p, out } = await djPlaying();
  toMixPoint(p, out);
  const inc = p.mix.inc;
  inc.audio.currentTime = p.mix.inStart + p.mix.len * p.mix.rate + 0.1;
  inc.audio.fire("timeupdate"); // mix ends
  assert.equal(p.mix, null);
  for (let i = 0; i < 400; i++) { inc.audio.currentTime += 0.25; inc.audio.fire("timeupdate"); }
  assert.equal(inc.audio.playbackRate, 1);
});

test("skip button in AutoMix: beatmatched quick mix, incoming pre-rolled onto the next beat", async () => {
  const { p, out, ev } = await djPlaying();
  out.audio.currentTime = 50.1;
  out.audio.fire("timeupdate");
  await p.next();
  const m = ev.find(([t]) => t === "mix")[1];
  assert.equal(m.type, "beatmatch");
  assert.equal(m.bars, 2);
  const inc = p.mix.inc.audio;
  assert.ok(inc.currentTime < p.mix.inStart, "starts just before its downbeat");
  assert.ok(Math.abs(inc.playbackRate - 128 / 124) < 1e-9);
  assert.equal(p.queue.current().id, "b");
});

test("skip button with crossfade mode → plain short fade", async () => {
  const { p, out, ev } = await djPlaying();
  p.setMode("crossfade");
  out.audio.currentTime = 50;
  await p.next();
  assert.equal(ev.find(([t]) => t === "mix")[1].type, "fade");
});

// ---------- skipping never silences the playing song ----------
const pausesOf = (el) => FakeAudio.stateLog.filter(([op, e]) => op === "pause" && e === el).length;

test("skip while the next track is still downloading: song keeps playing, next mixes in once it can play", async () => {
  const api = makeApi();
  api.blockAudio = true; // in-memory copies never finish: like a slow phone connection
  const { p, ev } = await playing(api);
  const audible = p.activeDeck.audio;
  FakeAudio.stateLog.length = 0;
  const done = p.next();
  await flush();
  assert.equal(pausesOf(audible), 0, "the playing song is not stopped");
  assert.equal(p.queue.current().id, "a");
  assert.equal(p.mix, null);
  const idle = p.idleDeck;
  assert.equal(idle.audio.src, "u/b", "next track streams into the silent deck");
  assert.ok(ev.some(([t, d]) => t === "skipwait" && d.to.id === "b"));
  idle.audio.readyState = 4;
  idle.audio.fire("canplay");
  await done;
  assert.ok(p.mix, "mixes in once it can play");
  assert.equal(p.queue.current().id, "b");
  assert.equal(pausesOf(audible), 0);
});

test("pressing skip again while waiting moves the target one further", async () => {
  const api = makeApi();
  api.blockAudio = true;
  const { p } = await playing(api);
  const first = p.next();
  await flush();
  const second = p.next();
  await flush();
  const idle = p.idleDeck;
  assert.equal(idle.audio.src, "u/c");
  idle.audio.readyState = 4;
  idle.audio.fire("canplay");
  await Promise.all([first, second]);
  assert.equal(p.queue.current().id, "c");
  assert.ok(p.mix);
});

test("skipping again during a skip-mix never pauses the audible deck", async () => {
  const api = makeApi();
  const { p } = await playing(api);
  await flush();
  p.idleDeck.audio.readyState = 4;
  await p.next(); // a → b, mixing
  assert.ok(p.mix);
  const audible = p.activeDeck.audio;
  FakeAudio.stateLog.length = 0;
  const done = p.next(); // b → c while still mixing
  await flush();
  assert.equal(pausesOf(audible), 0);
  p.idleDeck.audio.readyState = 4;
  p.idleDeck.audio.fire("canplay");
  await done;
  assert.equal(p.queue.current().id, "c");
  assert.equal(pausesOf(audible), 0);
});

test("a broken track met while skipping is dropped and the skip goes on to the next one", async () => {
  const api = makeApi();
  api.blockAudio = true;
  const { p } = await playing(api);
  const done = p.next();
  await flush();
  p.idleDeck.failed = true;
  p.idleDeck.audio.fire("error");
  await flush(); await flush();
  assert.ok(!p.queue.tracks.some((t) => t.id === "b"), "broken track dropped");
  assert.equal(p.idleDeck.audio.src, "u/c");
  p.idleDeck.audio.readyState = 4;
  p.idleDeck.audio.fire("canplay");
  await done;
  await flush();
  assert.equal(p.queue.current().id, "c");
});

test("the incoming song stays silent until its seek has landed (no jump-back heard)", async () => {
  const api = makeApi();
  const { p } = await playing(api);
  await flush();
  const idle = p.idleDeck;
  idle.audio.readyState = 4;
  idle.audio.seeking = true; // Safari: the jump to the start point hasn't happened yet
  await p.next();
  const rises = () => idle.gain.gain.events.filter(([k]) => k === "curve").length;
  assert.equal(rises(), 0, "not faded in yet");
  idle.audio.seeking = false;
  idle.audio.fire("seeked");
  assert.equal(rises(), 1, "fades in once the seek landed");
});

// ---------- start faster: warm the first tracks as soon as a playlist is set ----------
test("setting a queue starts preparing the first two tracks before play", async () => {
  const api = makeApi();
  const p = new Player({ api, queue: new Queue([]) });
  api.calls.length = 0;
  p.setQueue(new Queue(TR), api);
  assert.deepEqual(api.calls.slice().sort(), ["a", "b"]);
});

// ---------- new api on reconnect (review #3) ----------
test("setQueue with a new api uses the new server for tracks", async () => {
  const { p } = await playing(makeApi());
  const api2 = makeApi({}, { prefix: "new" });
  p.setQueue(new Queue(TR), api2);
  await p.play();
  assert.equal(p.activeDeck.audio.src, "new/a");
});
