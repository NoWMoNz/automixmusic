// Share the playing song as a 1080×1920 Instagram-story picture made like Apple Music's: a soft swirl of
// the artwork behind, and a white card with the square artwork, the title, the artist and " music".
// Web pages can't use Instagram's sticker hand-off (native apps only), so the card is drawn into
// the picture and sent through the system share sheet, where Instagram → Stories picks it up.
//
// YouTube names are often "ArtistVEVO" / "S3XSK1" and the art is a video frame, so the song is
// looked up in the iTunes catalogue first for its official title, artist and square cover.

const W = 1080, H = 1920;
// SF on Apple devices, as on Apple's own card; elsewhere Inter (the closest free face to SF) for
// Latin and Anuphan for Thai.
const FONT = '-apple-system, BlinkMacSystemFont, "Inter", "Anuphan", "Noto Sans Thai", system-ui, sans-serif';

/** YouTube channel names → artist names: "Artist - Topic", "ArtistVEVO". */
export function artistName(channel = "") {
  return channel.replace(/\s*-\s*Topic$/i, "").replace(/\s*VEVO$/, "").trim() || channel;
}

const norm = (s = "") => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const dropFeat = (s = "") => s.replace(/\s*[([](?:feat|ft|with)\b[^)\]]*[)\]]/gi, "").replace(/\s+(?:feat|ft)\.?\s.*$/i, "");
const NOISE = /official|music\s*video|\bm\/?v\b|lyric|audio|visuali[sz]er|video|teaser|\b4k\b|\bhd\b|prod\.?/i;

/** The song's own name out of a YouTube video title like "Artist - Song (Official MV)". */
export function songTitle(title = "", channel = "") {
  let t = title
    .replace(/【[^】]*】|「[^」]*」/g, " ")
    .replace(/[([][^)\]]*[)\]]/g, (m) => (NOISE.test(m) ? " " : m))
    .split(/\s[|｜]\s/)[0];
  const parts = t.split(/\s[-–—]\s/);
  if (parts.length === 2) {
    const a = norm(artistName(channel));
    const [p0, p1] = parts.map(norm);
    t = a && (p1.includes(a) || a.includes(p1)) && !(p0.includes(a) || a.includes(p0)) ? parts[0] : parts[1];
  }
  return t.replace(/\s+/g, " ").trim() || title;
}

/** The catalogue result that is this song, or null. `strictArtist` when the search didn't use the artist. */
export function pickMatch(results, title, artist, strictArtist = false) {
  const want = norm(dropFeat(title));
  if (want.length < 2) return null;
  const a = norm(artist);
  return results.find((r) => {
    if (r.kind !== "song") return false;
    // the exact name only: "Baller" must not take "Ballerina", nor "W.R.U" a remix of it
    if (norm(dropFeat(r.trackName)) !== want) return false;
    if (!strictArtist) return true;
    const ra = norm(r.artistName);
    return !!a && !!ra && (ra.includes(a) || a.includes(ra));
  }) ?? null;
}

function storeCountry() {
  const region = (navigator.language || "").split("-")[1];
  return /^[A-Za-z]{2}$/.test(region || "") ? region.toLowerCase() : "us";
}

async function search(term, limit) {
  const url = `https://itunes.apple.com/search?entity=song&limit=${limit}&country=${storeCountry()}&term=${encodeURIComponent(term)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout?.(5000) });
  if (!res.ok) throw new Error(`iTunes ${res.status}`);
  return (await res.json()).results || [];
}

/** Official { title, artist, art } for a YouTube track, or null when the catalogue has no sure match. */
export async function catalogSong(track) {
  const title = songTitle(track.title, track.channel);
  const artist = artistName(track.channel);
  try {
    let hit = pickMatch(await search(`${title} ${artist}`, 5), title, artist);
    if (!hit) hit = pickMatch(await search(title, 15), title, artist, true);
    if (!hit) return null;
    return {
      title: hit.trackName,
      artist: hit.artistName,
      art: hit.artworkUrl100?.replace(/\/\d+x\d+bb\.(jpg|png)$/, "/1000x1000bb.jpg"),
    };
  } catch {
    return null;
  }
}

/** Cut text to fit `max` pixels, ending with "…" when it was cut. */
export function fitText(text, max, measure) {
  if (measure(text) <= max) return text;
  const chars = [...text]; // keep Thai vowels and emoji whole
  let lo = 0, hi = chars.length;
  while (lo < hi) { // longest prefix that still fits with the ellipsis
    const mid = (lo + hi + 1) >> 1;
    if (measure(chars.slice(0, mid).join("").trimEnd() + "…") <= max) lo = mid; else hi = mid - 1;
  }
  return chars.slice(0, lo).join("").trimEnd() + "…";
}

function load(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous"; // i.ytimg.com and mzstatic allow it; needed to export the canvas
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h);
}

/** The art's centre square shrunk to n×n in halving steps, so no detail is lost to aliasing. */
function shrink(img, sx, sy, side, n) {
  let src = img, x = sx, y = sy, size = side;
  do {
    const next = Math.max(n, Math.round(size / 2));
    const c = document.createElement("canvas");
    c.width = c.height = next;
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(src, x, y, size, size, 0, 0, next, next);
    src = c; x = y = 0; size = next;
  } while (size > n);
  return src;
}

/** Box blur of RGBA pixels with radius r, along rows then columns. */
function boxBlur(d, w, h, r) {
  const line = new Float32Array(Math.max(w, h) * 4);
  const pass = (count, len, at) => {
    for (let k = 0; k < count; k++) {
      for (let i = 0; i < len; i++) for (let ch = 0; ch < 4; ch++) line[i * 4 + ch] = d[at(k, i) + ch];
      for (let i = 0; i < len; i++) {
        const o = at(k, i);
        for (let ch = 0; ch < 4; ch++) {
          let sum = 0;
          for (let j = -r; j <= r; j++) sum += line[Math.min(len - 1, Math.max(0, i + j)) * 4 + ch];
          d[o + ch] = sum / (2 * r + 1);
        }
      }
    }
  };
  pass(h, w, (y, x) => (y * w + x) * 4);
  pass(w, h, (x, y) => (y * w + x) * 4);
}

// The background is a still of a swirl like the drift behind Now Playing (.bd i in style.css): a
// few huge, turned copies of the artwork in circles, saturated and blurred. Each layer: centre
// offset (fraction of the circle), turn (degrees), zoom, opacity. Drawn at 1/24 size and blurred
// there. The numbers were fitted to an Apple Music story picture so the light falls the same way.
export const SWIRL = [
  { x: 0.15, y: -0.58, turn: 54, zoom: 3.11, alpha: 0.88 },
  { x: 0.52, y: 0.11, turn: 236, zoom: 3.89, alpha: 0.46 },
  { x: -0.12, y: 0.8, turn: 90, zoom: 2.17, alpha: 0.64 },
];
export const DIM = [0.47, 0.19]; // black over it, top and bottom
export const BLUR = 5; // box-blur radius at 1/24 size, three passes

/** The swirl at 1/24 size (45×80), blurred. `art` is a small square canvas of the artwork. */
export function swirl(art, layers = SWIRL, blur = BLUR) {
  const w = Math.round(W / 24), h = Math.round(H / 24);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#1c1c22";
  g.fillRect(0, 0, w, h);
  const d = 0.46 * Math.max(w, h);
  for (const l of layers) {
    g.save();
    g.globalAlpha = l.alpha;
    g.translate(w / 2 + l.x * d, h / 2 + l.y * d);
    g.rotate((l.turn * Math.PI) / 180);
    g.scale(l.zoom, l.zoom);
    g.beginPath();
    g.arc(0, 0, d / 2, 0, 2 * Math.PI);
    g.clip();
    g.drawImage(art, -d / 2, -d / 2, d, d);
    g.restore();
  }
  const px = g.getImageData(0, 0, w, h);
  const p = px.data;
  for (let i = 0; i < p.length; i += 4) { // saturate(1.6)
    const l = 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
    for (let ch = 0; ch < 3; ch++) p[i + ch] = l + (p[i + ch] - l) * 1.6;
  }
  for (let i = 0; i < 3; i++) boxBlur(p, w, h, blur);
  g.putImageData(px, 0, 0);
  return c;
}

/** Grow a small canvas to w×h in doubling steps, so the smoothing stays soft and even. */
function grow(src, w, h) {
  while (src.width < w || src.height < h) {
    const next = document.createElement("canvas");
    next.width = Math.min(src.width * 2, w); next.height = Math.min(src.height * 2, h);
    const g = next.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(src, 0, 0, next.width, next.height);
    src = next;
  }
  return src;
}

// " music", built from the logo and wordmark pictures: white on transparent, at 2× the size it
// has on the card, its baseline (the logo's bottom) 68px from the top.
const MARK = new URL("./icons/music-mark.png", import.meta.url).href;

/** The mark in one colour, left edge at x, sitting on `baseline`. */
function drawMark(g, mark, x, baseline, colour) {
  const t = document.createElement("canvas");
  t.width = mark.naturalWidth; t.height = mark.naturalHeight;
  const tg = t.getContext("2d");
  tg.drawImage(mark, 0, 0);
  tg.globalCompositeOperation = "source-in";
  tg.fillStyle = colour;
  tg.fillRect(0, 0, t.width, t.height);
  g.save();
  g.imageSmoothingQuality = "high";
  g.drawImage(t, x, baseline - 68 / 2, t.width / 2, t.height / 2);
  g.restore();
}

/** Draw the story picture. Resolves to a JPEG Blob. */
export async function storyImage({ title, artist, art }) {
  const [img, mark] = await Promise.all([load(art), load(MARK)]);
  try { // fetch the faces the canvas will ask for; a page that hasn't declared them just skips this
    await Promise.all(["400", "700"].map((w) => document.fonts?.load(`${w} 17px Inter`)));
  } catch {}
  await document.fonts?.ready;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2, sy = (img.naturalHeight - side) / 2;

  // background: the swirl, dimmed more towards the bottom
  g.drawImage(grow(swirl(shrink(img, sx, sy, side, 64)), W, H), 0, 0, W, H);
  const dim = g.createLinearGradient(0, 0, 0, H);
  dim.addColorStop(0, `rgba(0, 0, 0, ${DIM[0]})`);
  dim.addColorStop(1, `rgba(0, 0, 0, ${DIM[1]})`);
  g.fillStyle = dim;
  g.fillRect(0, 0, W, H);

  // the card; sizes measured off Apple Music's own story card
  const cw = 724, pad = 46, aw = cw - pad * 2;
  const titleY = pad + aw + 82, artistY = titleY + 71, markY = artistY + 67; // baselines
  const ch = markY + 46;
  const cx = (W - cw) / 2, cy = Math.round((H - ch) / 2);
  g.save();
  g.shadowColor = "rgba(0, 0, 0, .3)"; g.shadowBlur = 60; g.shadowOffsetY = 18;
  g.fillStyle = "#fff";
  roundRect(g, cx, cy, cw, ch, 28);
  g.fill();
  g.restore();

  // artwork, with its own soft shadow on the white
  const ax = cx + pad, ay = cy + pad;
  g.save();
  g.shadowColor = "rgba(0, 0, 0, .28)"; g.shadowBlur = 30; g.shadowOffsetY = 10;
  g.fillStyle = "#ddd";
  roundRect(g, ax, ay, aw, aw, 14);
  g.fill();
  g.restore();
  g.save();
  roundRect(g, ax, ay, aw, aw, 14);
  g.clip();
  g.drawImage(img, sx, sy, side, side, ax, ay, aw, aw);
  g.restore();

  // title and artist: iOS's 17pt headline and body lines at 3×. They're drawn at 17px and scaled
  // up, so iOS uses SF's text cut like Apple's card does; asked for at 50px it would pick the
  // display cut, which is narrower and tighter.
  g.save();
  g.scale(3, 3);
  g.textBaseline = "alphabetic";
  g.fillStyle = "#000";
  const fit = (s) => fitText(s, aw / 3, (t) => g.measureText(t).width);
  g.font = `700 ${50 / 3}px ${FONT}`;
  g.fillText(fit(title), ax / 3, (cy + titleY) / 3);
  g.font = `400 ${50 / 3}px ${FONT}`;
  g.fillText(fit(artist), ax / 3, (cy + artistY) / 3);
  g.restore();
  drawMark(g, mark, ax, cy + markY, "#bbbbbd");

  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/jpeg", 0.92));
}
