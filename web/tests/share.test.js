import { test } from "node:test";
import assert from "node:assert/strict";
import { artistName, fitText } from "../share.js";

test("artistName drops YouTube's channel suffixes", () => {
  assert.equal(artistName("Tate McRae - Topic"), "Tate McRae");
  assert.equal(artistName("TaylorSwiftVEVO"), "TaylorSwift");
  assert.equal(artistName("DIAMOND MQT"), "DIAMOND MQT");
  assert.equal(artistName(""), "");
});

const width = (s) => [...s].length * 10; // every character 10px wide

test("fitText keeps text that fits", () => {
  assert.equal(fitText("Housewife", 200, width), "Housewife");
});

test("fitText cuts long text and adds an ellipsis that still fits", () => {
  const out = fitText("W.R.U (feat. Saran, SPRITE)", 100, width);
  assert.ok(out.endsWith("…"));
  assert.ok(width(out) <= 100);
  assert.equal(out, "W.R.U (fe…"); // 10 characters = exactly 100px
});

test("fitText never splits a Thai character cluster into broken code units", () => {
  const out = fitText("เพลงที่ยาวมากจนล้น", 60, width);
  assert.ok(width(out) <= 60);
  assert.ok(!out.includes("�"));
});
