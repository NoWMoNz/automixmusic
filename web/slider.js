// Apple Music-style slider: press anywhere on it and it grows; drag and the value follows the
// finger (relative to where you pressed, so a touch never jumps the song); pulling past either
// end stretches the bar a little and it springs back on release.
// Events: "start", "input" (while dragging), "change" (on release).

const STRETCH = 0.035; // max rubber-band stretch past an end (fraction of the width)

export class Slider extends EventTarget {
  constructor(el, { min = 0, max = 1, step = 0, value = 0 } = {}) {
    super();
    this.el = el;
    this.min = min;
    this.max = max;
    this.step = step;
    this.dragging = false;
    this.disabled = el.getAttribute("aria-disabled") === "true";
    this._value = value;
    el.setAttribute("role", "slider");
    if (!el.hasAttribute("tabindex")) el.tabIndex = 0;
    this.#render();

    el.addEventListener("pointerdown", (e) => this.#down(e));
    el.addEventListener("pointermove", (e) => this.#move(e));
    el.addEventListener("pointerup", (e) => this.#up(e));
    el.addEventListener("pointercancel", (e) => this.#up(e));
    el.addEventListener("keydown", (e) => this.#key(e));
  }

  get value() { return this._value; }
  set value(v) {
    if (this.dragging) return; // the finger wins over playback updates
    this._value = this.#clamp(v);
    this.#render();
  }

  setMax(max) {
    if (max === this.max || !(max > this.min)) return;
    this.max = max;
    this._value = this.#clamp(this._value);
    this.#render();
  }

  setDisabled(off) {
    this.disabled = off;
    this.el.setAttribute("aria-disabled", String(off));
  }

  #clamp(v) {
    v = Math.min(this.max, Math.max(this.min, +v || 0));
    return this.step ? Math.round(v / this.step) * this.step : v;
  }

  #render(over = 0) {
    const span = this.max - this.min || 1;
    this.el.style.setProperty("--p", String((this._value - this.min) / span));
    // rubber band: stretch by |over|, anchored on the end you're NOT pulling past
    this.el.style.setProperty("--stretch", String(Math.abs(over)));
    this.el.style.setProperty("--origin", over > 0 ? "0%" : over < 0 ? "100%" : "50%");
    this.el.setAttribute("aria-valuemin", String(this.min));
    this.el.setAttribute("aria-valuemax", String(this.max));
    this.el.setAttribute("aria-valuenow", String(Math.round(this._value * 100) / 100));
  }

  #emit(type) { this.dispatchEvent(new Event(type)); }

  #down(e) {
    if (this.disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation(); // don't start a sheet swipe
    this.el.setPointerCapture?.(e.pointerId);
    this.dragging = true;
    this.width = this.el.getBoundingClientRect().width || 1;
    this.startX = e.clientX;
    this.startValue = this._value;
    // With a mouse, a click jumps to the spot (desktop habit); a finger always drags relatively.
    if (e.pointerType === "mouse") {
      const r = this.el.getBoundingClientRect();
      this.startValue = this.#clamp(this.min + ((e.clientX - r.left) / this.width) * (this.max - this.min));
      this._value = this.startValue;
    }
    this.el.classList.add("is-active");
    this.#render();
    this.#emit("start");
    this.#emit("input");
  }

  #move(e) {
    if (!this.dragging) return;
    const span = this.max - this.min;
    const raw = this.startValue + ((e.clientX - this.startX) / this.width) * span;
    const v = this.#clamp(raw);
    // rubber band: how far past the end, eased so it gets harder to pull
    const past = (raw - Math.min(this.max, Math.max(this.min, raw))) / (span || 1);
    const over = Math.sign(past) * STRETCH * (1 - 1 / (1 + Math.abs(past) * 3));
    const changed = v !== this._value;
    this._value = v;
    this.#render(over);
    if (changed) this.#emit("input");
  }

  #up() {
    if (!this.dragging) return;
    this.dragging = false;
    this.el.classList.remove("is-active");
    this.#render(0);
    this.#emit("change");
  }

  #key(e) {
    if (this.disabled) return;
    const big = (this.max - this.min) / 10;
    const small = this.step || (this.max - this.min) / 50;
    const d = { ArrowRight: small, ArrowUp: small, ArrowLeft: -small, ArrowDown: -small, PageUp: big, PageDown: -big }[e.key];
    if (d == null) return;
    e.preventDefault();
    this._value = this.#clamp(this._value + d);
    this.#render();
    this.#emit("input");
    this.#emit("change");
  }
}
