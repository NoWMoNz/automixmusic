// Two-deck DJ player. Per deck:
//   <audio> → MediaElementSource → EQ low/mid/high → low-pass → gain → master volume → speakers
// Transitions (see planTransition) are scheduled on the audio thread (AudioParam automation)
// and driven by media events, which keep firing while the phone is locked.

import { gainFor, mixLength, mixStartAt, equalPowerCurves, normalizeInfo, planTransition, planSkip, AUTOMIX_BLEND } from "./mixer.js?v=21";

const EQ = { low: ["lowshelf", 150], mid: ["peaking", 1000], high: ["highshelf", 5000] };
const BASS_KILL_DB = -26;
const LP_OPEN = 20000; // low-pass fully open (Hz)
const LP_CLOSED = 350; // where the AutoMix blend sweeps the outgoing song to
const RATE_GLIDE_STEP = 0.0025; // per timeupdate (~4/s): back to normal tempo over a few bars
const DRIFT_GAIN = 0.5; // beat-lock correction strength
const MAX_NUDGE = 0.03;

export class Player extends EventTarget {
  constructor({ api, queue, mode = "automix", fadeSec = 6, volume = 1 }) {
    super();
    this.api = api;
    this.queue = queue;
    this.mode = mode; // "automix" | "crossfade" | "off" (Apple Music's song transitions)
    this.fadeSec = fadeSec; // crossfade length
    this.volume = volume;
    this.ctx = null;
    this.master = null;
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
    this.skip = null;
    if (this.mix) this.#finishMix();
    for (const d of this.decks) d.audio.pause();
  }

  /**
   * Skip forward. While playing, the song that's on never stops: the target is loaded into the
   * silent deck and mixed in as soon as it can play (stopping and restarting the audible element
   * left a silent gap while the new track downloaded, and upsets the iOS lock screen).
   * Pressing again while it loads moves the target one further.
   */
  async next() {
    const target = this.queue.after(this.skip ? this.skip.target : this.queue.current());
    if (!target) return;
    if (!this.playing) { // nothing audible to keep going: just move there
      if (this.mix) this.#finishMix();
      this.queue.jump(this.queue.tracks.indexOf(target));
      return this.#hardStart();
    }
    return this.#skipTo(target);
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
    const target = this.queue.tracks[i];
    if (this.playing && target && target !== this.queue.current()) return this.#skipTo(target);
    if (this.mix) this.#finishMix();
    this.queue.jump(i);
    await this.#hardStart();
  }

  seek(sec) {
    if (this.mix) this.#finishMix();
    const a = this.activeDeck.audio;
    if (Number.isFinite(sec)) a.currentTime = Math.max(0, Math.min(sec, (a.duration || sec) - 0.25));
  }

  /** Where the shown track is right now (read every frame for a smooth progress bar). */
  position() {
    const d = this.activeDeck;
    return { pos: d.audio.currentTime || 0, dur: d.info?.duration || d.audio.duration || 0 };
  }

  setFade(sec) { this.fadeSec = sec; this.plan = null; }

  setMode(mode) { this.mode = mode; this.plan = null; }

  /** 0–1, on a perceptual (squared) curve. */
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (!this.master) return;
    const g = this.master.gain;
    g.cancelScheduledValues(this.ctx.currentTime);
    g.setValueAtTime(this.volume ** 2, this.ctx.currentTime);
  }

  /** Point at a (possibly new) server, e.g. after reconnecting to a new tunnel URL. */
  setApi(api) {
    this.api = api;
    for (const d of this.decks) { if (d.audio.paused) this.#load(d, null); }
  }

  /** Replace the queue (new playlist). Stops playback; call play() from a tap afterwards. */
  setQueue(queue, api = this.api) {
    this.skip = null;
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
    audio.preservesPitch = true; // tempo changes for beatmatching must not change the key
    audio.webkitPreservesPitch = true;
    const deck = { n, audio, gain: null, low: null, mid: null, high: null,
                   track: null, info: null, dj: null, failed: false };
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
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume ** 2;
    this.master.connect(ctx.destination);
    for (const d of this.decks) {
      for (const [band, [type, hz]] of Object.entries(EQ)) {
        d[band] = ctx.createBiquadFilter();
        d[band].type = type;
        d[band].frequency.value = hz;
        d[band].gain.value = 0;
      }
      d.lp = ctx.createBiquadFilter();
      d.lp.type = "lowpass";
      d.lp.frequency.value = LP_OPEN;
      d.gain = ctx.createGain();
      d.gain.gain.value = d === this.activeDeck ? 1 : 0;
      ctx.createMediaElementSource(d.audio).connect(d.low).connect(d.mid).connect(d.high).connect(d.lp)
        .connect(d.gain).connect(this.master);
    }
  }

  /** EQ flat, filter open. */
  #resetFx(deck) {
    if (!deck.low || !this.ctx) return;
    const now = this.ctx.currentTime;
    for (const p of [deck.low.gain, deck.mid.gain, deck.high.gain]) {
      p.cancelScheduledValues(now);
      p.setValueAtTime(0, now);
    }
    deck.lp.frequency.cancelScheduledValues(now);
    deck.lp.frequency.setValueAtTime(LP_OPEN, now);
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
    deck.audio.playbackRate = 1;
    this.#setGain(deck, 0);
    this.#resetFx(deck);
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
    deck.dj = null;
    deck.failed = false;
    deck.pending = false;
    this.plan = null;
    if (track) {
      this.api.dj?.(track.id).then((dj) => {
        if (deck.track !== track) return;
        deck.dj = dj;
        this.plan = null;
        if (dj && deck === this.activeDeck) this.#emit("dj", { track, dj });
      });
    }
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

  /** Load `target` into the silent deck (keeping the audible one playing), then mix into it. */
  async #skipTo(target) {
    if (this.mix) this.#finishMix();
    const idle = this.idleDeck;
    const token = { target };
    this.skip = token;
    if (idle.track !== target || idle.pending || idle.failed) this.#load(idle, target, { stream: true });
    this.#standby(idle); // running silently, so it buffers and iOS lets it be heard later
    if (!(idle.srcTrack === target && idle.audio.readyState >= 2)) {
      this.#emit("skipwait", { to: target });
      const ok = await this.#canPlay(idle, target);
      if (this.skip !== token) return; // another skip, a pause or a new track took over
      if (!ok) {
        this.skip = null;
        try { await this.api.health(); } catch { return; } // server gone: #onError reports it
        this.#emit("error", { track: target, message: "โหลดเพลงไม่ได้" });
        this.queue.remove(target);
        return this.next();
      }
    }
    this.skip = null;
    if (!this.playing) return;
    const out = this.activeDeck;
    const outInfo = out.info ?? normalizeInfo(null, out.audio.duration || 0);
    this.#startMix(planSkip({ info: outInfo, dj: out.dj }, { info: idle.info, dj: idle.dj },
                            { mode: this.mode, fadeSec: this.fadeSec, now: out.audio.currentTime }));
  }

  /** Resolves true once `deck` can play `track`, false if it errors (or not ready after 20 s). */
  #canPlay(deck, track) {
    return new Promise((resolve) => {
      const a = deck.audio;
      const finish = (ok) => {
        clearTimeout(timer);
        a.removeEventListener("canplay", yes);
        a.removeEventListener("error", no);
        resolve(ok);
      };
      const yes = () => { if (deck.srcTrack === track && !deck.pending) finish(true); };
      const no = () => finish(false);
      a.addEventListener("canplay", yes);
      a.addEventListener("error", no);
      const timer = setTimeout(() => finish(deck.srcTrack === track && a.readyState >= 2), 20000);
    });
  }

  #prefetch(force = false) {
    if (this.skip) return; // the silent deck is busy loading the skip target
    const nxt = this.queue.peekNext();
    const idle = this.idleDeck;
    if (force || idle.track !== nxt || idle.failed) this.#load(idle, nxt);
    if (this.playing) this.#standby(idle);
    const after = this.queue.peek(2);
    if (after) this.api.audioUrl?.(after.id); // download the one after next in the background
    this.#releaseUnused();
  }

  /** Free in-memory tracks that neither deck holds and that aren't coming up next. */
  #releaseUnused() {
    if (!this.api.release) return;
    const after = this.queue.peek(2);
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
    this.skip = null;
    this.#ensureContext();
    const d = this.activeDeck;
    d.audio.pause(); // the idle deck keeps its standby; #prefetch below reloads it if needed
    this.#load(d, this.queue.current(), { stream: true });
    this.#setGain(d, 1);
    this.#resetFx(d);
    d.audio.playbackRate = 1;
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
      // After a beatmatched mix, ease the stretched tempo back to the track's own.
      if (a.playbackRate !== 1) {
        const r = a.playbackRate;
        a.playbackRate = Math.abs(r - 1) <= RATE_GLIDE_STEP ? 1 : r - Math.sign(r - 1) * RATE_GLIDE_STEP;
      }
      const info = deck.info && deck.info.end > 0 ? deck.info : null;
      // Repeat one: loop the audible part of this track (the loop flag covers a late timeupdate).
      const one = this.queue.repeat === "one";
      if (a.loop !== one) a.loop = one;
      if (one) {
        if (info && a.currentTime >= info.end) a.currentTime = info.start;
        return;
      }
      if (!info || this.skip) return; // a skip is loading: it does the mixing
      const plan = this.#currentPlan();
      const startAt = plan ? plan.outStart
        : this.mode === "off" ? info.end
        : mixStartAt(info, this.mode === "crossfade" ? this.fadeSec : AUTOMIX_BLEND);
      if (a.currentTime >= startAt) this.#autoAdvance(plan);
    } else if (this.mix && deck === this.mix.inc) {
      const m = this.mix;
      const a = deck.audio;
      this.#emit("time", { pos: a.currentTime, dur: deck.info?.duration || a.duration || 0 });
      if (m.type === "beatmatch") {
        // Keep the incoming beat locked to the outgoing one: nudge its speed by the phase error.
        const expected = m.inStart + (m.out.audio.currentTime - m.outStart) * m.rate;
        const err = a.currentTime - expected;
        const nudge = Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, err * DRIFT_GAIN));
        a.playbackRate = m.rate * m.out.audio.playbackRate * (1 - nudge);
      }
      if (a.currentTime >= m.inStart + m.len * m.rate) this.#finishMix();
    }
  }

  /** The planned transition from the current track into the preloaded next one (cached). */
  #currentPlan() {
    const out = this.activeDeck;
    const inc = this.idleDeck;
    if (!out.info || !inc.info || inc.pending || inc.track !== this.queue.peekNext()) return null;
    const key = `${out.track?.id}>${inc.track?.id}>${this.mode}>${this.fadeSec}>${!!out.dj}>${!!inc.dj}`;
    if (this.plan?.key !== key) {
      this.plan = { key, ...planTransition({ info: out.info, dj: out.dj }, { info: inc.info, dj: inc.dj },
                                           { mode: this.mode, fadeSec: this.fadeSec }) };
    }
    return this.plan;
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

  #autoAdvance(plan) {
    const idle = this.idleDeck;
    if (!this.queue.peekNext()) return; // last track: let it play out
    if (idle.failed) {
      // Skip the broken track and preload the one after it.
      this.queue.removeNext();
      this.#load(idle, this.queue.peekNext());
      return;
    }
    if (idle.track !== this.queue.peekNext()) { this.#prefetch(); return; }
    if (idle.pending) return; // still downloading; its element still holds the previous track
    if (idle.audio.readyState < 2) return; // not buffered yet; try again on next timeupdate
    const len = this.mode === "off" ? 0.05 : this.mode === "crossfade" ? this.fadeSec : AUTOMIX_BLEND;
    this.#startMix(plan ?? this.#fadePlan(len, this.activeDeck.audio.currentTime));
  }

  /** A plain equal-power fade starting now (manual skip, or no plan available). */
  #fadePlan(fadeSec, outStart) {
    const out = this.activeDeck;
    const inc = this.idleDeck;
    const outInfo = out.info ?? normalizeInfo(null, out.audio.duration || 0);
    const remaining = Math.max(0.1, (outInfo.end || out.audio.duration) - outStart);
    const inStart = inc.info?.start ?? 0;
    const inLen = inc.info?.end > 0 ? mixLength(fadeSec, inc.info.end - inStart) : Infinity;
    const len = Math.max(0.05, Math.min(mixLength(fadeSec, outInfo.end - outInfo.start), remaining, inLen));
    return { type: "fade", outStart, inStart, len, rate: 1, bars: 0 };
  }

  #startMix(plan) {
    const out = this.activeDeck;
    const inc = this.idleDeck;
    // timeupdate fires ~4×/s, so we usually arrive a little after the planned beat; a beatmatch
    // makes up for it by starting the incoming that much further in, keeping the beats aligned.
    // A skip starts the incoming a moment BEFORE its downbeat (late < 0) so it lands on the next beat.
    const behind = out.audio.currentTime - plan.outStart;
    const late = plan.type !== "beatmatch" ? 0 : plan.skip ? behind : Math.max(0, behind);
    const remaining = Math.max(0.05, plan.len - late);
    inc.audio.loop = false; // leaving standby: it is already running, just jump into place
    inc.audio.playbackRate = plan.rate * out.audio.playbackRate;
    inc.audio.currentTime = plan.inStart + late * plan.rate;
    this.mix = { out, inc, type: plan.type, len: plan.len, inStart: plan.inStart, outStart: plan.outStart, rate: plan.rate };
    this.plan = null;
    if (this.queue.peekNext() === inc.track) this.queue.next();
    else this.queue.jump(this.queue.tracks.indexOf(inc.track)); // a skip further ahead / from the list
    this.active = inc.n;
    this.#emit("mix", { len: remaining, type: plan.type, bars: plan.bars, from: out.track, to: inc.track });
    this.#announce();

    if (!this.ctx) { inc.audio.play(); out.audio.pause(); this.mix = null; return; }
    // Normally already running in standby; start it only if it wasn't (e.g. not loaded in time).
    if (inc.audio.paused) inc.audio.play().catch((e) => this.#playFailed(inc.track, e));
    const mix = this.mix;
    const gOut = out.gain.gain.value || 1;
    const gIn = gainFor(inc.info?.loudness ?? null);
    const schedule = (waited) => {
      if (this.mix !== mix) return; // finished or replaced meanwhile
      const now = this.ctx.currentTime;
      const len = Math.max(0.05, remaining - waited);
      for (const p of [out.gain.gain, inc.gain.gain]) p.cancelScheduledValues(now);
      this.#resetFx(inc);
      this.#resetFx(out);
      if (plan.type === "beatmatch") this.#scheduleBeatmatch(out, inc, gOut, gIn, now, len, plan.swapAt - late - waited);
      else if (plan.type === "blend") this.#scheduleBlend(out, inc, gOut, gIn, now, len);
      else this.#scheduleFade(out, inc, gOut, gIn, now, len);
    };
    // Safari keeps playing the old spot for a moment after a seek; fading the incoming in during
    // that moment sounds like the new song jumping back. Keep it silent until the seek lands.
    if (inc.audio.seeking) {
      this.#setGain(inc, 0);
      const t0 = performance.now();
      let done = false;
      const go = () => {
        if (done) return;
        done = true;
        inc.audio.removeEventListener("seeked", go);
        schedule((performance.now() - t0) / 1000);
      };
      inc.audio.addEventListener("seeked", go);
      setTimeout(go, 400);
    } else {
      schedule(0);
    }
  }

  /** Plain equal-power crossfade (Apple Music's "Crossfade"). */
  #scheduleFade(out, inc, gOut, gIn, now, len) {
    const { fadeOut, fadeIn } = equalPowerCurves(64);
    out.gain.gain.setValueCurveAtTime(fadeOut.map((v) => v * gOut), now, len);
    inc.gain.gain.setValueCurveAtTime(fadeIn.map((v) => v * gIn), now, len);
  }

  /**
   * AutoMix for songs whose beats can't be matched: the outgoing song is filtered away
   * (low-pass sweep) while the incoming one rises with its bass held back; the basses swap
   * after the halfway point so the two never thump together.
   */
  #scheduleBlend(out, inc, gOut, gIn, now, len) {
    this.#scheduleFade(out, inc, gOut, gIn, now, len);
    out.lp.frequency.setValueAtTime(LP_OPEN, now);
    out.lp.frequency.exponentialRampToValueAtTime(LP_CLOSED, now + len);
    inc.low.gain.setValueAtTime(BASS_KILL_DB, now);
    inc.low.gain.setValueAtTime(BASS_KILL_DB, now + len / 2);
    inc.low.gain.linearRampToValueAtTime(0, now + len * 0.75);
    out.low.gain.setValueAtTime(0, now + len / 2);
    out.low.gain.linearRampToValueAtTime(BASS_KILL_DB, now + len * 0.75);
  }

  /**
   * DJ blend: incoming rises over the first half with its bass killed, then on the halfway
   * downbeat the basses swap (incoming bass in, outgoing bass out) and the outgoing fades away.
   */
  #scheduleBeatmatch(out, inc, gOut, gIn, now, len, swapAt) {
    const swap = Math.min(Math.max(0.05, swapAt), len - 0.05);
    const beat = Math.min(0.5, (len - swap) / 4);
    const { fadeOut, fadeIn } = equalPowerCurves(64);
    inc.low.gain.setValueAtTime(BASS_KILL_DB, now);
    inc.gain.gain.setValueCurveAtTime(fadeIn.map((v) => v * gIn), now, swap);
    inc.low.gain.setValueAtTime(BASS_KILL_DB, now + swap);
    inc.low.gain.linearRampToValueAtTime(0, now + swap + beat);
    out.low.gain.setValueAtTime(0, now + swap);
    out.low.gain.linearRampToValueAtTime(BASS_KILL_DB, now + swap + beat);
    out.gain.gain.setValueAtTime(gOut, now);
    out.gain.gain.setValueCurveAtTime(fadeOut.map((v) => v * gOut), now + swap, len - swap);
    out.high.gain.setValueAtTime(0, now + swap);
    out.high.gain.linearRampToValueAtTime(-6, now + len);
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
      this.#resetFx(m.inc);
      this.#resetFx(m.out);
    }
    // The incoming deck keeps its stretched tempo; #onTime glides it back to normal.
    m.inc.audio.playbackRate = m.rate * m.out.audio.playbackRate;
    this.#prefetch(true);
    this.#emit("mixend", {});
    this.#emitState();
  }

  #announce() {
    const t = this.queue.current();
    this.#emit("track", t);
    this.#setMetadata(t);
    const d = this.activeDeck;
    if (d.dj && d.track === t) this.#emit("dj", { track: t, dj: d.dj });
  }

  /** Call when the track's lock-screen artwork became available (it's prepared asynchronously). */
  refreshMetadata(track) {
    if (track && track === this.queue.current()) this.#setMetadata(track);
  }

  #setMetadata(t) {
    if (!("mediaSession" in navigator) || !t) return;
    // A square picture gets the big artwork on the iOS lock screen; YouTube's 16:9 thumbnails
    // are shown small in a wide box. `squareArt` is a centre crop made by the page.
    const artwork = t.squareArt
      ? [{ src: t.squareArt, sizes: "512x512", type: "image/jpeg" }]
      : t.art && t.art !== t.thumbnail
        ? [{ src: t.art, sizes: "1280x720", type: "image/jpeg" }, { src: t.thumbnail, sizes: "320x180", type: "image/jpeg" }]
        : [{ src: t.thumbnail, sizes: "320x180", type: "image/jpeg" }];
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.channel, artwork });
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
