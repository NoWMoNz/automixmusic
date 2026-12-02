// Play order for a list of tracks, with reversible shuffle and repeat (off / all / one).
// Repeat "one" is the player's job (it loops the current track); the order itself only wraps
// around for "all".

export class Queue {
  constructor(tracks) {
    this.original = [...tracks];
    this.tracks = [...tracks];
    this.index = 0;
    this.shuffled = false;
    this.repeat = "off";
  }

  setRepeat(mode) {
    this.repeat = ["off", "all", "one"].includes(mode) ? mode : "off";
  }

  /** Index `n` places after the current one, or -1 (wraps around with repeat all). */
  #ahead(n) {
    const len = this.tracks.length;
    const i = this.index + n;
    if (i < len) return i;
    return this.repeat === "all" && len > 1 && n < len ? i % len : -1;
  }

  /** The track `n` places ahead (1 = next), or null. */
  peek(n) {
    const i = this.#ahead(n);
    return i < 0 ? null : this.tracks[i];
  }

  /** Drop a track that isn't the current one (e.g. it can't be played). */
  remove(track) {
    const i = this.tracks.indexOf(track);
    if (i < 0 || i === this.index) return;
    this.tracks.splice(i, 1);
    if (i < this.index) this.index--;
  }

  /** The track after `track` in play order (wraps with repeat all), or null. */
  after(track) {
    const i = this.tracks.indexOf(track);
    if (i < 0) return null;
    if (i + 1 < this.tracks.length) return this.tracks[i + 1];
    return this.repeat === "all" && this.tracks.length > 1 ? this.tracks[0] : null;
  }

  /** Drop the upcoming track (e.g. it can't be played). */
  removeNext() {
    const i = this.#ahead(1);
    if (i < 0) return;
    this.tracks.splice(i, 1);
    if (i < this.index) this.index--;
  }

  current() {
    return this.tracks[this.index] ?? null;
  }

  peekNext() {
    return this.peek(1);
  }

  next() {
    const i = this.#ahead(1);
    if (i < 0) return null;
    this.index = i;
    return this.current();
  }

  prev() {
    if (this.index <= 0) return null;
    this.index--;
    return this.current();
  }

  jump(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.tracks.length) throw new RangeError(`bad index ${i}`);
    this.index = i;
    return this.current();
  }

  setShuffle(on) {
    if (on === this.shuffled || this.tracks.length === 0) {
      this.shuffled = on;
      return;
    }
    const cur = this.current();
    if (on) {
      // Played-so-far stays put; everything after the current track is shuffled.
      const rest = this.tracks.slice(this.index + 1);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      const before = this.tracks.slice(0, this.index);
      // Also mix earlier tracks into the shuffled tail so the whole list is reordered.
      for (const t of before) rest.splice(Math.floor(Math.random() * (rest.length + 1)), 0, t);
      this.tracks = [cur, ...rest];
      this.index = 0;
    } else {
      this.tracks = [...this.original];
      this.index = this.tracks.indexOf(cur);
    }
    this.shuffled = on;
  }
}
