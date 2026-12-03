// "?v=" busts GitHub Pages' 10-minute cache so phones get fixes right away; bump with each release.
import { parseShareHash, discoverServer, checkHealth, createApi, ServerOffline } from "./api.js?v=23";
import { Queue } from "./queue.js?v=23";
import { Player } from "./player.js?v=23";
import { Slider } from "./slider.js?v=23";
import { Sheet } from "./sheet.js?v=23";
import { storyImage, catalogSong, songTitle, artistName } from "./share.js?v=23";

if (new URLSearchParams(location.hash.slice(1)).get("debug") === "1") {
  const { installDebug } = await import("./debug.js?v=23");
  installDebug(() => player);
}

const $ = (id) => document.getElementById(id);
const STORE = "automix:v1";
const SHARE_STORE = "automix:share";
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
const broken = new Set();
const EASE = "cubic-bezier(.32, .72, 0, 1)"; // iOS's own curve: quick start, long soft landing
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const anim = (el, frames, opts) => (reduceMotion.matches ? null : el.animate(frames, { easing: EASE, ...opts }));

/*
 * iOS 26 (home-screen app) ends the page well above the screen's bottom edge, so the home
 * indicator already sits below it, yet env(safe-area-inset-bottom) still reports the full inset.
 * Padding for it again left a big empty band under the dock. Pad only for what still overlaps.
 */
function fitBottomInset() {
  const root = document.documentElement;
  const portrait = innerHeight > innerWidth;
  if (!navigator.standalone || !portrait) { root.style.removeProperty("--sab"); return; }
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;"
    + "height:100dvh;padding-bottom:env(safe-area-inset-bottom);box-sizing:content-box";
  document.body.append(probe);
  const inset = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
  const pageHeight = probe.clientHeight - inset;
  probe.remove();
  const below = Math.max(0, screen.height - pageHeight); // screen strip under the page
  root.style.setProperty("--sab", `${Math.max(0, inset - below)}px`);
}
fitBottomInset();
addEventListener("resize", fitBottomInset);

// ---------- helpers ----------
function fmt(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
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

const sheets = {};
const openSheet = (id) => sheets[id].open();
const closeSheet = (id) => sheets[id].close();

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
      let share = parseShareHash(location.hash);
      if (share) localStorage.setItem(SHARE_STORE, location.hash);
      else share = parseShareHash(localStorage.getItem(SHARE_STORE) || "");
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

/** Cross-fade a new picture in over the old one (cover, and the drifting backdrop). */
function swapLayer(box, url, make, duration) {
  if ((box.lastElementChild?.dataset.url ?? "") === url) return;
  const layer = make();
  layer.dataset.url = url;
  const show = () => {
    if (box.lastElementChild?.dataset.url === url) return;
    box.append(layer);
    const old = [...box.children].slice(0, -1);
    const a = anim(layer, [{ opacity: 0 }, { opacity: 1 }], { duration, easing: "ease-in-out" });
    const done = () => old.forEach((o) => o.remove());
    if (a) a.finished.then(done, done); else done();
  };
  if (!url) { show(); return; }
  const img = new Image(); // wait until it's loaded, so it fades in instead of popping
  img.onload = img.onerror = show;
  img.src = url;
}

/*
 * iOS 26 (home-screen app) leaves a strip at the very bottom that no element paints, only the
 * page's own background colour. Keep that colour equal to the bottom of the backdrop: the art's
 * average colour, saturated and darkened the way the backdrop's blur + scrim do it.
 */
const EMPTY_BOTTOM = [11, 11, 13]; // #1c1c22 under the scrim
function paintBottom(rgb) {
  const css = `rgb(${rgb.map((v) => Math.round(v)).join(", ")})`;
  document.documentElement.style.setProperty("--floor", css);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", css);
}
function artTone(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous"; // i.ytimg.com allows it, so the pixels can be read
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 16;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 16).data;
        let r = 0, gr = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2]; }
        const n = d.length / 4;
        const avg = [r / n, gr / n, b / n];
        const grey = (avg[0] + avg[1] + avg[2]) / 3;
        const sat = avg.map((v) => Math.max(0, Math.min(255, grey + (v - grey) * 1.6))); // saturate(1.6)
        resolve(sat.map((v) => v * 0.4)); // the scrim leaves ~40% of the light at the bottom
      } catch { resolve(EMPTY_BOTTOM); }
    };
    img.onerror = () => resolve(EMPTY_BOTTOM);
    img.src = url;
  });
}

let toneFor = "";
function showArt(url) {
  const css = url ? `url("${url}")` : "";
  if (url !== toneFor) {
    toneFor = url;
    if (!url) paintBottom(EMPTY_BOTTOM);
    else artTone(url).then((rgb) => { if (toneFor === url) paintBottom(rgb); });
  }
  swapLayer($("cover"), url, () => {
    const d = document.createElement("div");
    d.className = "art";
    d.style.backgroundImage = css;
    return d;
  }, 450);
  $("miniCover").style.backgroundImage = css;
  swapLayer($("backdrop"), url, () => {
    const g = document.createElement("div");
    g.className = "bd";
    g.style.setProperty("--art", css || "none");
    g.append(...Array.from({ length: 3 }, () => document.createElement("i")));
    return g;
  }, 1200);
}

/** Centre-cropped 512×512 JPEG of the artwork, for a big lock-screen picture (blob: URL). */
const squareCache = new Map(); // url → Promise<blob url | null>
function squareArt(url) {
  if (!squareCache.has(url)) {
    squareCache.set(url, new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous"; // i.ytimg.com allows reading the pixels
      img.onload = () => {
        try {
          const S = 512, side = Math.min(img.naturalWidth, img.naturalHeight);
          const c = document.createElement("canvas");
          c.width = c.height = S;
          c.getContext("2d").drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, S, S);
          c.toBlob((b) => resolve(b ? URL.createObjectURL(b) : null), "image/jpeg", 0.9);
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    }));
    // keep only the recent ones
    if (squareCache.size > 12) {
      const [oldUrl, p] = squareCache.entries().next().value;
      squareCache.delete(oldUrl);
      p.then((u) => u && setTimeout(() => URL.revokeObjectURL(u), 60000));
    }
  }
  return squareCache.get(url);
}

function prepareLockArt(track) {
  hiResArt(track).then(squareArt).then((sq) => {
    if (!sq || track.squareArt === sq) return;
    track.squareArt = sq;
    player?.refreshMetadata(track);
  });
}

// ---------- share to Instagram Stories ----------
// iOS only opens the share sheet straight from a tap, so the picture is drawn ahead of time.
let story = null; // { track, promise, blob }
let storyTimer;
function prepareStory(track) {
  if (story?.track === track) return story.promise;
  const entry = { track, blob: null };
  // the catalogue's title, artist and cover when it surely has the song; else YouTube's
  entry.promise = Promise.all([catalogSong(track), hiResArt(track)])
    .then(([song, ytArt]) => {
      const yt = { title: songTitle(track.title, track.channel), artist: artistName(track.channel), art: ytArt };
      if (!song) return storyImage(yt);
      return storyImage(song).catch(() => storyImage({ ...song, art: ytArt })); // cover failed to load
    })
    .then((blob) => (entry.blob = blob));
  entry.promise.catch(() => { if (story === entry) story = null; }); // try again on the next tap
  story = entry;
  return entry.promise;
}

function sendStory(blob) {
  const file = new File([blob], "mixtor-story.jpg", { type: "image/jpeg" });
  if (navigator.canShare?.({ files: [file] })) {
    return navigator.share({ files: [file] }).catch((e) => {
      if (e.name === "AbortError") return; // closed the share sheet
      toast(e.name === "NotAllowedError" ? "ภาพพร้อมแล้ว แตะแชร์อีกครั้ง" : "แชร์ไม่สำเร็จ ลองใหม่อีกครั้ง");
    });
  }
  // no file sharing (desktop): save the picture instead
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function shareStory() {
  const track = player?.queue.current();
  if (!track) return;
  if (story?.track === track && story.blob) return sendStory(story.blob); // still inside the tap
  const btn = $("share");
  btn.classList.add("is-loading");
  try {
    sendStory(await prepareStory(track));
  } catch {
    toast("สร้างภาพสำหรับแชร์ไม่ได้ ลองใหม่อีกครั้ง");
  } finally {
    btn.classList.remove("is-loading");
  }
}

// ---------- rendering ----------
function renderNow(track) {
  const title = track ? track.title : "ยังไม่มีเพลง";
  if ($("title").textContent !== title) {
    anim($("nowText"), [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 420 });
  }
  $("title").textContent = title;
  $("channel").textContent = track ? track.channel : "เปิดเพลย์ลิสต์ YouTube เพื่อเริ่มฟัง";
  document.title = track ? `${track.title} — มิกซ์ต่อ` : "มิกซ์ต่อ";
  $("share").disabled = !track;
  clearTimeout(storyTimer);
  if (!track) { showArt(""); return; }
  storyTimer = setTimeout(() => prepareStory(track), 2500); // after the change has settled
  showArt(track.art || track.thumbnail);
  hiResArt(track).then((url) => {
    track.art = url; // the lock screen picks this up too
    if (player?.queue.current() === track) showArt(url);
  });
  prepareLockArt(track);
  const next = player?.queue.peekNext();
  if (next) { // ready before the mix
    hiResArt(next).then((url) => (next.art = url));
    prepareLockArt(next);
  }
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
    closeSheet("loaderSheet");
    $("play").disabled = false;
    seek.setDisabled(false);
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
    if (badge.hidden && badge.textContent) {
      badge.hidden = false;
      anim(badge, [{ opacity: 0, transform: "scale(.8)" }, { opacity: 1, transform: "none" }], { duration: 380 });
    } else badge.hidden = !badge.textContent;
  });
  // A skip whose next song isn't loaded yet: the current song keeps playing meanwhile.
  player.addEventListener("skipwait", (e) => toast(`กำลังโหลด ${e.detail.to.title}…`));
  player.addEventListener("mixend", () => {
    $("mixBadge").hidden = true;
    renderNow(player.queue.current());
  });
}

// ---------- progress ----------
const seek = new Slider($("seek"), { min: 0, max: 100 });
let shownPos = "", shownLeft = "";
function showTimes(pos, dur) {
  const a = fmt(pos), b = `-${fmt(dur - pos)}`;
  if (a !== shownPos) $("pos").textContent = shownPos = a;
  if (b !== shownLeft) $("dur").textContent = shownLeft = b;
}
function frame() {
  if (player && !seek.dragging) {
    const { pos, dur } = player.position();
    if (dur > 0) {
      seek.setMax(dur);
      seek.value = pos;
      showTimes(pos, dur);
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- Up Next: the artwork flies into the small cover (and back) ----------
const GLIDE = "cubic-bezier(.4, 0, .1, 1)"; // eases in instead of jumping, then settles slowly
function toggleQueue() {
  const app = $("app");
  const opening = !app.classList.contains("queue-open");
  const wide = matchMedia("(min-width: 900px)").matches;
  const from = (opening ? $("cover") : $("miniCover")).getBoundingClientRect();
  const textFrom = $("nowText").getBoundingClientRect();
  app.classList.toggle("queue-open", opening);
  $("toggleQueue").setAttribute("aria-pressed", String(opening));
  if (opening && player) { shownIndex = -1; renderQueue(); }
  if (wide || reduceMotion.matches) return;
  const target = opening ? $("miniCover") : $("cover");
  const to = target.getBoundingClientRect();
  if (!to.width || !from.width) return;
  const k = to.width / (target.offsetWidth || to.width); // the cover's own scale (smaller when paused)
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const end = k === 1 ? "none" : `scale(${k})`;
  target.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${(from.width / to.width) * k})` }, { transform: end }],
                 { duration: 680, easing: GLIDE });
  const textTo = $("nowText").getBoundingClientRect();
  $("nowText").animate([{ transform: `translate(${textFrom.left - textTo.left}px, ${textFrom.top - textTo.top}px)` },
                        { transform: "none" }], { duration: 680, easing: GLIDE });
  // the list rises in a beat after the cover starts moving; on the way back the big cover fades up
  const list = opening ? $("queue") : $("cover");
  list.animate(opening ? [{ opacity: 0, transform: "translateY(24px)" }, { opacity: 1, transform: "none" }]
                       : [{ opacity: .4 }, { opacity: 1 }],
               { duration: 600, delay: opening ? 80 : 0, easing: GLIDE, fill: "backwards" });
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
  $("loaderCancel").addEventListener("click", () => closeSheet("loaderSheet"));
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

  seek.setDisabled(true);
  seek.addEventListener("start", () => $("seek").closest(".progress").classList.add("is-scrubbing"));
  seek.addEventListener("input", () => showTimes(seek.value, seek.max));
  seek.addEventListener("change", () => {
    $("seek").closest(".progress").classList.remove("is-scrubbing");
    player?.seek(seek.value);
  });

  const vol = new Slider($("volume"), { min: 0, max: 1, value: state.volume });
  vol.addEventListener("start", () => $("volume").closest(".volume").classList.add("is-active"));
  vol.addEventListener("change", () => $("volume").closest(".volume").classList.remove("is-active"));
  vol.addEventListener("input", () => {
    state.volume = vol.value;
    player?.setVolume(state.volume);
    save();
  });

  // Up Next (phone): the list replaces the artwork
  $("toggleQueue").addEventListener("click", toggleQueue);
  $("share").addEventListener("click", shareStory);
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
  $("mixDone").addEventListener("click", () => closeSheet("mixSheet"));
  for (const r of document.querySelectorAll('input[name="mode"]')) {
    r.addEventListener("change", () => r.checked && setMode(r.value));
  }
  const fade = new Slider($("fade"), { min: 1, max: 12, step: 1, value: state.fadeSec });
  $("fadeOut").textContent = String(state.fadeSec);
  fade.addEventListener("input", () => {
    state.fadeSec = fade.value;
    $("fadeOut").textContent = String(fade.value);
    player?.setFade(state.fadeSec);
    save();
  });
  renderMode();

  for (const d of document.querySelectorAll("dialog.sheet")) sheets[d.id] = new Sheet(d);
  // iOS Safari only shows :active press states when the page listens for touches
  document.addEventListener("touchstart", () => {}, { passive: true });
  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input, dialog, [role=slider]")) return;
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
