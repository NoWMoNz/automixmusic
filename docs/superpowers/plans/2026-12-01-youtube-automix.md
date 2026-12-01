# YouTube Auto Mix Player Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A GitHub Pages web player that plays YouTube playlists ad-free with auto mix, using an audio server on the user's Windows PC exposed via Cloudflare quick tunnel.

**Architecture:** `server/` is a Starlette app (Python) that lists playlists and serves cached m4a audio fetched with yt-dlp, plus ffmpeg loudness/silence analysis. `web/` is static HTML/JS that discovers the server URL from a GitHub Gist, plays two `<audio>` decks through Web Audio, and crossfades with AudioParam automation. `start.ps1` runs server + tunnel and publishes the tunnel URL to the gist.

**Tech Stack:** Python 3.15, Starlette, uvicorn, yt-dlp, ffmpeg, pytest + httpx (TestClient); vanilla ES modules, Web Audio, Media Session; `node --test` for JS unit tests (Node 24); cloudflared; GitHub Actions Pages deploy.

**Spec:** `docs/superpowers/specs/2026-12-01-youtube-automix-design.md`

## Global Constraints

- No pydantic/FastAPI (Python 3.15 wheel risk) — Starlette + uvicorn only.
- Every `/api/*` request requires `?key=<shared key>`; wrong/missing → 401. Except `GET /api/health` without key → `{"ok": true}` only.
- CORS allow-origins from config: `https://<user>.github.io` + `http://localhost:*`.
- Video id must match `^[A-Za-z0-9_-]{11}$` else 400.
- Audio format: `bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio` (iOS must play it).
- Cache limit default 2 GB (`cache_max_bytes = 2147483648`), evict oldest-accessed first.
- Mix length setting 0–12 s, default 8; "next" button mix = 3 s. Loudness target −14 LUFS, gain clamped to [0.25, 2.0].
- Frontend: no build step, ES modules, works from `https://<user>.github.io/<repo>/`.
- Share link format: `https://<user>.github.io/<repo>/#k=<key>&g=<gistId>`.
- Gist holds file `server.json` = `{"url": "https://xxx.trycloudflare.com", "updated": "<ISO time>"}`.
- All UI copy in Thai.

## Review Focus

1. Playlist containing private/deleted videos → those entries are dropped, rest plays (Task 2 test).
2. Two friends request the same uncached track at once → one download, both get the file (Task 3 test).
3. Track shorter than 2× mix length → mix length clamped to a third of the track (Task 5 test).
4. Server off or gist URL stale → UI shows "เซิร์ฟเวอร์ยังไม่เปิด" instead of hanging (Task 7 step).
5. ffmpeg missing or analysis fails → track still plays with neutral info (gain 1, start 0, end = duration) (Task 4 test).

---

### Task 1: Project scaffold, config, auth + CORS

**Files:**
- Create: `.gitignore` (`server/.venv/`, `server/cache/`, `server/config.json`, `__pycache__/`, `*.log`)
- Create: `server/requirements.txt` (`starlette`, `uvicorn`, `yt-dlp`), `server/requirements-dev.txt` (`pytest`, `httpx`)
- Create: `server/app/config.py`, `server/app/main.py`, `server/config.example.json`
- Test: `server/tests/test_auth.py`

**Interfaces:**
- Produces: `Config` dataclass `{key: str, allowed_origins: list[str], cache_dir: Path, cache_max_bytes: int, port: int, github_token: str, gist_id: str}`; `load_config(path: Path) -> Config`.
- Produces: `create_app(config: Config, *, extractor=None, downloader=None, analyzer=None) -> Starlette` — DI hooks used by Tasks 2–4 tests.

- [ ] **Step 1:** `git init`; create venv `py -m venv server/.venv`; install both requirement files. Verify `server/.venv/Scripts/python -c "import starlette, yt_dlp"` exits 0.
- [ ] **Step 2: Write failing tests** in `test_auth.py`: `GET /api/health` → 200 `{"ok": true}`; `GET /api/ping` without key → 401; with `?key=secret` → 200; CORS preflight from `https://friend.github.io` (configured) gets `access-control-allow-origin` echoing it; from `https://evil.com` gets none.
- [ ] **Step 3:** Run `server/.venv/Scripts/python -m pytest server/tests -q` → FAIL (import error).
- [ ] **Step 4:** Implement `load_config`, `create_app` with a key-check middleware (skips `/api/health` and OPTIONS) and Starlette `CORSMiddleware` (`allow_origin_regex` built from `allowed_origins`, `http://localhost(:\d+)?` always allowed). Add `/api/ping`.
- [ ] **Step 5:** Run tests → PASS. Commit `feat(server): scaffold app with key auth and CORS`.

### Task 2: Playlist endpoint

**Files:**
- Create: `server/app/youtube.py`
- Modify: `server/app/main.py`
- Test: `server/tests/test_playlist.py`

**Interfaces:**
- Produces: `parse_youtube_url(url: str) -> tuple[str | None, str | None]` (list_id, video_id); accepts `youtube.com/watch?v=..&list=..`, `youtube.com/playlist?list=..`, `youtu.be/<id>`, `music.youtube.com/...`, `youtube.com/shorts/<id>`; raises `ValueError` otherwise.
- Produces: `fetch_playlist(url: str, extractor) -> list[dict]` each `{"id", "title", "channel", "duration": float|None, "thumbnail"}`; `extractor(url) -> dict` defaults to `yt_dlp.YoutubeDL({"extract_flat": "in_playlist", "quiet": True}).extract_info(url, download=False)`.
- Produces: `GET /api/playlist?url=&key=` → `{"tracks": [...]}`; 400 `{"error": "bad_url"}`; 502 `{"error": "youtube_failed"}` if extractor raises.

- [ ] **Step 1: Failing tests:** `parse_youtube_url` table test for each accepted form + `https://example.com` raises; `fetch_playlist` with fake extractor returning 3 entries where one has title `"[Private video]"` and one `"[Deleted video]"` → returns 1 track; single-video result (no `entries`) → list of 1; endpoint 400 on bad url, 502 when fake extractor raises. When URL has both `v` and `list`, the playlist is fetched (pass `https://www.youtube.com/playlist?list=<id>` to extractor).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Thumbnail: `https://i.ytimg.com/vi/<id>/mqdefault.jpg`. Run the extractor in `run_in_threadpool`.
- [ ] **Step 4:** Run → PASS. Commit `feat(server): playlist listing`.

### Task 3: Track cache + audio serving

**Files:**
- Create: `server/app/cache.py`
- Modify: `server/app/main.py`, `server/app/youtube.py`
- Test: `server/tests/test_track.py`

**Interfaces:**
- Produces: `TrackCache(dir: Path, max_bytes: int, downloader)`; `async ensure(video_id: str) -> Path` (returns `<dir>/<id>.m4a`, downloads if missing, one download per id at a time via per-id `asyncio.Lock`, touches mtime on hit, then evicts oldest-mtime files until total ≤ max_bytes, never evicting the file just ensured); `downloader(video_id, dest: Path) -> None` default = `download_audio` in `youtube.py` (yt-dlp with format from Global Constraints, `outtmpl` to a temp name then rename).
- Produces: `GET /api/track/{id}?key=` → audio file (`audio/mp4`), Range-capable (206 + `Content-Range`); 400 on bad id; 502 on download failure.

- [ ] **Step 1: Failing tests:** fake downloader writes 1000 bytes and counts calls; two concurrent `ensure("aaaaaaaaaaa")` → downloader called once; with `max_bytes=2500` ensuring 3 ids evicts the oldest only; endpoint with `Range: bytes=0-99` → 206 and 100 bytes; `/api/track/bad!` → 400.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; serve with Starlette `FileResponse` (verify the installed Starlette version honours Range; if not, implement a small range responder in `cache.py`).
- [ ] **Step 4:** Run → PASS. Manual smoke: run `uvicorn` locally, `curl -o t.m4a "http://localhost:8787/api/track/dQw4w9WgXcQ?key=..."` produces a playable file. Commit `feat(server): cached audio serving`.

### Task 4: Loudness + silence analysis

**Files:**
- Create: `server/app/analyze.py`
- Modify: `server/app/main.py`
- Test: `server/tests/test_analyze.py`

**Interfaces:**
- Produces: `parse_ebur128(stderr: str) -> float | None` (integrated loudness `I:` from the Summary block); `parse_silence(stderr: str, duration: float) -> tuple[float, float]` (start = end of a leading silence that begins at ≤0.05 s, else 0; end = start of a trailing silence that runs to the end, else duration); `analyze(path: Path) -> dict` `{"loudness": float|None, "start": float, "end": float, "duration": float}`, cached as `<id>.json` next to the audio. ffmpeg cmd: `ffmpeg -nostats -i <file> -af ebur128,silencedetect=n=-45dB:d=0.4 -f null -`; duration from `ffprobe`.
- Produces: `GET /api/track/{id}/info?key=` → that dict (ensures the track first).

- [ ] **Step 1:** Install ffmpeg: `winget install -e --id Gyan.FFmpeg`; verify `ffmpeg -version` in a new shell.
- [ ] **Step 2: Failing tests:** parse functions against captured stderr fixtures in `server/tests/fixtures/` (capture once from a real ffmpeg run on a generated file: 1 s silence + 5 s tone + 2 s silence via `ffmpeg -f lavfi`); expect start≈1.0, end≈6.0 (±0.1). Test that `analyze` with ffmpeg missing (monkeypatch `shutil.which` → None) returns `{"loudness": None, "start": 0, "end": duration_or_0, ...}` without raising.
- [ ] **Step 3:** Run → FAIL. **Step 4:** Implement. **Step 5:** Run → PASS. Commit `feat(server): loudness and silence analysis`.

### Task 5: iOS spike + mixer math (GATE)

**Files:**
- Create: `web/mixer.js`, `web/tests/mixer.test.js`, `web/spike.html` (throwaway, deleted in Task 7)

**Interfaces:**
- Produces (`web/mixer.js`): `gainFor(loudness: number|null, target = -14): number` (dB diff → linear, clamp [0.25, 2], null → 1); `mixLength(fadeSec: number, outDuration: number): number` (min(fadeSec, outDuration/3), ≥0); `mixStartAt(info: {start,end,duration}, fadeSec: number): number` (= `info.end - mixLength(...)`, ≥ info.start); `equalPowerCurves(steps = 64): {fadeOut: Float32Array, fadeIn: Float32Array}` (cos/sin quarter wave).

- [ ] **Step 1: Failing tests** (`node --test web/tests`): `gainFor(-14)=1`, `gainFor(-8)≈0.501`, `gainFor(-40)=2`, `gainFor(null)=1`; `mixLength(8, 12)=4`; `mixStartAt({start:0.5,end:200,duration:203}, 8)=192`; curves: first/last values (1,0)/(0,1) and `fadeOut[i]²+fadeIn[i]²≈1`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. Commit.
- [ ] **Step 5: Spike.** `spike.html`: button "เริ่ม" → creates AudioContext, sets `navigator.audioSession.type = "playback"` if present, two `<audio crossorigin="anonymous">` → MediaElementSource → GainNode → destination, loads two real tracks from the server, crossfades every 30 s with `setValueCurveAtTime`, logs events on screen. Run server + `cloudflared tunnel --url http://localhost:8787` and serve `web/` via the server's static mount at `/spike` (temporary).
- [ ] **Step 6: USER TEST on iPhone:** open spike URL, start, lock screen 2 minutes. Pass = audio keeps playing AND at least 2 audible crossfades while locked. Record result in the plan. If FAIL: switch Task 6 to the fallback in the spec (while `document.hidden`, play the incoming deck directly with no Web Audio routing and do a hard cut at `info.end`).

### Task 6: Player engine + queue

**Files:**
- Create: `web/queue.js`, `web/tests/queue.test.js`, `web/player.js`

**Interfaces:**
- Produces: `class Queue(tracks: Track[])` with `current(): Track|null`, `index: number`, `next(): Track|null` (null at end), `prev(): Track|null`, `jump(i: number): Track`, `setShuffle(on: boolean)` (keeps current track first, shuffles the rest, off restores original order at the current track), `peekNext(): Track|null`.
- Produces: `class Player extends EventTarget` — `constructor({api, queue, fadeSec})`, `async play()`, `pause()`, `async next(fadeSec = 3)`, `async prev()`, `async jump(i)`, `seek(sec)`, `setFade(sec)`, events `"track"` (detail: Track), `"time"` (detail: {pos, dur}), `"error"` (detail: {track, message}), `"state"` (detail: "playing"|"paused"|"loading").
- Consumes: `mixer.js` (Task 5), `api.trackUrl(id)`, `api.info(id)` (Task 7 `api.js` — define the two methods' signatures there: `trackUrl(id: string): string`, `info(id: string): Promise<{loudness,start,end,duration}>`).

- [ ] **Step 1: Failing tests** for `Queue`: next/prev bounds, jump, shuffle keeps current at index and contains same ids, unshuffle restores order.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement Queue. **Step 4:** Run → PASS. Commit.
- [ ] **Step 5:** Implement `Player`: two decks `{audio, source, gain, shelf: BiquadFilter lowshelf 200 Hz}`; on `"track"` prefetch next (`audio.preload="auto"` on idle deck + `api.info`); on `timeupdate` when `currentTime >= mixStartAt(...)` start incoming at `info.start`, schedule `gain` curves × `gainFor` and outgoing `shelf.gain` 0 → −12 dB over the mix, then swap decks; audio `error` → emit `"error"` and `next(0)`; Media Session metadata + handlers (play, pause, nexttrack, previoustrack, seekto) and `setPositionState`. Respect the Task 5 result.
- [ ] **Step 6:** `Player` gets `api` injected, so it does not wait for Task 7; its behaviour is verified end-to-end in Task 7 Step 6. Commit `feat(web): player engine`.

### Task 7: UI, server discovery, persistence

**Files:**
- Create: `web/index.html`, `web/style.css`, `web/app.js`, `web/api.js`, `web/tests/api.test.js`
- Delete: `web/spike.html`, the `/spike` static mount

**Interfaces:**
- Produces (`web/api.js`): `parseShareHash(hash: string): {key, gist}|null`; `async discoverServer(gistId, fetchFn = fetch): string` (reads `https://api.github.com/gists/<id>`, file `server.json`, returns `url`; throws `ServerOffline` if fetch fails or `GET <url>/api/health` fails within 5 s); `createApi(baseUrl, key)` → `{playlist(url), trackUrl(id), info(id)}`.

- [ ] **Step 1: Failing tests** for `parseShareHash("#k=abc&g=123")` → `{key:"abc",gist:"123"}`, missing part → null; `discoverServer` with fake fetch: happy path returns url; health failure throws `ServerOffline`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Build the UI (load `frontend-design` skill for look): URL input + "โหลด", now-playing (cover, title, channel, progress/seek), controls (ก่อนหน้า / เล่น-หยุด / ถัดไป / สุ่ม), mix length slider 0–12 s, queue list (tap to jump), states: no share key → "ขอลิงก์จากเจ้าของเว็บ", `ServerOffline` → "เซิร์ฟเวอร์ยังไม่เปิด" + retry, loading spinner. Save `{lastUrl, index, fadeSec, shuffle}` in localStorage and restore on load (requires one tap to start). Mobile-first layout.
- [ ] **Step 6:** End-to-end on desktop Chrome via tunnel: load a real playlist, hear a mix, skip, seek, reload restores. Commit `feat(web): player UI`.

### Task 8: Launcher, gist publishing, Pages deploy

**Files:**
- Create: `server/app/tunnel.py`, `server/tests/test_tunnel.py`, `setup.ps1`, `start.ps1`, `start.bat`, `.github/workflows/pages.yml`, `README.md` (Thai, short)

**Interfaces:**
- Produces: `extract_tunnel_url(line: str) -> str | None` (matches `https://[a-z0-9-]+\.trycloudflare\.com`); `publish_url(url, token, gist_id, http=httpx) -> None` (PATCH `https://api.github.com/gists/<id>` with `server.json`); `python -m app.tunnel` = start `cloudflared tunnel --url http://localhost:<port>`, read its stderr until URL found, publish, keep child running.

- [ ] **Step 1: Failing tests:** `extract_tunnel_url` on a real cloudflared log line and on an unrelated line; `publish_url` with fake http asserts method, URL, auth header `Bearer <token>`, and JSON body content.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** `setup.ps1`: winget ffmpeg (skip if present), venv + requirements, create `server/config.json` from example with a random 24-char key, prompt for GitHub token, create the gist if `gist_id` empty, print the share link. `start.ps1`: `pip install -U yt-dlp`, launch uvicorn on `port` and `python -m app.tunnel`, stop both on Ctrl+C. `start.bat` calls `start.ps1` with `-ExecutionPolicy Bypass`.
- [ ] **Step 6:** `pages.yml`: on push to `main`, upload `web/` as Pages artifact and deploy (`actions/upload-pages-artifact`, `actions/deploy-pages`), excluding `web/tests`.
- [ ] **Step 7: With the user:** they create the GitHub repo + token; run `setup.ps1`; push; enable Pages (source: GitHub Actions); add `https://<user>.github.io` to `allowed_origins`. Verify the share link works from a phone on mobile data. Commit `feat: launcher and deploy`.
