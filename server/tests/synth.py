"""Synthetic music with known tempo, downbeats and key, for testing the DJ analysis."""
import numpy as np

NOTE = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}


def freq(name: str, octave: int = 4) -> float:
    return 440.0 * 2 ** ((NOTE[name] + 12 * (octave + 1) - 69) / 12)


def track(bpm: float, chords: list[list[str]], seconds: float = 40.0, sr: int = 22050,
          lead_in: float = 0.37) -> tuple[np.ndarray, int, float]:
    """4/4 groove: kick every beat (accented on beat 1), hats on off-beats, one chord per bar
    (chords cycle). Returns (samples, sr, time_of_first_downbeat)."""
    n = int(seconds * sr)
    y = np.zeros(n, dtype=np.float32)
    beat = 60.0 / bpm
    t = np.arange(int(0.12 * sr)) / sr
    kick = np.sin(2 * np.pi * 55 * t) * np.exp(-t * 30)
    hat_t = np.arange(int(0.03 * sr)) / sr
    rng = np.random.default_rng(0)
    hat = rng.standard_normal(hat_t.size) * np.exp(-hat_t * 120) * 0.15
    i = 0
    while True:
        start = lead_in + i * beat
        s = int(start * sr)
        if s + kick.size >= n:
            break
        accent = 1.0 if i % 4 == 0 else 0.55
        y[s:s + kick.size] += kick * accent
        h = int((start + beat / 2) * sr)
        if h + hat.size < n:
            y[h:h + hat.size] += hat
        if i % 4 == 0:  # new chord on every downbeat
            notes = chords[(i // 4) % len(chords)]
            bar = int(4 * beat * sr)
            bt = np.arange(min(bar, n - s)) / sr
            env = np.minimum(1, bt * 20) * np.exp(-bt * 0.4)
            pad = sum(np.sin(2 * np.pi * freq(nm, oc) * bt) for nm, oc in
                      [(x, 4) for x in notes] + [(notes[0], 3)])
            y[s:s + bt.size] += (pad * env * 0.12).astype(np.float32)
        i += 1
    y /= max(1e-9, float(np.abs(y).max()))
    return y * 0.8, sr, lead_in
