// Share the playing song as a 1080×1920 Instagram-story picture: a soft gradient from the
// artwork's colours, and a white card with the square artwork, the title, the artist and our name.
// Web pages can't use Instagram's sticker hand-off (native apps only), so the card is drawn into
// the picture and sent through the system share sheet, where Instagram → Stories picks it up.
//
// YouTube names are often "ArtistVEVO" / "S3XSK1" and the art is a video frame, so the song is
// looked up in the iTunes catalogue first for its official title, artist and square cover.

const W = 1080, H = 1920;
const FONT = '-apple-system, BlinkMacSystemFont, "Anuphan", "Noto Sans Thai", system-ui, sans-serif';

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

/** Average colour of the art's top and bottom halves. */
function artColours(img, sx, sy, side) {
  const c = document.createElement("canvas");
  c.width = 1; c.height = 2;
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(img, sx, sy, side, side, 0, 0, 1, 2);
  const d = g.getImageData(0, 0, 1, 2).data;
  return [[d[0], d[1], d[2]], [d[4], d[5], d[6]]];
}
const rgb = (c, k) => `rgb(${c.map((v) => Math.round(v * k)).join(", ")})`;

/** The red-apple emoji as a flat silhouette in one colour, `size` px square. */
function appleGlyph(size, colour) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  g.font = `${Math.round(size * 0.86)}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("\u{1F34E}", size / 2, size / 2 + size * 0.04);
  g.globalCompositeOperation = "source-in"; // keep the emoji's shape, paint it flat
  g.fillStyle = colour;
  g.fillRect(0, 0, size, size);
  return c;
}

/** Draw the story picture. Resolves to a JPEG Blob. */
export async function storyImage({ title, artist, art }) {
  const img = await load(art);
  await document.fonts?.ready;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2, sy = (img.naturalHeight - side) / 2;

  // background: a smooth top-to-bottom gradient of the art's colours, darker towards the bottom
  const [top, bottom] = artColours(img, sx, sy, side);
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, rgb(top, .78));
  bg.addColorStop(1, rgb(bottom, .3));
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);

  // the card
  const cw = 724, pad = 46, aw = cw - pad * 2;
  const ch = pad + aw + 44 + 58 + 56 + 26 + 46 + pad - 6;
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

  // title, artist, our name
  const tx = ax;
  let y = ay + aw + 44;
  g.textBaseline = "top";
  g.fillStyle = "#000";
  g.font = `700 50px ${FONT}`;
  g.fillText(fitText(title, aw, (s) => g.measureText(s).width), tx, y);
  y += 58;
  g.fillStyle = "#000";
  g.font = `400 46px ${FONT}`;
  g.fillText(fitText(artist, aw, (s) => g.measureText(s).width), tx, y);
  y += 56 + 26;
  const grey = "#b4b4b8";
  g.drawImage(appleGlyph(42, grey), tx - 2, y - 3);
  g.fillStyle = grey;
  g.font = `700 38px ${FONT}`;
  g.fillText("มิกซ์ต่อ", tx + 46, y);

  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/jpeg", 0.92));
}
