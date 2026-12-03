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

import { songTitle, pickMatch } from "../share.js";

test("songTitle pulls the song out of YouTube video titles", () => {
  assert.equal(songTitle("Baller", "S3XSK1"), "Baller");
  assert.equal(songTitle("DIAMOND MQT - W.R.U (feat. Saran, SPRITE) [Official MV]", "DIAMOND MQT"), "W.R.U (feat. Saran, SPRITE)");
  assert.equal(songTitle("Housewife - Tate McRae (Official Video)", "Tate McRae"), "Housewife");
  assert.equal(songTitle("Pretty girls 【Official Lyric Video】", "Rachel Chinouriri"), "Pretty girls");
  assert.equal(songTitle("Song Name | Official MV", "Someone"), "Song Name");
  assert.equal(songTitle("Love Song (Acoustic)", "X"), "Love Song (Acoustic)"); // a version stays
});

const R = (trackName, artistName) => ({ kind: "song", trackName, artistName });

test("pickMatch takes the result whose title is the song", () => {
  const hits = [R("Ballerina", "Other"), R("Baller", "Sexski")];
  assert.equal(pickMatch(hits, "Baller", "S3XSK1")?.artistName, "Sexski");
  assert.equal(pickMatch([R("W.R.U (feat. Saran & SPRITE)", "DIAMOND MQT")], "W.R.U (feat. Saran, SPRITE)", "DIAMOND MQT")?.artistName, "DIAMOND MQT");
});

test("pickMatch refuses a different song or, when asked, a different artist", () => {
  assert.equal(pickMatch([R("Cold Fire", "YOUNGOHM")], "W.R.U", "DIAMOND MQT"), null);
  assert.equal(pickMatch([R("W.R.U (KYU REMIX)", "K-Yu")], "W.R.U", "DIAMOND MQT", true), null);
  assert.equal(pickMatch([R("Baller", "Someone Else")], "Baller", "S3XSK1", true), null);
});
