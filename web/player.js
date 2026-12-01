// Two-deck player: <audio> → MediaElementSource → low-shelf → gain → speakers.
// Crossfades are scheduled on the audio thread (AudioParam automation) and
// driven by media events, which keep firing while the phone is locked.

import { gainFor, mixLength, mixStartAt, equalPowerCurves, normalizeInfo } from "./mixer.js";

const SHELF_HZ = 200;
const SHELF_CUT_DB = -12;
const MANUAL_FADE = 3;

export class Player extends EventTarget {
  constructor({ api, queue, fadeSec = 8 }) {
    super();
    this.api = api;
    this.queue = queue;
    this.fadeSec = fadeSec;
    this.ctx = null;
    this.decks = [this.#makeDeck(0), this.#makeDeck(1)];
    this.active = 0;
    this.mix = null; // { out, inc, len, inStart }
    this.#setupMediaSession();
    this.#warm();
  }

  get activeDeck() { return this.decks[this.active]; }
  get idleDeck() { return this.decks[1 - this.active]; }
  get playing() { return !this.activeDeck.audio.paused; }

  // ---------- public API ----------

  async play() {
    this.#ensureContext();
    // Resume the AudioContext BEFORE starting the <audio> element: iOS binds the lock screen
    // to whatever started last, and only the element passes lock-screen buttons to our
    // handlers (bound to the context, "pause" just muted it while the song ran on).
    this.ctx?.resume();
    // Start the idle deck's silent standby first (inside the tap, so iOS lets it play later),
    // then the active deck, so the audible deck is the last element to start.
    this.#startIdle();
    const d = this.activeDeck;
    if (!d.track || d.track !== this.queue.current()) {
      return this.#hardStart(); // its audio.play() runs synchronously inside the tap
    }
    const track = d.track;
    const p = d.audio.play(); // call synchronously inside the tap (iOS)
    if (this.mix) this.mix.inc.audio.play();
    try { await p; } catch (e) { this.#playFailed(track, e); }
    this.#prefetch();
  }

  pause() {
    if (this.mix) this.#finishMix();
    for (const d of this.decks) d.audio.pause();
  }

  async next(fadeSec = MANUAL_FADE) {
    if (!this.queue.peekNext()) return;
    const idle = this.idleDeck;
    if (this.playing && !this.mix && idle.track === this.queue.peekNext() && !idle.failed && !idle.pending) {
      this.#startMix(fadeSec);
    } else {
      if (this.mix) this.#finishMix();
      this.queue.next();
      await this.#hardStart();
    }
  }

  async prev() {
    if (this.mix) this.#finishMix();
    if (this.activeDeck.audio.currentTime > 3 || !this.queue.prev()) {
      this.seek(this.activeDeck.info?.start ?? 0);
      return;
    }
    await this.#hardStart();
  }

  async jump(i) {
    if (this.mix) this.#finishMix();
    this.queue.jump(i);
    await this.#hardStart();
  }

  seek(sec) {
    if (this.mix) this.#finishMix();
    const a = this.activeDeck.audio;
    if (Number.isFinite(sec)) a.currentTime = Math.max(0, Math.min(sec, (a.duration || sec) - 0.25));
  }

  setFade(sec) { this.fadeSec = sec; }

  /** Point at a (possibly new) server, e.g. after reconnecting to a new tunnel URL. */
  setApi(api) {
    this.api = api;
    for (const d of this.decks) { if (d.audio.paused) this.#load(d, null); }
  }

  /** Replace the queue (new playlist). Stops playback; call play() from a tap afterwards. */
  setQueue(queue, api = this.api) {
    if (this.mix) this.#finishMix();
    this.api = api;
    for (const d of this.decks) { d.audio.pause(); this.#load(d, null); }
    this.queue = queue;
    this.active = 0;
    this.#announce();
    this.#warm();
  }

  /** Ask the server to fetch the first tracks now, so pressing play doesn't wait for YouTube. */
  #warm() {
    for (const t of [this.queue.current(), this.queue.peekNext()]) {
      if (!t) continue;
      this.api.info(t.id).catch(() => {});
      this.api.audioUrl?.(t.id);
    }
  }

  /** Call after the queue's order changed (e.g. shuffle) so the preloaded next track is right. */
  queueChanged() {
    if (!this.mix) this.#prefetch(true);
  }

  // ---------- internals ----------

  #makeDeck(n) {
    const audio = new Audio();
    audio.crossOrigin = "anonymous";
    audio.preload = "auto";
    audio.setAttribute("playsinline", "");
    const deck = { n, audio, gain: null, shelf: null, track: null, info: null, failed: false };
    audio.addEventListener("timeupdate", () => this.#onTime(deck));
    audio.addEventListener("ended", () => this.#onEnded(deck));
    audio.addEventListener("error", () => this.#onError(deck));
    audio.addEventListener("loadedmetadata", () => {
      if (deck.info) deck.info = normalizeInfo(deck.info, audio.duration);
    });
    // Any deck: Safari sets the lock screen to "paused" when ANY element pauses (seen on device
    // when the idle deck paused after its unlock), so always re-derive it from the active deck.
    for (const ev of ["playing", "pause", "waiting"]) {
      audio.addEventListener(ev, () => this.#emitState());
    }
    // iOS binds the lock screen when audio starts and ignores metadata and button handlers
    // registered before that (verified on device): re-register them once this deck really plays.
    audio.addEventListener("playing", () => {
      if (deck !== this.activeDeck) return;
      this.#setupMediaSession();
      this.#setMetadata(deck.track);
      this.#updatePosition();
    });
    return deck;
  }

  #ensureContext() {
    if (this.ctx) return;
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    for (const d of this.decks) {
      d.shelf = this.ctx.createBiquadFilter();
      d.shelf.type = "lowshelf";
      d.shelf.frequency.value = SHELF_HZ;
      d.shelf.gain.value = 0;
      d.gain = this.ctx.createGain();
      d.gain.gain.value = d === this.activeDeck ? 1 : 0;
      this.ctx.createMediaElementSource(d.audio).connect(d.shelf).connect(d.gain).connect(this.ctx.destination);
    }
  }

  /*
   * Standby: the idle deck keeps playing silently (gain 0, looping) whenever the player plays.
   * Found on device: iOS binds the lock screen to the element whose play state changed last
   * (pauses included) and stutters when elements start/stop mid-song. With both decks always
   * running, a mix starts/stops nothing, and whichever deck iOS binds to is playing (⏸).
   */
  #startIdle() {
    const idle = this.idleDeck;
    if (!idle.track && this.queue.peekNext()) this.#load(idle, this.queue.peekNext());
    // Still downloading: play() inside the tap anyway — it has no source so nothing starts,
    // but iOS then lets this element play later without a tap.
    if (!idle.audio.src) idle.audio.play().catch(() => {});
    this.#standby(idle);
  }

  #standby(deck) {
    if (!deck.audio.src || !deck.track || deck.failed || deck.pending || !this.ctx) return;
    deck.audio.loop = true;
    this.#setGain(deck, 0);
    if (deck.shelf) deck.shelf.gain.value = 0;
    if (deck.audio.paused) deck.audio.play().catch((e) => this.#playFailed(deck.track, e));
  }

  /**
   * Load a track into a deck. Tracks play from memory (whole file downloaded once) so seeking is
   * instant; a seek on a streamed track re-fetched through the tunnel (0.25–1.3 s measured).
   * `stream`: start now even if the track isn't in memory yet (a hard start the user waits on).
   * Otherwise, while it downloads, the element is left untouched — still running its old audio
   * silently — because pausing/emptying it would flip the iOS lock screen to ▶.
   */
  #load(deck, track, { stream = false } = {}) {
    deck.track = track;
    deck.info = null;
    deck.failed = false;
    deck.pending = false;
    if (!track) {
      deck.srcTrack = null;
      deck.audio.loop = false;
      deck.audio.removeAttribute("src");
      deck.audio.load();
      return;
    }
    const setSrc = (url) => {
      deck.srcTrack = track;
      deck.audio.loop = false;
      deck.audio.src = url;
      deck.audio.load();
    };
    const ready = this.api.readyAudioUrl?.(track.id);
    if (ready) {
      setSrc(ready);
    } else if (stream || !this.api.audioUrl) {
      setSrc(this.api.trackUrl(track.id));
      this.api.audioUrl?.(track.id); // keep it in memory for next time
    } else {
      deck.pending = true;
      this.api.audioUrl(track.id).then((url) => {
        if (deck.track !== track) return;
        deck.pending = false;
        setSrc(url);
        if (this.playing && deck !== this.activeDeck) this.#standby(deck);
        this.#releaseUnused();
      });
    }
    const apply = (info) => {
      if (deck.track !== track) return;
      deck.info = normalizeInfo(info, deck.audio.duration || 0);
      // Hard-started (active, not mixing) deck: skip leading silence and match loudness now.
      if (deck === this.activeDeck && !this.mix) {
        if (deck.info.start > 0 && deck.audio.currentTime < 0.5) deck.audio.currentTime = deck.info.start;
        this.#setGain(deck, gainFor(deck.info.loudness));
      }
    };
    this.api.info(track.id).then(apply, () => apply(null));
  }

  /** play() failed: AbortError just means it was interrupted by a newer action. */
  #playFailed(track, e) {
    if (e?.name === "AbortError") return;
    this.#emit("error", { track, message: String(e) });
  }

  #goOffline() {
    if (this.mix) this.#finishMix();
    for (const d of this.decks) { d.audio.pause(); d.track = null; d.failed = false; }
    this.#emit("offline", {});
    this.#emitState();
  }

  #prefetch(force = false) {
    const nxt = this.queue.peekNext();
    const idle = this.idleDeck;
    if (force || idle.track !== nxt || idle.failed) this.#load(idle, nxt);
    if (this.playing) this.#standby(idle);
    const after = this.queue.tracks[this.queue.index + 2];
    if (after) this.api.audioUrl?.(after.id); // download the one after next in the background
    this.#releaseUnused();
  }

  /** Free in-memory tracks that neither deck holds and that aren't coming up next. */
  #releaseUnused() {
    if (!this.api.release) return;
    const after = this.queue.tracks[this.queue.index + 2];
    const keep = [...this.decks.flatMap((d) => [d.track, d.srcTrack]), this.queue.peekNext(), after];
    this.api.release([...new Set(keep.filter(Boolean).map((t) => t.id))]);
  }

  #setGain(deck, value) {
    if (!deck.gain) return;
    const g = deck.gain.gain;
    g.cancelScheduledValues(this.ctx.currentTime);
    g.setValueAtTime(value, this.ctx.currentTime);
  }

  async #hardStart() {
    this.#ensureContext();
    const d = this.activeDeck;
    d.audio.pause(); // the idle deck keeps its standby; #prefetch below reloads it if needed
    this.#load(d, this.queue.current(), { stream: true });
    this.#setGain(d, 1);
    if (d.shelf) d.shelf.gain.value = 0;
    this.#setGain(this.idleDeck, 0);
    this.#announce();
    const track = d.track;
    try { await d.audio.play(); } catch (e) { this.#playFailed(track, e); }
    this.#prefetch();
  }

  #onTime(deck) {
    if (deck === this.activeDeck && !this.mix) {
      const a = deck.audio;
      this.#emit("time", { pos: a.currentTime, dur: deck.info?.duration || a.duration || 0 });
      this.#updatePosition();
      this.#syncLockScreenState();
      const info = deck.info && deck.info.end > 0 ? deck.info : null;
      if (info && this.fadeSec > 0 && a.currentTime >= mixStartAt(info, this.fadeSec)) {
        this.#autoAdvance();
      } else if (info && this.fadeSec === 0 && a.currentTime >= info.end) {
        this.#autoAdvance();
      }
    } else if (this.mix && deck === this.mix.inc) {
      const m = this.mix;
      this.#emit("time", { pos: deck.audio.currentTime, dur: deck.info?.duration || deck.audio.duration || 0 });
      if (deck.audio.currentTime >= m.inStart + m.len) this.#finishMix();
    }
  }

  #onEnded(deck) {
    if (this.mix && deck === this.mix.out) { this.#finishMix(); return; }
    if (this.mix && deck === this.mix.inc) this.#finishMix(); // incoming was shorter than the mix
    if (deck === this.activeDeck && !this.mix) {
      if (this.queue.peekNext()) { this.queue.next(); this.#hardStart(); }
      else this.#emitState();
    }
  }

  async #onError(deck) {
    const track = deck.track;
    if (!track) return;
    // A dead server looks like a broken track; check before skipping anything.
    try { await this.api.health(); } catch { this.#goOffline(); return; }
    if (deck.track !== track) return;
    deck.failed = true;
    this.#emit("error", { track, message: "โหลดเพลงไม่ได้" });
    if (deck === this.activeDeck && !this.mix) {
      if (this.queue.next()) this.#hardStart();
    }
  }

  #autoAdvance() {
    const idle = this.idleDeck;
    if (!this.queue.peekNext()) return; // last track: let it play out
    if (idle.failed) {
      // Skip the broken track and preload the one after it.
      this.queue.next();
      const skipTo = this.queue.peekNext();
      this.queue.prev();
      this.queue.tracks.splice(this.queue.index + 1, 1);
      this.#load(idle, skipTo);
      return;
    }
    if (idle.track !== this.queue.peekNext()) { this.#prefetch(); return; }
    if (idle.pending) return; // still downloading; its element still holds the previous track
    if (idle.audio.readyState < 2) return; // not buffered yet; try again on next timeupdate
    this.#startMix(this.fadeSec);
  }

  #startMix(fadeSec) {
    const out = this.activeDeck;
    const inc = this.idleDeck;
    const outInfo = out.info ?? normalizeInfo(null, out.audio.duration || 0);
    const remaining = Math.max(0.1, (outInfo.end || out.audio.duration) - out.audio.currentTime);
    const inStart = inc.info?.start ?? 0;
    const inLen = inc.info?.end > 0 ? mixLength(fadeSec, inc.info.end - inStart) : Infinity;
    const len = Math.max(0.05, Math.min(mixLength(fadeSec, outInfo.end - outInfo.start), remaining, inLen));
    inc.audio.loop = false; // leaving standby: it is already running, just jump to its start
    inc.audio.currentTime = inStart;
    this.mix = { out, inc, len, inStart };
    this.queue.next();
    this.active = inc.n;
    this.#emit("mix", { len, from: out.track, to: inc.track });
    this.#announce();

    if (!this.ctx) { inc.audio.play(); out.audio.pause(); this.mix = null; return; }
    const now = this.ctx.currentTime;
    const { fadeOut, fadeIn } = equalPowerCurves(64);
    const gOut = out.gain.gain.value || 1;
    const gIn = gainFor(inc.info?.loudness ?? null);
    out.gain.gain.cancelScheduledValues(now);
    inc.gain.gain.cancelScheduledValues(now);
    out.gain.gain.setValueCurveAtTime(fadeOut.map((v) => v * gOut), now, len);
    inc.gain.gain.setValueCurveAtTime(fadeIn.map((v) => v * gIn), now, len);
    inc.shelf.gain.setValueAtTime(0, now);
    out.shelf.gain.setValueAtTime(0, now);
    out.shelf.gain.linearRampToValueAtTime(SHELF_CUT_DB, now + len);
    // Normally already running in standby; start it only if it wasn't (e.g. not loaded in time).
    if (inc.audio.paused) inc.audio.play().catch((e) => this.#playFailed(inc.track, e));
  }

  #finishMix() {
    const m = this.mix;
    if (!m) return;
    this.mix = null;
    // The old deck is NOT paused (that stuttered and stole the lock screen); it is silenced
    // and goes straight back to standby with the next track via #prefetch.
    m.out.audio.loop = true; // keeps running silently even if the next track is still downloading
    if (this.ctx) {
      const now = this.ctx.currentTime;
      m.out.gain.gain.cancelScheduledValues(now);
      m.out.gain.gain.setValueAtTime(0, now);
      m.inc.gain.gain.cancelScheduledValues(now);
      m.inc.gain.gain.setValueAtTime(gainFor(m.inc.info?.loudness ?? null), now);
      m.out.shelf.gain.cancelScheduledValues(now);
      m.out.shelf.gain.setValueAtTime(0, now);
    }
    this.#prefetch(true);
    this.#emit("mixend", {});
    this.#emitState();
  }

  #announce() {
    const t = this.queue.current();
    this.#emit("track", t);
    this.#setMetadata(t);
  }

  #setMetadata(t) {
    if (!("mediaSession" in navigator) || !t) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.channel,
      artwork: [{ src: t.thumbnail, sizes: "320x180", type: "image/jpeg" }],
    });
  }

  #updatePosition() {
    const a = this.activeDeck.audio;
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
    if (!(a.duration > 0) || !Number.isFinite(a.duration)) return;
    try {
      navigator.mediaSession.setPositionState({ duration: a.duration, position: Math.min(a.currentTime, a.duration), playbackRate: 1 });
    } catch { /* ignore */ }
  }

  #setupMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (a, f) => { try { ms.setActionHandler(a, f); } catch { /* unsupported */ } };
    set("play", () => this.play());
    set("pause", () => this.pause());
    set("nexttrack", () => this.next());
    set("previoustrack", () => this.prev());
    set("seekto", (e) => this.seek(e.seekTime));
  }

  #emitState() {
    const a = this.activeDeck.audio;
    const state = a.paused ? "paused" : a.readyState < 3 ? "loading" : "playing";
    this.#syncLockScreenState();
    this.#emit("state", state);
  }

  /** Keep the lock screen's play/pause in line with the active deck (Safari may overwrite it). */
  #syncLockScreenState() {
    if (!("mediaSession" in navigator)) return;
    const want = this.activeDeck.audio.paused ? "paused" : "playing";
    if (navigator.mediaSession.playbackState !== want) navigator.mediaSession.playbackState = want;
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
