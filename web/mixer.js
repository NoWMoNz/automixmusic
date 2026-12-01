// Pure mixing math shared by the player. No DOM / Web Audio here.

export const TARGET_LUFS = -14;
const MIN_GAIN = 0.25;
const MAX_GAIN = 2;

/** Linear gain that brings a track's integrated loudness to the target. */
export function gainFor(loudness, target = TARGET_LUFS) {
  if (loudness == null || !Number.isFinite(loudness)) return 1;
  const g = 10 ** ((target - loudness) / 20);
  return Math.min(MAX_GAIN, Math.max(MIN_GAIN, g));
}

/** Mix length actually used for an outgoing track of the given duration. */
export function mixLength(fadeSec, outDuration) {
  return Math.max(0, Math.min(fadeSec, outDuration / 3));
}

/** Time (s) in the outgoing track at which the mix should begin. */
export function mixStartAt(info, fadeSec) {
  const len = mixLength(fadeSec, info.end - info.start);
  return Math.max(info.start, info.end - len);
}

/** Fill in server info that is missing/unknown using the media element's duration. */
export function normalizeInfo(info, audioDuration) {
  if (!info || !(info.duration > 0)) {
    return { loudness: info?.loudness ?? null, start: 0, end: audioDuration, duration: audioDuration };
  }
  return info;
}

// ---------- DJ transitions ----------

const MAX_STRETCH = 0.08; // how far the incoming track may be sped up/slowed down
const PHRASE_BEATS = 16; // 4 bars of 4/4

/** Camelot wheel: same code, ±1 number (same letter), or relative major/minor. */
export function camelotCompatible(a, b) {
  const pa = /^(\d{1,2})([AB])$/.exec(a ?? "");
  const pb = /^(\d{1,2})([AB])$/.exec(b ?? "");
  if (!pa || !pb) return false;
  const [na, la, nb, lb] = [+pa[1], pa[2], +pb[1], pb[2]];
  if (na === nb) return true;
  const d = Math.abs(na - nb);
  return la === lb && (d === 1 || d === 11);
}

/** Playback rate that brings the incoming tempo to the outgoing one, or null if too far. */
export function tempoRate(outBpm, inBpm) {
  if (!(outBpm > 0) || !(inBpm > 0)) return null;
  const r = outBpm / inBpm;
  return Math.abs(r - 1) <= MAX_STRETCH ? r : null;
}

const hasGrid = (dj) => !!(dj && dj.bpm > 0 && Array.isArray(dj.beats) && dj.beats.length > PHRASE_BEATS);

/** Time of the first downbeat at or after the track's audible start. */
function firstDownbeat({ info, dj }) {
  if (!hasGrid(dj)) return null;
  for (let i = dj.downbeat ?? 0; i < dj.beats.length; i += 4) {
    if (dj.beats[i] >= (info.start ?? 0) - 0.05) return dj.beats[i];
  }
  return null;
}

/** Latest beat on the given grid (every `step` beats from the first downbeat) at or before `limit`. */
function latestOnGrid(dj, step, limit) {
  let best = null;
  for (let i = dj.downbeat ?? 0; i < dj.beats.length && dj.beats[i] <= limit; i += step) best = dj.beats[i];
  return best;
}

/**
 * Choose how to get from the outgoing track to the incoming one.
 *   beatmatch — tempos within ±8%: incoming is time-stretched to the outgoing tempo, starts on its
 *               first downbeat exactly on an outgoing phrase boundary, bass swaps halfway.
 *               16 bars when keys are compatible, at most 8 when they clash.
 *   echo      — tempos too far apart: outgoing echoes out on its last downbeat, incoming fades in.
 *   fade      — no beat analysis yet: equal-power fade before the end (the original behaviour).
 *   cut       — mix length 0.
 * Times are in each track's own media time; `len` is real seconds.
 */
export function planTransition(out, inc, { fadeSec }) {
  const outInfo = out.info;
  const inInfo = inc.info;
  const inDown = firstDownbeat(inc);
  if (!(fadeSec > 0)) {
    return { type: "cut", outStart: outInfo.end, inStart: inDown ?? inInfo.start, len: 0.05, rate: 1, bars: 0 };
  }

  const rate = tempoRate(out.dj?.bpm, inc.dj?.bpm);
  if (rate && hasGrid(out.dj) && inDown != null) {
    const bar = 240 / out.dj.bpm;
    const keyOk = camelotCompatible(out.dj.camelot, inc.dj.camelot);
    const maxLen = Math.max(fadeSec * 3, 2 * bar);
    const inRoom = (inInfo.end - inDown) / rate; // real seconds of incoming audio available
    for (const bars of [16, 8, 4, 2]) {
      if (!keyOk && bars > 8) continue;
      const len = bars * bar;
      if (len > maxLen || len > inRoom) continue;
      const outStart = latestOnGrid(out.dj, PHRASE_BEATS, outInfo.end - len);
      if (outStart == null) continue;
      return { type: "beatmatch", outStart, inStart: inDown, len, rate, bars, swapAt: len / 2 };
    }
  }

  if (hasGrid(out.dj)) {
    const beat = 60 / out.dj.bpm;
    const len = Math.min(Math.max(fadeSec, 2), 8);
    const outStart = latestOnGrid(out.dj, 4, outInfo.end - len);
    if (outStart != null) {
      return { type: "echo", outStart, inStart: inDown ?? inInfo.start, len, rate: 1, bars: 0, echoDelay: 0.75 * beat };
    }
  }

  const inStart = inInfo.start ?? 0;
  const inRoom = inInfo.end > 0 ? mixLength(fadeSec, inInfo.end - inStart) : Infinity;
  const len = Math.min(mixLength(fadeSec, outInfo.end - outInfo.start), inRoom);
  return { type: "fade", outStart: Math.max(outInfo.start, outInfo.end - len), inStart, len, rate: 1, bars: 0 };
}

/** Equal-power crossfade curves (cos/sin quarter wave). */
export function equalPowerCurves(steps = 64) {
  const fadeOut = new Float32Array(steps);
  const fadeIn = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const x = (i / (steps - 1)) * (Math.PI / 2);
    fadeOut[i] = Math.cos(x);
    fadeIn[i] = Math.sin(x);
  }
  return { fadeOut, fadeIn };
}
