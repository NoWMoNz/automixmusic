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

/** Latest beat on the given grid (every `step` beats from the first downbeat) at or before `limit`. */
function latestOnGrid(dj, step, limit) {
  let best = null;
  for (let i = dj.downbeat ?? 0; i < dj.beats.length && dj.beats[i] <= limit; i += step) best = dj.beats[i];
  return best;
}

export const AUTOMIX_MAX_LEN = 32; // longest AutoMix blend (s): 16 bars at 120+ BPM
export const AUTOMIX_BLEND = 8; // AutoMix blend (s) when the beats can't be matched

/** Where the song body really runs, from the DJ analysis: skip a talky intro, end before a fade-out. */
function musicalSpan({ info, dj }) {
  const span = info.end - info.start;
  let start = info.start;
  let end = info.end;
  const intro = dj?.intro;
  if (intro > start && intro - info.start <= Math.min(45, span * 0.3)) start = intro;
  const outro = dj?.outro;
  if (outro > 0 && outro < end && outro >= info.start + span * 0.6) end = outro;
  return { start, end };
}

/** First downbeat at or after `t`, or null. */
function downbeatFrom(dj, t) {
  if (!hasGrid(dj)) return null;
  for (let i = dj.downbeat ?? 0; i < dj.beats.length; i += 4) {
    if (dj.beats[i] >= t - 0.05) return dj.beats[i];
  }
  return null;
}

/**
 * Choose how to get from the outgoing track to the incoming one. Modes mirror Apple Music's
 * song transitions:
 *   automix   — like a DJ. Skips a talky intro on the incoming track and leaves the outgoing one
 *               before its fade-out. Tempos within ±8%: "beatmatch" — incoming time-stretched to the
 *               outgoing tempo, started on a downbeat exactly on a phrase boundary, basses swapped
 *               halfway (16 bars when keys are compatible, at most 8 when they clash).
 *               Otherwise "blend": an 8 s filter-swept blend placed on the beat grids when known.
 *   crossfade — plain equal-power crossfade of `fadeSec` seconds before the end ("fade").
 *   off       — gapless: straight on to the next track, silence trimmed ("cut").
 * Times are in each track's own media time; `len` is real seconds.
 */
export function planTransition(out, inc, { mode = "automix", fadeSec = 6 } = {}) {
  const outInfo = out.info;
  const inInfo = inc.info;
  const inStart0 = inInfo.start ?? 0;
  if (mode === "off" || (mode === "crossfade" && !(fadeSec > 0))) {
    return { type: "cut", outStart: outInfo.end, inStart: inStart0, len: 0.05, rate: 1, bars: 0 };
  }
  if (mode === "crossfade") {
    const inRoom = inInfo.end > 0 ? mixLength(fadeSec, inInfo.end - inStart0) : Infinity;
    const len = Math.min(mixLength(fadeSec, outInfo.end - outInfo.start), inRoom);
    return { type: "fade", outStart: Math.max(outInfo.start, outInfo.end - len), inStart: inStart0, len, rate: 1, bars: 0 };
  }

  const outSpan = musicalSpan(out);
  const inSpan = musicalSpan(inc);
  const inDown = downbeatFrom(inc.dj, inSpan.start);
  const rate = tempoRate(out.dj?.bpm, inc.dj?.bpm);
  if (rate && hasGrid(out.dj) && inDown != null) {
    const bar = 240 / out.dj.bpm;
    const keyOk = camelotCompatible(out.dj.camelot, inc.dj.camelot);
    const inRoom = (inInfo.end - inDown) / rate; // real seconds of incoming audio available
    for (const bars of [16, 8, 4, 2]) {
      if (!keyOk && bars > 8) continue;
      const len = bars * bar;
      if (len > AUTOMIX_MAX_LEN || len > inRoom) continue;
      const outStart = latestOnGrid(out.dj, PHRASE_BEATS, outSpan.end - len);
      if (outStart == null || outStart < outInfo.start) continue;
      return { type: "beatmatch", outStart, inStart: inDown, len, rate, bars, swapAt: len / 2 };
    }
  }

  const inStart = inDown ?? inSpan.start;
  const inRoom = inInfo.end > 0 ? mixLength(AUTOMIX_BLEND, inInfo.end - inStart) : Infinity;
  const len = Math.min(mixLength(AUTOMIX_BLEND, outSpan.end - outInfo.start), inRoom);
  let outStart = Math.max(outInfo.start, outSpan.end - len);
  if (hasGrid(out.dj)) outStart = latestOnGrid(out.dj, 4, outStart) ?? outStart; // start on a bar
  return { type: "blend", outStart: Math.max(outInfo.start, outStart), inStart, len, rate: 1, bars: 0 };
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
