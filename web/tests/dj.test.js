import { test } from "node:test";
import assert from "node:assert/strict";
import { camelotCompatible, tempoRate, planTransition, planSkip } from "../mixer.js";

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
  const p = planTransition(outTrack(), inTrack(), {});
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
  const p = planTransition(outTrack("8A"), inTrack("2B"), {});
  assert.equal(p.type, "beatmatch");
  assert.equal(p.bars, 8);
});

test("AutoMix ignores the crossfade length setting", () => {
  const p = planTransition(outTrack(), inTrack(), { mode: "automix", fadeSec: 1 });
  assert.equal(p.type, "beatmatch");
  assert.equal(p.bars, 16);
});

test("AutoMix, tempos too far apart → filter blend on the outgoing bar grid", () => {
  const p = planTransition(outTrack("8A", 128), inTrack("8A", 95), {});
  assert.equal(p.type, "blend");
  assert.equal(p.rate, 1);
  assert.ok(p.len > 0 && p.outStart + p.len <= 200);
  const bar = 240 / 128;
  const fromDownbeat = (p.outStart - (1.0 + 2 * 60 / 128)) / bar;
  near(fromDownbeat, Math.round(fromDownbeat), 1e-3);
});

test("AutoMix, no beat analysis → 8 s blend at the end", () => {
  const p = planTransition({ info: { start: 0, end: 200, duration: 202 }, dj: null },
                           { info: { start: 1, end: 100, duration: 100 }, dj: null }, {});
  assert.equal(p.type, "blend");
  assert.equal(p.outStart, 192);
  assert.equal(p.inStart, 1);
  assert.equal(p.rate, 1);
});

test("AutoMix skips a talky intro and leaves before the fade-out", () => {
  const out = outTrack();
  out.dj.outro = 180;
  const inc = inTrack();
  inc.dj.intro = 12;
  const p = planTransition(out, inc, {});
  assert.equal(p.type, "beatmatch");
  assert.ok(p.outStart + p.len <= 180, `ends ${p.outStart + p.len}`);
  assert.ok(p.inStart >= 12 - 0.05 && p.inStart < 12 + 2, `in at ${p.inStart}`);
});

test("AutoMix ignores implausible intro/outro marks", () => {
  const out = outTrack();
  out.dj.outro = 60; // a quiet song that gets loud once — not a fade-out
  const inc = inTrack();
  inc.dj.intro = 100; // over 30% of the song
  const p = planTransition(out, inc, {});
  assert.ok(p.outStart + p.len > 190);
  assert.ok(p.inStart < 2);
});

test("crossfade mode → plain fade of the chosen length, from the very start of the next song", () => {
  const inc = inTrack();
  inc.dj.intro = 12;
  const p = planTransition(outTrack(), inc, { mode: "crossfade", fadeSec: 6 });
  assert.equal(p.type, "fade");
  assert.equal(p.len, 6);
  assert.equal(p.outStart, 194);
  assert.equal(p.inStart, 0.5);
});

test("off → gapless cut at the end", () => {
  const p = planTransition(outTrack(), inTrack(), { mode: "off" });
  assert.equal(p.type, "cut");
  assert.equal(p.outStart, 200);
  assert.equal(p.inStart, 0.5);
});

test("incoming track too short for the blend → shorter blend", () => {
  const short = inTrack();
  short.info.end = 20;
  const p = planTransition(outTrack(), short, {});
  assert.ok(p.inStart + p.len * p.rate <= 20, "blend fits inside the incoming track");
});

// ---------- skip button ----------
test("skip in AutoMix: incoming downbeat lands on the next outgoing beat, 2 beatmatched bars", () => {
  const out = outTrack();
  const now = 50.1;
  const p = planSkip(out, inTrack(), { mode: "automix", now });
  assert.equal(p.type, "beatmatch");
  assert.equal(p.bars, 2);
  assert.ok(p.outStart > now && p.outStart - now <= 60 / 128 + 0.08 + 1e-9, `outStart ${p.outStart}`);
  assert.ok(out.dj.beats.includes(p.outStart), "on an outgoing beat");
  const pre = (p.outStart - now) * p.rate;
  assert.ok(p.inStart - pre >= 0, "pre-roll fits before the incoming downbeat");
  near(p.len, 2 * 240 / 128, 1e-9);
});

test("skip in AutoMix with far-apart tempos → quick filter blend from the song body", () => {
  const inc = inTrack("8A", 95);
  inc.dj.intro = 10;
  const p = planSkip(outTrack(), inc, { mode: "automix", now: 50 });
  assert.equal(p.type, "blend");
  assert.equal(p.outStart, 50);
  assert.equal(p.len, 3);
  assert.ok(p.inStart >= 10 - 0.05);
});

test("skip in crossfade mode → short fade; off → cut", () => {
  assert.equal(planSkip(outTrack(), inTrack(), { mode: "crossfade", fadeSec: 8, now: 50 }).type, "fade");
  assert.equal(planSkip(outTrack(), inTrack(), { mode: "crossfade", fadeSec: 2, now: 50 }).len, 2);
  assert.equal(planSkip(outTrack(), inTrack(), { mode: "off", now: 50 }).type, "cut");
});

test("skip right at the end of the outgoing track → never longer than what is left", () => {
  const p = planSkip(outTrack("8A", 128), inTrack("8A", 95), { mode: "automix", now: 199 });
  assert.ok(p.outStart + p.len <= 200 + 1e-9);
});

test("skip never throws away a long beatless intro: blend from the song's start instead", () => {
  const inc = inTrack();
  inc.dj = { ...grid(124, 13.8, 300), downbeat: 3, camelot: "9A" }; // beats only start at 13.8 s
  const p = planSkip(outTrack(), inc, { mode: "automix", now: 50 });
  assert.equal(p.type, "blend");
  assert.equal(p.inStart, 0.5);
});
