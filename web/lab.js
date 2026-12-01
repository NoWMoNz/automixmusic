// Lock-screen experiment: which playback setup lets iOS show our Media Session metadata?
//   A: plain <audio>          B: <audio> → MediaElementSource → AudioContext (what the player does)
//   C: B + a plain <audio> "carrier" looping silence, which is what the lock screen should bind to
import { parseShareHash, discoverServer, createApi } from "./api.js?v=13";

const TRACK = { id: "dQw4w9WgXcQ", title: "Never Gonna Give You Up", artist: "Rick Astley" };
const logEl = document.getElementById("log");
const t0 = Date.now();
function log(m) {
  const s = ((Date.now() - t0) / 1000).toFixed(1);
  logEl.textContent = `${s}s ${m}${document.visibilityState === "hidden" ? " [ล็อก]" : ""}\n` + logEl.textContent;
}
document.addEventListener("visibilitychange", () => log(`visibility=${document.visibilityState}`));

const share = parseShareHash(location.hash);
const apiP = share
  ? discoverServer(share.gist).then((base) => createApi(base, share.key))
  : Promise.reject(new Error("ลิงก์ไม่มี #k=…&g=…"));
apiP.then(() => log("เชื่อมเซิร์ฟเวอร์แล้ว"), (e) => log(`เชื่อมไม่ได้: ${e.message}`));

function silentWavUrl(seconds = 2, rate = 8000) {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

function setSession(label, getPos) {
  const ms = navigator.mediaSession;
  if (!ms) { log("ไม่มี mediaSession"); return; }
  ms.metadata = new MediaMetadata({
    title: `${label} · ${TRACK.title}`, artist: TRACK.artist,
    artwork: [{ src: `https://i.ytimg.com/vi/${TRACK.id}/hqdefault.jpg`, sizes: "480x360", type: "image/jpeg" }],
  });
  ms.playbackState = "playing";
  for (const a of ["play", "pause", "nexttrack", "previoustrack", "seekto"]) {
    try { ms.setActionHandler(a, (d) => log(`ACTION ${a} ${d?.seekTime ?? ""}`)); } catch (e) { log(`handler ${a} ✖`); }
  }
  const pos = getPos();
  if (pos) { try { ms.setPositionState(pos); } catch (e) { log(`position ✖ ${e.message}`); } }
  log(`ตั้ง metadata แล้ว (${label})`);
}

async function run(label, { webAudio, carrier }) {
  const api = await apiP;
  const audio = new Audio();
  audio.crossOrigin = "anonymous";
  audio.setAttribute("playsinline", "");
  audio.src = api.trackUrl(TRACK.id);
  let ctx = null;
  if (webAudio) {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    ctx = new AudioContext();
    ctx.createMediaElementSource(audio).connect(ctx.destination);
    ctx.resume();
  }
  let carrierEl = null;
  if (carrier) {
    carrierEl = new Audio(silentWavUrl());
    carrierEl.loop = true;
    carrierEl.setAttribute("playsinline", "");
    carrierEl.play().then(() => log("carrier playing"), (e) => log(`carrier ✖ ${e.name}`));
  }
  audio.addEventListener("playing", () => {
    log(`${label}: playing`);
    setSession(label, () => (audio.duration > 0 ? { duration: audio.duration, position: audio.currentTime, playbackRate: 1 } : null));
  });
  audio.addEventListener("error", () => log(`${label}: error ${audio.error?.code}`));
  try { await audio.play(); } catch (e) { log(`${label}: play ✖ ${e.name}`); }
  setInterval(() => {
    if (audio.duration > 0 && navigator.mediaSession?.setPositionState) {
      try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: audio.currentTime, playbackRate: 1 }); } catch {}
    }
  }, 5000);
}

document.getElementById("a").onclick = () => run("A", { webAudio: false, carrier: false });
document.getElementById("b").onclick = () => run("B", { webAudio: true, carrier: false });
document.getElementById("c").onclick = () => run("C", { webAudio: true, carrier: true });
document.getElementById("reset").onclick = () => location.reload();
