import { test } from "node:test";
import assert from "node:assert/strict";
import { Queue } from "../queue.js";

const T = (n) => Array.from({ length: n }, (_, i) => ({ id: `id${i}`, title: `t${i}` }));
const ids = (q) => q.tracks.map((t) => t.id);

test("current starts at first track", () => {
  const q = new Queue(T(3));
  assert.equal(q.index, 0);
  assert.equal(q.current().id, "id0");
});

test("empty queue has no current", () => assert.equal(new Queue([]).current(), null));

test("next advances and returns null at end", () => {
  const q = new Queue(T(2));
  assert.equal(q.next().id, "id1");
  assert.equal(q.next(), null);
  assert.equal(q.index, 1);
});

test("prev goes back and stays at 0", () => {
  const q = new Queue(T(3));
  q.jump(2);
  assert.equal(q.prev().id, "id1");
  q.prev();
  assert.equal(q.prev(), null);
  assert.equal(q.index, 0);
});

test("peekNext does not move", () => {
  const q = new Queue(T(3));
  assert.equal(q.peekNext().id, "id1");
  assert.equal(q.index, 0);
  q.jump(2);
  assert.equal(q.peekNext(), null);
});

test("jump selects index", () => {
  const q = new Queue(T(5));
  assert.equal(q.jump(3).id, "id3");
  assert.equal(q.index, 3);
});

test("jump out of range throws", () => assert.throws(() => new Queue(T(2)).jump(5), RangeError));

test("shuffle keeps current track at current index and same set", () => {
  const q = new Queue(T(20));
  q.jump(4);
  q.setShuffle(true);
  assert.equal(q.current().id, "id4");
  assert.deepEqual([...ids(q)].sort(), ids(new Queue(T(20))).sort());
  assert.notDeepEqual(ids(q), ids(new Queue(T(20))));
});

test("unshuffle restores original order at current track", () => {
  const q = new Queue(T(20));
  q.setShuffle(true);
  q.jump(7);
  const cur = q.current().id;
  q.setShuffle(false);
  assert.deepEqual(ids(q), ids(new Queue(T(20))));
  assert.equal(q.current().id, cur);
});
