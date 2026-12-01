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
