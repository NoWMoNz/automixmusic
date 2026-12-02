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

test("repeat all wraps from the last track to the first", () => {
  const q = new Queue(T(3));
  q.jump(2);
  assert.equal(q.peekNext(), null);
  q.setRepeat("all");
  assert.equal(q.peekNext().id, "id0");
  assert.equal(q.next().id, "id0");
  assert.equal(q.index, 0);
});

test("repeat one does not change what's next (manual skip still moves on)", () => {
  const q = new Queue(T(3));
  q.setRepeat("one");
  assert.equal(q.peekNext().id, "id1");
});

test("peek looks further ahead, wrapping with repeat all", () => {
  const q = new Queue(T(3));
  assert.equal(q.peek(2).id, "id2");
  q.jump(1);
  assert.equal(q.peek(2), null);
  q.setRepeat("all");
  assert.equal(q.peek(2).id, "id0");
});

test("removeNext drops the upcoming track", () => {
  const q = new Queue(T(4));
  q.removeNext();
  assert.deepEqual(ids(q), ["id0", "id2", "id3"]);
  assert.equal(q.current().id, "id0");
});

test("removeNext at the end with repeat all drops the first track and keeps the current one", () => {
  const q = new Queue(T(3));
  q.setRepeat("all");
  q.jump(2);
  q.removeNext();
  assert.deepEqual(ids(q), ["id1", "id2"]);
  assert.equal(q.current().id, "id2");
});

test("after() follows play order and wraps only with repeat all", () => {
  const q = new Queue(T(3));
  assert.equal(q.after(q.tracks[0]).id, "id1");
  assert.equal(q.after(q.tracks[2]), null);
  q.setRepeat("all");
  assert.equal(q.after(q.tracks[2]).id, "id0");
});

test("remove() drops a track but never the current one", () => {
  const q = new Queue(T(4));
  q.jump(2);
  q.remove(q.tracks[0]);
  assert.deepEqual(ids(q), ["id1", "id2", "id3"]);
  assert.equal(q.current().id, "id2");
  q.remove(q.current());
  assert.equal(q.tracks.length, 3);
});
