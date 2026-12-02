"""DJ analysis: tempo, beat grid, downbeat and musical key (librosa)."""
import logging
import os
import shutil
import subprocess

import numpy as np

log = logging.getLogger("automix")

SR = 22050
HOP = 512
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
# Krumhansl–Kessler key profiles
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
EMPTY = {"bpm": None, "beats": [], "downbeat": 0, "key": None, "camelot": None, "intro": None, "outro": None}
VERSION = 2  # bump when the analysis changes so cached results are redone
INTRO_DB = 12.0  # an intro quieter than the song body by this much (talk, ambience) is skipped
OUTRO_DB = 8.0  # once the song stays this far below its body, it is fading out


def camelot(pc: int, mode: str) -> str:
    """Camelot wheel code, e.g. C major → 8B, A minor → 8A."""
    major_pc = pc if mode == "major" else (pc + 3) % 12  # minor keys share their relative major's number
    return f"{(major_pc * 7 % 12 + 7) % 12 + 1}{'B' if mode == 'major' else 'A'}"


def estimate_key(chroma_mean: np.ndarray) -> tuple[int, str]:
    best = (-2.0, 0, "major")
    for pc in range(12):
        for mode, prof in (("major", MAJOR), ("minor", MINOR)):
            r = float(np.corrcoef(chroma_mean, np.roll(prof, pc))[0, 1])
            if r > best[0]:
                best = (r, pc, mode)
    return best[1], best[2]


def _norm(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, dtype=float)
    span = x.max() - x.min()
    return (x - x.min()) / span if span > 0 else np.zeros_like(x)


def _fix_octave(beat_times: np.ndarray) -> np.ndarray:
    """Keep tempo in a DJ-friendly 78–160 BPM range by doubling/halving the grid."""
    bpm = 60.0 / float(np.median(np.diff(beat_times)))
    if bpm < 78:
        mids = (beat_times[:-1] + beat_times[1:]) / 2
        return np.sort(np.concatenate([beat_times, mids]))
    if bpm > 160:
        return beat_times[::2]
    return beat_times


def _bass(y: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    """(bass onset strength, bass energy) per analysis frame, below 200 Hz."""
    import librosa

    mel = librosa.feature.melspectrogram(y=y, sr=sr, hop_length=HOP, n_mels=32, fmax=200)
    onset = librosa.onset.onset_strength(S=librosa.power_to_db(mel), sr=sr, hop_length=HOP)
    return onset, mel.sum(axis=0)


def _at(env: np.ndarray, times: np.ndarray, sr: int) -> np.ndarray:
    import librosa

    frames = librosa.time_to_frames(times, sr=sr, hop_length=HOP)
    return env[np.clip(frames, 0, env.size - 1)]


def _align_to_kicks(beat_times: np.ndarray, low: np.ndarray, sr: int) -> np.ndarray:
    """Beat trackers can lock onto off-beat hi-hats; kicks sit on the beat, so if the bass
    hits half a beat later are clearly stronger, shift the grid by half a beat."""
    half = float(np.median(np.diff(beat_times))) / 2
    on = float(_at(low, beat_times, sr).mean())
    off = float(_at(low, beat_times + half, sr).mean())
    if off > on * 1.15:
        shifted = beat_times + half
        return shifted[shifted < low.size * HOP / sr]
    return beat_times


def _downbeat(sr: int, beat_times: np.ndarray, chroma: np.ndarray, bass: np.ndarray) -> int:
    """Index of the first downbeat: the beat phase (of 4) with the strongest bass hits and the
    most chord changes — kicks are accented and harmony tends to move on beat 1."""
    import librosa

    frames = np.clip(librosa.time_to_frames(beat_times, sr=sr, hop_length=HOP), 0, bass.size - 1)
    hit = np.array([bass[f:f + 4].max() for f in frames])  # bass energy in the 80 ms after the beat
    sync = librosa.util.sync(chroma, np.clip(frames, 0, chroma.shape[1] - 1), aggregate=np.median)
    seg = sync[:, 1:1 + beat_times.size]  # column 0 is the stretch before the first beat
    change = np.r_[0.0, np.linalg.norm(np.diff(seg, axis=1), axis=0)]
    change = np.pad(change, (0, max(0, beat_times.size - change.size)))[: beat_times.size]
    score = _norm(hit) + _norm(change)
    phases = [float(score[p::4].mean()) if score[p::4].size else 0.0 for p in range(4)]
    return int(np.argmax(phases))


def _sections(y: np.ndarray, sr: int) -> tuple[float, float]:
    """(intro, outro) in seconds: where the song's body starts (after a quiet talky/ambient intro)
    and the last moment it plays near full level (before a fade-out or quiet tail)."""
    import librosa

    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0]
    db = librosa.amplitude_to_db(np.maximum(rms, 1e-6))
    win = max(1, int(2.0 * sr / HOP))  # 2 s moving average
    padded = np.pad(db, (win // 2, win - 1 - win // 2), mode="edge")  # zero padding would read as 0 dB
    smooth = np.convolve(padded, np.ones(win) / win, mode="valid")
    body = float(np.percentile(smooth, 75))
    loud = np.flatnonzero(smooth >= body - OUTRO_DB)
    started = np.flatnonzero(smooth >= body - INTRO_DB)
    t = librosa.frames_to_time(np.arange(smooth.size), sr=sr, hop_length=HOP)
    intro = float(t[started[0]]) if started.size else 0.0
    outro = float(t[loud[-1]]) if loud.size else float(y.size / sr)
    return round(max(0.0, intro - 0.5 * win * HOP / sr), 3), round(outro, 3)


def analyze_dj(y: np.ndarray, sr: int) -> dict:
    import librosa

    if y.size < sr * 4 or float(np.max(np.abs(y))) < 1e-4:
        return dict(EMPTY)
    onset = librosa.onset.onset_strength(y=y, sr=sr, hop_length=HOP)
    _, frames = librosa.beat.beat_track(onset_envelope=onset, sr=sr, hop_length=HOP, units="frames")
    if len(frames) < 8:
        return dict(EMPTY)
    low, bass = _bass(y, sr)
    beat_times = _fix_octave(librosa.frames_to_time(frames, sr=sr, hop_length=HOP))
    beat_times = _align_to_kicks(beat_times, low, sr)
    # Tempo from the slope through all beats: beat times are rounded to analysis frames
    # (23 ms), so the median gap alone is off by ~1 BPM.
    bpm = 60.0 / float(np.polyfit(np.arange(beat_times.size), beat_times, 1)[0])
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=HOP)
    pc, mode = estimate_key(chroma.mean(axis=1))
    intro, outro = _sections(y, sr)
    return {
        "bpm": round(bpm, 2),
        "beats": [round(float(t), 3) for t in beat_times],
        "downbeat": _downbeat(sr, beat_times, chroma, bass),
        "key": f"{NAMES[pc]} {mode}",
        "camelot": camelot(pc, mode),
        "intro": intro,
        "outro": outro,
    }


def load_audio(path, ffmpeg: str, sr: int = SR) -> np.ndarray:
    """Decode any audio file to mono float32 at `sr` with ffmpeg."""
    proc = subprocess.run(
        [ffmpeg, "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
        capture_output=True, timeout=180,
    )
    return np.frombuffer(proc.stdout, dtype=np.float32)


def analyze_file(path, ffmpeg: str | None) -> dict:
    if not ffmpeg or not (shutil.which(ffmpeg) or os.path.exists(ffmpeg)):
        return dict(EMPTY)
    try:
        return analyze_dj(load_audio(path, ffmpeg), SR)
    except Exception:
        log.exception("dj analysis failed: %s", path)
        return dict(EMPTY)


def warm_up() -> None:
    """librosa compiles its kernels on first use (~10 s); do it at startup, not on a song."""
    rng = np.random.default_rng(0)
    y = (rng.standard_normal(SR * 6) * 0.1).astype(np.float32)
    y[:: SR // 2] = 1.0
    analyze_dj(y, SR)
