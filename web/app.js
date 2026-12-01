// "?v=" busts GitHub Pages' 10-minute cache so phones get fixes right away; bump with each release.
import { parseShareHash, discoverServer, checkHealth, createApi, ServerOffline } from "./api.js?v=13";
import { Queue } from "./queue.js?v=13";
import { Player } from "./player.js?v=13";

if (new URLSearchParams(location.hash.slice(1)).get("debug") === "1") {
  const { installDebug } = await import("./debug.js?v=13");
  installDebug(() => player);
}

const $ = (id) => document.getElementById(id);
const STORE = "automix:v1";
const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } })();
const state = { lastUrl: saved.lastUrl || "", trackId: saved.trackId || "", fadeSec: saved.fadeSec ?? 8, shuffle: !!saved.shuffle };
const save = () => localStorage.setItem(STORE, JSON.stringify(state));

let api = null;
let player = null;
let seeking = false;
const broken = new Set();

// ---------- helpers ----------
function fmt(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// Paint the filled part of a range slider (WebKit has no ::-progress).
function fill(input) {
  const max = +input.max || 100;
  input.style.setProperty("--p", `${Math.min(100, Math.max(0, (+input.value / max) * 100))}%`);
}

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

function notice(msg, retry) {
  const n = $("notice");
  if (!msg) { n.hidden = true; return; }
  n.textContent = msg;
  if (retry) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "ลองใหม่";
    b.onclick = retry;
    n.append(b);
  }
  n.hidden = false;
}

// ---------- finding the server ----------
async function connect() {
  notice("กำลังเชื่อมต่อเซิร์ฟเวอร์…");
  const hash = new URLSearchParams(location.hash.slice(1));
  try {
    if (location.pathname.startsWith("/web/") && hash.get("k")) {
      // Served by the audio server itself (local testing).
      await checkHealth(location.origin);
      api = createApi(location.origin, hash.get("k"));
    } else {
      const share = parseShareHash(location.hash);
      if (!share) {
        notice("ลิงก์นี้ไม่มีรหัสเข้าใช้ ขอลิงก์เต็มจากเจ้าของเว็บ (ลิงก์ที่มี #k=… ต่อท้าย)");
        return false;
      }
      const base = await discoverServer(share.gist);
      api = createApi(base, share.key);
    }
  } catch (e) {
    if (e instanceof ServerOffline) {
      showOffline();
      return false;
    }
    throw e;
  }
  notice(null);
  return true;
}

const OFFLINE_MSG = "เซิร์ฟเวอร์ยังไม่เปิด ให้เจ้าของเปิดคอมแล้วกด start.bat ก่อน";

function showOffline() {
  notice(OFFLINE_MSG, () => (player ? reconnect() : boot()));
}

async function reconnect() {
  if (!(await connect())) return;
  player.setApi(api);
  toast("เชื่อมต่อแล้ว กดเล่นต่อได้เลย");
}

// ---------- rendering ----------
const djByTrack = new WeakMap(); // track → analysis, shown under the title

function channelLine(track) {
  const dj = djByTrack.get(track);
  return [track.channel, dj?.bpm && `${Math.round(dj.bpm)} BPM`, dj?.camelot].filter(Boolean).join(" · ");
}

function renderNow(track) {
  $("title").textContent = track ? track.title : "ยังไม่มีเพลง";
  $("channel").textContent = track ? channelLine(track) : "วางลิงก์ด้านบนแล้วกดโหลด";
  const art = track ? `url("${track.thumbnail}")` : "";
  $("cover").style.backgroundImage = art;
  $("backdrop").style.backgroundImage = art;
  if (!$("fader").classList.contains("mixing")) {
    // During a mix the fader keeps showing "from → to" until the mix ends.
    const nxt = player?.queue.peekNext();
    $("faderNow").textContent = track ? track.title : "—";
    $("faderNext").textContent = nxt ? nxt.title : "จบเพลย์ลิสต์";
  }
  document.title = track ? `${track.title} — มิกซ์ต่อ` : "มิกซ์ต่อ";
}

function renderQueue() {
  const q = player.queue;
  const list = $("list");
  list.replaceChildren(...q.tracks.map((t, i) => {
    const li = document.createElement("li");
    if (i === q.index) li.className = "is-now";
    else if (i === q.index + 1) li.className = "is-next";
    if (broken.has(t.id)) li.classList.add("is-broken");
    const b = document.createElement("button");
    b.type = "button";
    const img = document.createElement("img");
    img.src = t.thumbnail; img.alt = ""; img.loading = "lazy"; img.width = 64; img.height = 36;
    const text = document.createElement("span");
    const title = document.createElement("span"); title.className = "t"; title.textContent = t.title;
    const ch = document.createElement("span"); ch.className = "c"; ch.textContent = t.channel;
    text.append(title, ch);
    b.append(img, text);
    b.onclick = () => player.jump(i);
    li.append(b);
    return li;
  }));
  $("count").textContent = `${q.index + 1} / ${q.tracks.length}`;
  list.children[q.index]?.scrollIntoView?.({ block: "nearest" });
}

function renderPlayState(s) {
  const btn = $("play");
  btn.classList.toggle("is-playing", s === "playing" || s === "loading");
  $("player").classList.toggle("is-playing", s === "playing" || s === "loading");
  btn.classList.toggle("is-loading", s === "loading");
  btn.setAttribute("aria-label", s === "paused" ? "เล่น" : "หยุด");
}

// ---------- loading a playlist ----------
async function loadPlaylist(url, { startId = "" } = {}) {
  $("loadBtn").disabled = true;
  $("loadBtn").textContent = "กำลังโหลด…";
  try {
    const tracks = await api.playlist(url);
    if (!tracks.length) { toast("เพลย์ลิสต์นี้ไม่มีเพลงที่เล่นได้"); return; }
    const q = new Queue(tracks);
    const startIndex = startId ? tracks.findIndex((t) => t.id === startId) : -1;
    if (startIndex > 0) q.jump(startIndex);
    if (state.shuffle) q.setShuffle(true);
    broken.clear();
    if (!player) createPlayer(q); else player.setQueue(q, api);
    state.lastUrl = url;
    save();
    $("play").disabled = false;
    $("seek").disabled = false;
    renderNow(q.current());
    renderQueue();
    toast(`โหลดแล้ว ${tracks.length} เพลง กดปุ่มเล่นได้เลย`);
  } catch (e) {
    if (e instanceof ServerOffline) showOffline();
    else if (e.message === "unauthorized") notice("รหัสในลิงก์ไม่ถูกต้อง ขอลิงก์ใหม่จากเจ้าของเว็บ");
    else if (e.message === "bad_url") toast("ลิงก์นี้ไม่ใช่ลิงก์ YouTube");
    else toast("ดึงเพลย์ลิสต์จาก YouTube ไม่ได้ ลองใหม่อีกครั้ง");
  } finally {
    $("loadBtn").disabled = false;
    $("loadBtn").textContent = "โหลด";
  }
}

function createPlayer(q) {
  player = new Player({ api, queue: q, fadeSec: state.fadeSec });
  player.addEventListener("track", (e) => {
    renderNow(e.detail);
    renderQueue();
    state.trackId = e.detail?.id || "";
    save();
  });
  player.addEventListener("time", (e) => {
    const { pos, dur } = e.detail;
    if (!seeking) {
      $("seek").max = String(dur || 100);
      $("seek").value = String(pos);
      fill($("seek"));
    }
    $("pos").textContent = fmt(pos);
    $("dur").textContent = `-${fmt(dur - pos)}`;
  });
  player.addEventListener("state", (e) => renderPlayState(e.detail));
  player.addEventListener("offline", () => showOffline());
  player.addEventListener("error", (e) => {
    if (e.detail.track) broken.add(e.detail.track.id);
    toast(`ข้ามเพลงที่เล่นไม่ได้: ${e.detail.track?.title ?? ""}`);
    renderQueue();
  });
  player.addEventListener("dj", (e) => {
    const { track, dj } = e.detail;
    if (!dj?.bpm) return;
    djByTrack.set(track, dj);
    if (track === player.queue.current()) $("channel").textContent = channelLine(track);
  });
  player.addEventListener("mix", (e) => {
    const { type, bars } = e.detail;
    $("mixType").textContent =
      type === "beatmatch" ? `บีตแมตช์ ${bars} ห้อง` : type === "echo" ? "Echo out" : type === "cut" ? "ตัดเพลง" : "";
    const f = $("fader");
    f.style.setProperty("--mix-ms", `${Math.round(e.detail.len * 1000)}ms`);
    f.classList.remove("mixing");
    void f.offsetWidth; // restart the knob slide
    f.classList.add("mixing");
    $("faderNow").textContent = e.detail.from?.title ?? "—";
    $("faderNext").textContent = e.detail.to?.title ?? "—";
  });
  player.addEventListener("mixend", () => {
    $("mixType").textContent = "";
    $("fader").classList.remove("mixing");
    renderNow(player.queue.current());
  });
}

// ---------- controls ----------
function wireControls() {
  $("loader").addEventListener("submit", (e) => {
    e.preventDefault();
    loadPlaylist($("url").value.trim());
  });
  $("play").addEventListener("click", () => {
    if (!player) return;
    if (player.playing) player.pause(); else player.play();
  });
  $("next").addEventListener("click", () => player?.next());
  $("prev").addEventListener("click", () => player?.prev());
  $("shuffle").addEventListener("click", () => {
    state.shuffle = !state.shuffle;
    $("shuffle").setAttribute("aria-pressed", String(state.shuffle));
    save();
    if (player) {
      player.queue.setShuffle(state.shuffle);
      player.queueChanged();
      renderQueue();
      renderNow(player.queue.current());
    }
  });
  const seek = $("seek");
  seek.addEventListener("input", () => {
    seeking = true;
    fill(seek);
    $("pos").textContent = fmt(+seek.value);
    $("dur").textContent = `-${fmt(+seek.max - +seek.value)}`;
  });
  seek.addEventListener("change", () => { seeking = false; player?.seek(+seek.value); });
  const fade = $("fade");
  fade.value = String(state.fadeSec);
  fill(fade);
  $("fadeOut").textContent = String(state.fadeSec);
  fade.addEventListener("input", () => {
    fill(fade);
    state.fadeSec = +fade.value;
    $("fadeOut").textContent = fade.value;
    player?.setFade(state.fadeSec);
    save();
  });
  $("shuffle").setAttribute("aria-pressed", String(state.shuffle));
  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input")) return;
    if (e.code === "Space") { e.preventDefault(); $("play").click(); }
  });
}

async function boot() {
  if (!(await connect())) return;
  $("loadBtn").disabled = false;
  if (state.lastUrl) {
    $("url").value = state.lastUrl;
    await loadPlaylist(state.lastUrl, { startId: state.trackId });
  }
}

wireControls();
$("loadBtn").disabled = true;
boot();
