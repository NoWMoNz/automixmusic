// iOS-style bottom sheets on <dialog>: slide up, follow the finger when swiped down, and close
// when pulled far or flicked; otherwise spring back. Tapping the dimmed area or Esc closes too.

const EASE = "cubic-bezier(.32, .72, 0, 1)"; // iOS sheet curve: for springing back under the finger
// opening/closing from a tap: eases in instead of jumping, then settles slowly
const GLIDE = "cubic-bezier(.4, 0, .1, 1)";
const CLOSE_DIST = 0.28; // fraction of the sheet's height
const FLICK = 0.6; // px per ms

let scrim;
function getScrim() {
  if (!scrim) {
    scrim = document.createElement("div");
    scrim.className = "scrim";
    document.body.append(scrim);
  }
  return scrim;
}

export class Sheet {
  constructor(dialog) {
    this.d = dialog;
    this.closing = false;
    dialog.addEventListener("cancel", (e) => { e.preventDefault(); this.close(); }); // Esc
    dialog.addEventListener("click", (e) => { if (e.target === dialog) this.close(); });
    dialog.addEventListener("pointerdown", (e) => this.#down(e));
    dialog.addEventListener("pointermove", (e) => this.#move(e));
    dialog.addEventListener("pointerup", (e) => this.#up(e));
    dialog.addEventListener("pointercancel", (e) => this.#up(e));
  }

  get isOpen() { return this.d.open && !this.closing; }

  open() {
    if (this.d.open) return;
    this.closing = false;
    this.d.showModal();
    this.d.getAnimations().forEach((a) => a.cancel());
    this.d.animate([{ transform: "translateY(100%)" }, { transform: "translateY(0)" }], { duration: 640, easing: GLIDE });
    const s = getScrim();
    s.classList.add("is-on");
    s.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 520, easing: "ease-in-out" });
  }

  async close(fromY = 0, velocity = 0) {
    if (!this.d.open || this.closing) return;
    this.closing = true;
    const h = this.d.getBoundingClientRect().height || 400;
    // a flick finishes at the finger's speed, a tap-to-close takes the normal time
    const left = h - fromY;
    const duration = velocity > 0 ? Math.max(160, Math.min(380, left / velocity)) : 500;
    const s = getScrim();
    s.animate([{ opacity: getComputedStyle(s).opacity }, { opacity: 0 }], { duration, easing: "ease-in-out", fill: "forwards" });
    await this.d.animate([{ transform: `translateY(${fromY}px)` }, { transform: "translateY(100%)" }],
                         { duration, easing: velocity > 0 ? "cubic-bezier(.2, .6, .35, 1)" : GLIDE, fill: "forwards" }).finished;
    this.d.close();
    this.d.style.transform = "";
    this.d.getAnimations().forEach((a) => a.cancel());
    s.classList.remove("is-on");
    s.getAnimations().forEach((a) => a.cancel());
    s.style.opacity = "";
    this.closing = false;
  }

  // ---------- swipe down ----------
  #down(e) {
    if (e.target === this.d || this.closing) return; // backdrop tap is handled by click
    if (e.target.closest("input[type=url], textarea")) return; // let text fields focus/select
    this.drag = { id: e.pointerId, y0: e.clientY, x0: e.clientX, y: 0, t: e.timeStamp, v: 0, on: false };
  }

  #move(e) {
    const g = this.drag;
    if (!g || e.pointerId !== g.id) return;
    const dy = e.clientY - g.y0;
    if (!g.on) {
      // only a mostly-vertical pull starts a swipe; taps stay taps
      if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(e.clientX - g.x0)) return;
      g.on = true;
      this.d.setPointerCapture?.(e.pointerId);
      this.d.classList.add("is-dragging");
      this.d.getAnimations().forEach((a) => a.cancel());
    }
    // downward follows the finger 1:1; upward resists (it's already fully open)
    const y = dy > 0 ? dy : -Math.sqrt(-dy) * 2;
    const dt = Math.max(1, e.timeStamp - g.t);
    g.v = 0.7 * ((y - g.y) / dt) + 0.3 * g.v;
    g.y = y;
    g.t = e.timeStamp;
    this.d.style.transform = `translateY(${y}px)`;
    const h = this.d.getBoundingClientRect().height || 400;
    getScrim().style.opacity = String(Math.max(0, 1 - Math.max(0, y) / h));
  }

  #up(e) {
    const g = this.drag;
    if (!g || e.pointerId !== g.id) return;
    this.drag = null;
    if (!g.on) return;
    this.d.classList.remove("is-dragging");
    // swallow the click that follows a drag
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    this.d.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => this.d.removeEventListener("click", stop, { capture: true }), 0);
    const h = this.d.getBoundingClientRect().height || 400;
    if (g.y > h * CLOSE_DIST || (g.v > FLICK && g.y > 10)) {
      this.close(g.y, Math.max(g.v, 0.8));
    } else {
      this.d.style.transform = "";
      this.d.animate([{ transform: `translateY(${g.y}px)` }, { transform: "translateY(0)" }], { duration: 420, easing: EASE });
      const s = getScrim();
      s.style.opacity = "";
    }
  }
}
