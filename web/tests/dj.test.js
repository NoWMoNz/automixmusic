import { test } from "node:test";
import assert from "node:assert/strict";
import { camelotCompatible, tempoRate, planTransition } from "../mixer.js";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !≈ ${b}`);

test("camelot: same, ±1 on the wheel, and relative major/minor are compatible", () => {
  assert.equal(camelotCompatible("8A", "8A"), true);
  assert.equal(camelotCompatible("8A", "9A"), true);
  assert.equal(camelotCompatible("8A", "7A"), true);
  assert.equal(camelotCompatible("12B", "1B"), true);
  assert.equal(camelotCompatible("8A", "8B"), true);
  assert.equal(camelotCompatible("8A", "10A"), false);
  assert.equal(camelotCompatible("8A", "9B"), false);
  assert.equal(camelotCompatible(null, "8A"), false);
});

test("tempoRate: stretch the incoming track up to ±8%", () => {
  near(tempoRate(128, 124), 128 / 124);
  near(tempoRate(120, 128), 120 / 128);
  assert.equal(tempoRate(128, 100), null);
  assert.equal(tempoRate(null, 120), null);
});

// a 128 BPM track: beat every 0.46875 s starting at 1.0 s, first downbeat at beat index 2
function grid(bpm, first, n, downbeat = 0) {
  const beat = 60 / bpm;
  return { bpm, beats: Array.from({ length: n }, (_, i) => +(first + i * beat).toFixed(4)), downbeat };
}
const outTrack = (camelot = "8A", bpm = 128) => ({
  info: { start: 0, end: 200, duration: 202 },
  dj: { ...grid(bpm, 1.0, Math.floor((200 - 1) / (60 / bpm))), downbeat: 2, camelot },
});
const inTrack = (camelot = "9A", bpm = 124) => ({
  info: { start: 0.5, end: 180, duration: 182 },
  dj: { ...grid(bpm, 0.6, 360), downbeat: 1, camelot },
});

test("compatible tempo and key → long beatmatched blend on a phrase boundary", () => {
  const p = planTransition(outTrack(), inTrack(), { fadeSec: 12 });
  assert.equal(p.type, "beatmatch");
  near(p.rate, 128 / 124);
  assert.equal(p.bars, 16);
  const bar = 4 * 60 / 128;
  near(p.len, 16 * bar, 1e-3);
  // outStart is a 4-bar phrase boundary counted from the first downbeat (beat index 2)
  const fromDownbeat = (p.outStart - (1.0 + 2 * 60 / 128)) / (4 * bar);
  near(fromDownbeat, Math.round(fromDownbeat), 1e-3);
  assert.ok(p.outStart + p.len <= 200, "mix ends before the outgoing track's audible end");
  assert.ok(p.outStart + p.len > 200 - 4 * bar, "starts at the latest phrase that fits");
  near(p.inStart, 0.6 + 60 / 124, 1e-3); // incoming first downbeat (beat index 1)
  near(p.swapAt, p.len / 2, 1e-6);
});

test("compatible tempo but clashing key → shorter beatmatched blend", () => {
  const p = planTransition(outTrack("8A"), inTrack("2B"), { fadeSec: 12 });
  assert.equal(p.type, "beatmatch");
  assert.equal(p.bars, 8);
});

test("mix length setting scales the blend", () => {
  const p = planTransition(outTrack(), inTrack(), { fadeSec: 4 });
  assert.equal(p.type, "beatmatch");
  assert.ok(p.bars <= 8 && p.bars >= 2, `bars ${p.bars}`);
});

test("tempos too far apart → plain crossfade", () => {
  const p = planTransition(outTrack("8A", 128), inTrack("8A", 95), { fadeSec: 8 });
  assert.equal(p.type, "fade");
  assert.equal(p.rate, 1);
  assert.ok(p.len > 0 && p.outStart + p.len <= 200);
});

test("no beat analysis → plain fade at the end (previous behaviour)", () => {
  const p = planTransition({ info: { start: 0, end: 200, duration: 202 }, dj: null },
                           { info: { start: 1, end: 100, duration: 100 }, dj: null }, { fadeSec: 8 });
  assert.equal(p.type, "fade");
  assert.equal(p.outStart, 192);
  assert.equal(p.inStart, 1);
  assert.equal(p.rate, 1);
});

test("mix length 0 → straight cut at the end", () => {
  const p = planTransition(outTrack(), inTrack(), { fadeSec: 0 });
  assert.equal(p.type, "cut");
  assert.equal(p.outStart, 200);
});

test("incoming track too short for the blend → shorter blend", () => {
  const short = inTrack();
  short.info.end = 20;
  const p = planTransition(outTrack(), short, { fadeSec: 12 });
  assert.ok(p.inStart + p.len * p.rate <= 20, "blend fits inside the incoming track");
});
