import { test } from "node:test";
import assert from "node:assert/strict";
import { gainFor, mixLength, mixStartAt, equalPowerCurves, normalizeInfo } from "../mixer.js";

const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} !≈ ${b}`);

test("gainFor: target loudness is unity", () => near(gainFor(-14), 1));
test("gainFor: louder track is turned down", () => near(gainFor(-8), 0.501));
test("gainFor: very quiet track is clamped to 2", () => assert.equal(gainFor(-40), 2));
test("gainFor: very loud track is clamped to 0.25", () => assert.equal(gainFor(10), 0.25));
test("gainFor: unknown loudness is unity", () => assert.equal(gainFor(null), 1));

test("mixLength: fade fits", () => assert.equal(mixLength(8, 200), 8));
test("mixLength: short track clamps to a third", () => assert.equal(mixLength(8, 12), 4));
test("mixLength: never negative", () => assert.equal(mixLength(-3, 100), 0));

test("mixStartAt: end minus fade", () =>
  assert.equal(mixStartAt({ start: 0.5, end: 200, duration: 203 }, 8), 192));
test("mixStartAt: short audible part uses a third of it, never before start", () => {
  const t = mixStartAt({ start: 5, end: 6, duration: 6 }, 8);
  near(t, 6 - 1 / 3);
  assert.ok(t >= 5);
});

test("normalizeInfo: unknown duration falls back to audio duration", () =>
  assert.deepEqual(normalizeInfo({ loudness: null, start: 0, end: 0, duration: 0 }, 180),
    { loudness: null, start: 0, end: 180, duration: 180 }));
test("normalizeInfo: known info passes through", () => {
  const i = { loudness: -9, start: 1, end: 99, duration: 100 };
  assert.deepEqual(normalizeInfo(i, 100.2), i);
});
test("normalizeInfo: missing info", () =>
  assert.deepEqual(normalizeInfo(null, 50), { loudness: null, start: 0, end: 50, duration: 50 }));

test("equalPowerCurves: endpoints and constant power", () => {
  const { fadeOut, fadeIn } = equalPowerCurves(64);
  assert.equal(fadeOut.length, 64);
  near(fadeOut[0], 1); near(fadeOut[63], 0);
  near(fadeIn[0], 0); near(fadeIn[63], 1);
  for (let i = 0; i < 64; i++) near(fadeOut[i] ** 2 + fadeIn[i] ** 2, 1);
});
