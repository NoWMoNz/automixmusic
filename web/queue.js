// Play order for a list of tracks, with reversible shuffle.

export class Queue {
  constructor(tracks) {
    this.original = [...tracks];
    this.tracks = [...tracks];
    this.index = 0;
    this.shuffled = false;
  }

  current() {
    return this.tracks[this.index] ?? null;
  }

  peekNext() {
    return this.tracks[this.index + 1] ?? null;
  }

  next() {
    if (this.index + 1 >= this.tracks.length) return null;
    this.index++;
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
