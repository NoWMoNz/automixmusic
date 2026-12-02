// "?v=" busts GitHub Pages' 10-minute cache so phones get fixes right away; bump with each release.
import { parseShareHash, discoverServer, checkHealth, createApi, ServerOffline } from "./api.js?v=17";
import { Queue } from "./queue.js?v=17";
import { Player } from "./player.js?v=17";

if (new URLSearchParams(location.hash.slice(1)).get("debug") === "1") {
  const { installDebug } = await import("./debug.js?v=17");
  installDebug(() => player);
}

const $ = (id) => document.getElementById(id);
const STORE = "automix:v1";
const MODES = ["automix", "crossfade", "off"];
const REPEATS = ["off", "all", "one"];
const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } })();
const state = {
  lastUrl: saved.lastUrl || "",
  trackId: saved.trackId || "",
  mode: MODES.includes(saved.mode) ? saved.mode : "automix",
  // last non-AutoMix choice, so the AutoMix chip can switch back to it
  plainMode: saved.plainMode === "off" ? "off" : "crossfade",
  fadeSec: saved.fadeSec > 0 ? Math.min(12, saved.fadeSec) : 6,
  shuffle: !!saved.shuffle,
  repeat: REPEATS.includes(saved.repeat) ? saved.repeat : "off",
  volume: Number.isFinite(saved.volume) ? saved.volume : 1,
};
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
  const min = +input.min || 0, max = +input.max || 100;
  const p = ((+input.value - min) / (max - min || 1)) * 100;
  input.style.setProperty("--p", `${Math.min(100, Math.max(0, p))}%`);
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

function openSheet(id) {
  const d = $(id);
  if (!d.open) d.showModal();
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

// ---------- artwork ----------
// The playlist gives 320×180 thumbnails, blurry on a full-width square. Most music videos also
// have a 1280×720 one (YouTube answers a missing one with a 120×90 placeholder).
const artCache = new Map(); // id → Promise<url>
function hiResArt(track) {
  if (!artCache.has(track.id)) {
    artCache.set(track.id, new Promise((resolve) => {
      const url = `https://i.ytimg.com/vi/${track.id}/maxresdefault.jpg`;
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth > 120 ? url : track.thumbnail);
      img.onerror = () => resolve(track.thumbnail);
      img.src = url;
    }));
  }
  return artCache.get(track.id);
}

function showArt(url) {
  const css = url ? `url("${url}")` : "";
  $("cover").style.backgroundImage = css;
  $("miniCover").style.backgroundImage = css;
  $("backdrop").style.setProperty("--art", css || "none");
}

// ---------- rendering ----------
function renderNow(track) {
  $("title").textContent = track ? track.title : "ยังไม่มีเพลง";
  $("channel").textContent = track ? track.channel : "เปิดเพลย์ลิสต์ YouTube เพื่อเริ่มฟัง";
  document.title = track ? `${track.title} — มิกซ์ต่อ` : "มิกซ์ต่อ";
  if (!track) { showArt(""); return; }
  showArt(track.art || track.thumbnail);
  hiResArt(track).then((url) => {
    track.art = url; // the lock screen picks this up too
    if (player?.queue.current() === track) showArt(url);
  });
  const next = player?.queue.peekNext();
  if (next) hiResArt(next).then((url) => (next.art = url)); // ready before the mix
}

function trackRow(t, i) {
  const li = document.createElement("li");
  if (broken.has(t.id)) li.classList.add("is-broken");
  const b = document.createElement("button");
  b.type = "button";
  const img = document.createElement("img");
  img.src = t.thumbnail; img.alt = ""; img.loading = "lazy"; img.width = 48; img.height = 48;
  const text = document.createElement("span");
  const title = document.createElement("span"); title.className = "t"; title.textContent = t.title;
  const ch = document.createElement("span"); ch.className = "c"; ch.textContent = t.channel;
  text.append(title, ch);
  b.append(img, text);
  b.onclick = () => player.jump(i);
  li.append(b);
  return li;
}

let shownIndex = -1;
function renderQueue() {
  const q = player.queue;
  const rows = q.tracks.map((t, i) => [t, i]);
  const upcoming = rows.slice(q.index + 1);
  const past = rows.slice(0, q.index);
  $("list").replaceChildren(...upcoming.map(([t, i]) => trackRow(t, i)));
  $("history").replaceChildren(...past.map(([t, i]) => trackRow(t, i)));
  $("historyWrap").hidden = past.length === 0;
  $("queueEmpty").hidden = upcoming.length > 0 || q.repeat === "all";
  $("count").textContent = upcoming.length ? `${upcoming.length} เพลง` : "";
  // Like Apple Music: open on "Playing Next", with history just above it.
  if (shownIndex !== q.index) {
    shownIndex = q.index;
    requestAnimationFrame(() => { $("queueScroll").scrollTop = $("qhead").offsetTop; });
  }
}

function renderPlayState(s) {
  const on = s === "playing" || s === "loading";
  $("play").classList.toggle("is-playing", on);
  $("play").classList.toggle("is-loading", s === "loading");
  $("play").setAttribute("aria-label", on ? "หยุด" : "เล่น");
  document.body.classList.toggle("is-playing", on);
}

const MODE_NAMES = { automix: "AutoMix", crossfade: "ครอสเฟด", off: "ปิด" };
function renderMode() {
  const auto = state.mode === "automix";
  $("automix").setAttribute("aria-pressed", String(auto));
  $("openMix").classList.toggle("is-on", state.mode !== "off");
  $("openMix").setAttribute("aria-label", `การเปลี่ยนเพลง: ${MODE_NAMES[state.mode]}`);
  for (const r of document.querySelectorAll('input[name="mode"]')) r.checked = r.value === state.mode;
  for (const d of document.querySelectorAll(".mode-desc")) d.hidden = d.dataset.for !== state.mode;
}

function renderRepeat() {
  const b = $("repeat");
  b.dataset.mode = state.repeat;
  b.setAttribute("aria-pressed", String(state.repeat !== "off"));
  b.setAttribute("aria-label", `เล่นซ้ำ: ${{ off: "ปิด", all: "ทั้งหมด", one: "เพลงเดียว" }[state.repeat]}`);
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
    q.setRepeat(state.repeat);
    broken.clear();
    shownIndex = -1;
    if (!player) createPlayer(q); else player.setQueue(q, api);
    state.lastUrl = url;
    save();
    $("loaderSheet").close();
    $("play").disabled = false;
    $("seek").disabled = false;
    renderNow(q.current());
    renderQueue();
    toast(`โหลดแล้ว ${tracks.length} เพลง กดเล่นได้เลย`);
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
  player = new Player({ api, queue: q, mode: state.mode, fadeSec: state.fadeSec, volume: state.volume });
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
  player.addEventListener("mix", (e) => {
    const badge = $("mixBadge");
    badge.textContent = e.detail.type === "cut" ? "" : state.mode === "automix" ? "AutoMix" : "ครอสเฟด";
    badge.hidden = !badge.textContent;
  });
  player.addEventListener("mixend", () => {
    $("mixBadge").hidden = true;
    renderNow(player.queue.current());
  });
}

// ---------- controls ----------
function setMode(mode) {
  state.mode = mode;
  if (mode !== "automix") state.plainMode = mode;
  save();
  player?.setMode(mode);
  renderMode();
}

/** Apply a queue-order change and re-prepare the next track only if it changed. */
function queueEdited(change) {
  if (!player) { change(); return; }
  const before = player.queue.peekNext();
  change();
  if (player.queue.peekNext() !== before) player.queueChanged();
  renderQueue();
}

function wireControls() {
  // playlist sheet
  $("openLoader").addEventListener("click", () => {
    $("url").value = state.lastUrl;
    openSheet("loaderSheet");
  });
  $("loaderCancel").addEventListener("click", () => $("loaderSheet").close());
  $("loader").addEventListener("submit", (e) => {
    e.preventDefault();
    loadPlaylist($("url").value.trim());
  });

  // transport
  $("play").addEventListener("click", () => {
    if (!player) return;
    if (player.playing) player.pause(); else player.play();
  });
  $("next").addEventListener("click", () => player?.next());
  $("prev").addEventListener("click", () => player?.prev());

  const seek = $("seek");
  seek.addEventListener("input", () => {
    seeking = true;
    fill(seek);
    $("pos").textContent = fmt(+seek.value);
    $("dur").textContent = `-${fmt(+seek.max - +seek.value)}`;
  });
  seek.addEventListener("change", () => { seeking = false; player?.seek(+seek.value); });

  const vol = $("volume");
  vol.value = String(state.volume);
  fill(vol);
  vol.addEventListener("input", () => {
    fill(vol);
    state.volume = +vol.value;
    player?.setVolume(state.volume);
    save();
  });

  // Up Next (phone): the list replaces the artwork
  $("toggleQueue").addEventListener("click", () => {
    const open = $("app").classList.toggle("queue-open");
    $("toggleQueue").setAttribute("aria-pressed", String(open));
    if (open && player) { shownIndex = -1; renderQueue(); }
  });
  $("shuffle").setAttribute("aria-pressed", String(state.shuffle));
  $("shuffle").addEventListener("click", () => {
    state.shuffle = !state.shuffle;
    $("shuffle").setAttribute("aria-pressed", String(state.shuffle));
    save();
    shownIndex = -1;
    queueEdited(() => player?.queue.setShuffle(state.shuffle));
  });
  renderRepeat();
  $("repeat").addEventListener("click", () => {
    state.repeat = REPEATS[(REPEATS.indexOf(state.repeat) + 1) % REPEATS.length];
    save();
    renderRepeat();
    queueEdited(() => player?.queue.setRepeat(state.repeat));
  });
  $("automix").addEventListener("click", () => {
    setMode(state.mode === "automix" ? state.plainMode : "automix");
    toast({ automix: "เปิด AutoMix", crossfade: "ปิด AutoMix · ใช้ครอสเฟดแทน", off: "ปิด AutoMix · เล่นต่อกันทันที" }[state.mode]);
  });

  // transitions sheet
  $("openMix").addEventListener("click", () => openSheet("mixSheet"));
  $("mixDone").addEventListener("click", () => $("mixSheet").close());
  for (const r of document.querySelectorAll('input[name="mode"]')) {
    r.addEventListener("change", () => r.checked && setMode(r.value));
  }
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
  renderMode();

  // tapping the dimmed area closes a sheet
  for (const d of document.querySelectorAll("dialog.sheet")) {
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
  }
  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input, dialog")) return;
    if (e.code === "Space") { e.preventDefault(); $("play").click(); }
  });
}

async function boot() {
  if (!(await connect())) return;
  $("loadBtn").disabled = false;
  if (state.lastUrl) {
    $("url").value = state.lastUrl;
    await loadPlaylist(state.lastUrl, { startId: state.trackId });
  } else {
    openSheet("loaderSheet");
  }
}

wireControls();
$("loadBtn").disabled = true;
boot();
