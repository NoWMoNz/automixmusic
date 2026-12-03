// Share the playing song as a 1080×1920 Instagram-story picture: the artwork blurred behind, and a white card with the square artwork, the title, the artist and " music".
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

/** The art cropped to fill a w×h frame and heavily blurred: shrunk to a few pixels, then grown
 * back in doubling steps so the smoothing spreads it out evenly (ctx.filter isn't on every Safari). */
function blurredArt(img, sx, sy, side, w, h) {
  let cw = side * w / h, ch = side; // cover-crop of the square art
  let src = document.createElement("canvas");
  src.width = 4; src.height = 7;
  let g = src.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(img, sx + (side - cw) / 2, sy, cw, ch, 0, 0, src.width, src.height);
  while (src.width < w) {
    const next = document.createElement("canvas");
    next.width = Math.min(src.width * 2, w); next.height = Math.min(src.height * 2, h);
    g = next.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(src, 0, 0, next.width, next.height);
    src = next;
  }
  return src;
}

// The Apple logo (24×24 box, ~18.6 wide), drawn as a path so it looks the same on every device.
const APPLE = "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701";

/** " music": the Apple logo then a bold lowercase "music", left edge at x, sitting on `baseline`. */
function musicMark(g, x, baseline, colour) {
  const h = 31, k = h / 24; // logo height, a touch taller than the x-height
  g.save();
  g.fillStyle = colour;
  g.translate(x - 2.4 * k, baseline - h + 1);
  g.scale(k, k);
  g.fill(new Path2D(APPLE));
  g.restore();
  g.save();
  g.fillStyle = colour;
  g.font = `700 51px ${FONT}`;
  g.textBaseline = "alphabetic";
  if ("letterSpacing" in g) g.letterSpacing = "-1px";
  g.fillText("music", x + (21 - 2.4) * k + 9, baseline); // logo width + a gap
  g.restore();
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

  // background: the artwork, very blurred, softened towards its average colour and dimmed,
  // a little darker towards the bottom
  const blur = blurredArt(img, sx, sy, side, W, H);
  g.drawImage(blur, 0, 0, W, H);
  const avg = document.createElement("canvas");
  avg.width = avg.height = 1;
  const ag = avg.getContext("2d");
  ag.imageSmoothingQuality = "high";
  ag.drawImage(img, sx, sy, side, side, 0, 0, 1, 1);
  g.globalAlpha = .5;
  g.drawImage(avg, 0, 0, W, H);
  g.globalAlpha = 1;
  const dim = g.createLinearGradient(0, 0, 0, H);
  dim.addColorStop(0, "rgba(0, 0, 0, .15)");
  dim.addColorStop(1, "rgba(0, 0, 0, .55)");
  g.fillStyle = dim;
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

  // title, artist, the mark
  const tx = ax;
  let y = ay + aw + 44;
  g.textBaseline = "top";
  g.fillStyle = "#000";
  g.font = `700 50px ${FONT}`;
  g.fillText(fitText(title, aw, (s) => g.measureText(s).width), tx, y);
  y += 73;
  g.fillStyle = "#000";
  g.font = `400 46px ${FONT}`;
  g.fillText(fitText(artist, aw, (s) => g.measureText(s).width), tx, y);
  musicMark(g, tx, y + 107, "#bbbbbe");

  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/jpeg", 0.92));
}
