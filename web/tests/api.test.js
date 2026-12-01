import { test } from "node:test";
import assert from "node:assert/strict";
import { parseShareHash, discoverServer, createApi, ServerOffline } from "../api.js";

test("parseShareHash reads key and gist", () =>
  assert.deepEqual(parseShareHash("#k=abc&g=123"), { key: "abc", gist: "123" }));
test("parseShareHash tolerates missing #", () =>
  assert.deepEqual(parseShareHash("k=abc&g=123"), { key: "abc", gist: "123" }));
test("parseShareHash null when key missing", () => assert.equal(parseShareHash("#g=123"), null));
test("parseShareHash null when gist missing", () => assert.equal(parseShareHash("#k=abc"), null));
test("parseShareHash null when empty", () => assert.equal(parseShareHash(""), null));

const SERVER = "https://abc-def.trycloudflare.com";

function fakeFetch({ gistOk = true, healthOk = true, gistContent } = {}) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push(url);
    if (url.startsWith("https://api.github.com/gists/")) {
      if (!gistOk) return { ok: false, status: 404, json: async () => ({}) };
      return {
        ok: true, status: 200,
        json: async () => ({ files: { "server.json": { content: gistContent ?? JSON.stringify({ url: SERVER, updated: "x" }) } } }),
      };
    }
    if (url === `${SERVER}/api/health`) {
      if (!healthOk) throw new TypeError("Failed to fetch");
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error(`unexpected ${url}`);
  };
  f.calls = calls;
  return f;
}

test("discoverServer returns url from gist when healthy", async () => {
  const f = fakeFetch();
  assert.equal(await discoverServer("123", f), SERVER);
  assert.equal(f.calls[0], "https://api.github.com/gists/123");
});

test("discoverServer throws ServerOffline when health fails", async () => {
  await assert.rejects(discoverServer("123", fakeFetch({ healthOk: false })), ServerOffline);
});

test("discoverServer throws ServerOffline when gist unreadable", async () => {
  await assert.rejects(discoverServer("123", fakeFetch({ gistOk: false })), ServerOffline);
});

test("discoverServer throws ServerOffline on bad gist content", async () => {
  await assert.rejects(discoverServer("123", fakeFetch({ gistContent: "nope" })), ServerOffline);
});

test("createApi builds track url with key", () => {
  const api = createApi(SERVER, "k y");
  assert.equal(api.trackUrl("dQw4w9WgXcQ"), `${SERVER}/api/track/dQw4w9WgXcQ?key=k%20y`);
});

test("createApi.playlist calls endpoint and returns tracks", async () => {
  const seen = [];
  const f = async (url) => { seen.push(url); return { ok: true, status: 200, json: async () => ({ tracks: [{ id: "a" }] }) }; };
  const api = createApi(SERVER, "k", f);
  assert.deepEqual(await api.playlist("https://youtu.be/x"), [{ id: "a" }]);
  assert.equal(seen[0], `${SERVER}/api/playlist?url=https%3A%2F%2Fyoutu.be%2Fx&key=k`);
});

test("createApi: Cloudflare 530 (tunnel gone) is ServerOffline", async () => {
  const f = async () => ({ ok: false, status: 530, json: async () => { throw new SyntaxError("html"); } });
  await assert.rejects(createApi(SERVER, "k", f).playlist("x"), ServerOffline);
});

test("createApi: our own 502 with JSON error is not offline", async () => {
  const f = async () => ({ ok: false, status: 502, json: async () => ({ error: "youtube_failed" }) });
  await assert.rejects(createApi(SERVER, "k", f).playlist("x"), (e) => !(e instanceof ServerOffline) && e.message === "youtube_failed");
});

test("createApi: wrong key surfaces 'unauthorized'", async () => {
  const f = async () => ({ ok: false, status: 401, json: async () => ({ error: "unauthorized" }) });
  await assert.rejects(createApi(SERVER, "k", f).playlist("x"), /unauthorized/);
});

test("createApi.health resolves when healthy and throws ServerOffline when not", async () => {
  const ok = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
  await createApi(SERVER, "k", ok).health();
  const bad = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(createApi(SERVER, "k", bad).health(), ServerOffline);
});

test("createApi.info asks the server once per track", async () => {
  let calls = 0;
  const f = async () => { calls++; return { ok: true, status: 200, json: async () => ({ loudness: -9, start: 0, end: 100, duration: 100 }) }; };
  const api = createApi(SERVER, "k", f);
  const [a, b] = await Promise.all([api.info("x"), api.info("x")]);
  await api.info("x");
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
});

test("createApi.info retries after a failure", async () => {
  let calls = 0;
  const f = async () => { calls++; if (calls === 1) throw new TypeError("net"); return { ok: true, status: 200, json: async () => ({ duration: 1 }) }; };
  const api = createApi(SERVER, "k", f);
  await assert.rejects(api.info("x"));
  assert.deepEqual(await api.info("x"), { duration: 1 });
  assert.equal(calls, 2);
});

// Seeking a streamed track re-fetches through the tunnel (0.25–1.3 s measured), so the
// player plays whole tracks held in memory (blob URLs): seeks/prev/mix starts are instant.
function blobFetch(counter, { fail = false } = {}) {
  return async (url) => {
    counter.n++;
    if (fail) throw new TypeError("net");
    return { ok: true, status: 200, blob: async () => new Blob(["audio-bytes"], { type: "audio/mp4" }) };
  };
}

test("createApi.audioUrl downloads the whole track once and returns a local blob URL", async () => {
  const c = { n: 0 };
  const api = createApi(SERVER, "k", blobFetch(c));
  const [a, b] = await Promise.all([api.audioUrl("x"), api.audioUrl("x")]);
  assert.match(a, /^blob:/);
  assert.equal(a, b);
  assert.equal(c.n, 1);
});

test("createApi.audioUrl falls back to streaming when the download fails", async () => {
  const api = createApi(SERVER, "k", blobFetch({ n: 0 }, { fail: true }));
  assert.equal(await api.audioUrl("x"), `${SERVER}/api/track/x?key=k`);
});

test("createApi.release keeps only the listed tracks in memory", async () => {
  const c = { n: 0 };
  const api = createApi(SERVER, "k", blobFetch(c));
  await api.audioUrl("a");
  await api.audioUrl("b");
  api.release(["b"]);      // a is freed, b kept
  await api.audioUrl("b"); // still cached
  assert.equal(c.n, 2);
  await api.audioUrl("a"); // downloaded again
  assert.equal(c.n, 3);
});

test("createApi.dj fetches beat analysis once, and resolves null on failure without caching it", async () => {
  let calls = 0;
  let fail = true;
  const f = async (url) => {
    calls++;
    assert.match(url, /\/api\/track\/x\/dj\?key=k$/);
    if (fail) return { ok: false, status: 502, json: async () => ({ error: "download_failed" }) };
    return { ok: true, status: 200, json: async () => ({ bpm: 124 }) };
  };
  const api = createApi(SERVER, "k", f);
  assert.equal(await api.dj("x"), null);
  fail = false;
  const [a, b] = await Promise.all([api.dj("x"), api.dj("x")]);
  assert.deepEqual(a, { bpm: 124 });
  assert.equal(a, b);
  assert.equal(calls, 2);
});

test("createApi.playlist throws with server error code", async () => {
  const f = async () => ({ ok: false, status: 400, json: async () => ({ error: "bad_url" }) });
  await assert.rejects(createApi(SERVER, "k", f).playlist("x"), /bad_url/);
});
