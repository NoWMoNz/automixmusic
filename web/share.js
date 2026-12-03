// Share the playing song as a 1080×1920 Instagram-story picture: the artwork blurred across the
// background, and a white card with the square artwork, the title, the artist and our name.
// Web pages can't use Instagram's sticker hand-off (native apps only), so the card is drawn into
// the picture and sent through the system share sheet, where Instagram → Stories picks it up.

const W = 1080, H = 1920;
const FONT = '-apple-system, BlinkMacSystemFont, "Anuphan", "Noto Sans Thai", system-ui, sans-serif';

/** YouTube channel names → artist names: "Artist - Topic", "ArtistVEVO". */
export function artistName(channel = "") {
  return channel.replace(/\s*-\s*Topic$/i, "").replace(/\s*VEVO$/, "").trim() || channel;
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
    img.crossOrigin = "anonymous"; // i.ytimg.com allows it; without it the canvas can't be exported
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h);
}

/** Draw the story picture. Resolves to a JPEG Blob. */
export async function storyImage({ title, channel, art, icon }) {
  const [img, mark] = await Promise.all([load(art), icon ? load(icon).catch(() => null) : null]);
  await document.fonts?.ready;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2, sy = (img.naturalHeight - side) / 2;

  // background: the art squeezed to a few pixels, then stretched, is a soft blur on every browser
  const tiny = document.createElement("canvas");
  tiny.width = 18; tiny.height = 32;
  const tg = tiny.getContext("2d");
  tg.imageSmoothingQuality = "high";
  tg.drawImage(img, sx, sy, side, side, -6, 0, 30, 32);
  g.imageSmoothingQuality = "high";
  g.filter = "blur(50px) saturate(1.4)"; // smooths the stretch's facets where canvas filters exist
  g.drawImage(tiny, -150, -150, W + 300, H + 300); // oversized so the blur doesn't fade the edges
  g.filter = "none";
  g.fillStyle = "rgba(10, 10, 14, .55)";
  g.fillRect(0, 0, W, H);
  const shade = g.createLinearGradient(0, 0, 0, H);
  shade.addColorStop(0, "rgba(0, 0, 0, .25)");
  shade.addColorStop(.5, "rgba(0, 0, 0, 0)");
  shade.addColorStop(1, "rgba(0, 0, 0, .35)");
  g.fillStyle = shade;
  g.fillRect(0, 0, W, H);

  // the card
  const cw = 724, pad = 46, aw = cw - pad * 2;
  const ch = pad + aw + 44 + 58 + 56 + 26 + 46 + pad - 6;
  const cx = (W - cw) / 2, cy = Math.round((H - ch) / 2 - 40);
  g.save();
  g.shadowColor = "rgba(0, 0, 0, .35)"; g.shadowBlur = 60; g.shadowOffsetY = 18;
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
  g.fillStyle = "#111";
  g.font = `700 50px ${FONT}`;
  g.fillText(fitText(title, aw, (s) => g.measureText(s).width), tx, y);
  y += 58;
  g.fillStyle = "#1c1c1e";
  g.font = `400 46px ${FONT}`;
  g.fillText(fitText(artistName(channel), aw, (s) => g.measureText(s).width), tx, y);
  y += 56 + 26;
  let bx = tx;
  if (mark) {
    g.save();
    g.globalAlpha = .9;
    roundRect(g, bx, y - 2, 42, 42, 10);
    g.clip();
    g.drawImage(mark, bx, y - 2, 42, 42);
    g.restore();
    bx += 54;
  }
  g.fillStyle = "#a1a1a6";
  g.font = `600 36px ${FONT}`;
  g.fillText("มิกซ์ต่อ", bx, y + 1);

  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/jpeg", 0.92));
}
