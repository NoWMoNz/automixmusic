"""Loudness + silence analysis with ffmpeg (ebur128 + silencedetect)."""
import glob
import json
import logging
import os
import re
import shutil
import subprocess
from pathlib import Path

from . import dj

log = logging.getLogger("automix")

_I_RE = re.compile(r"Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+)\s*LUFS")
_DUR_RE = re.compile(r"Duration:\s*(\d+):(\d+):([\d.]+)")
_SIL_RE = re.compile(r"silence_(start|end):\s*(-?[\d.]+)")
EDGE = 0.05


def dj_analysis(path: Path) -> dict:
    """Tempo / beat grid / downbeat / key for a cached track, stored as <id>.dj.json.
    Slow (~5 s), so it has its own endpoint; failures aren't cached so they retry later."""
    path = Path(path)
    sidecar = path.with_name(path.stem + ".dj.json")
    if sidecar.exists():
        try:
            cached = json.loads(sidecar.read_text(encoding="utf-8"))
            if cached.pop("v", None) == dj.VERSION:
                return cached
        except ValueError:
            pass
    info = dj.analyze_file(path, find_ffmpeg())
    if info.get("bpm") is not None:
        sidecar.write_text(json.dumps({"v": dj.VERSION, **info}), encoding="utf-8")
    return info


def find_ffmpeg() -> str | None:
    found = shutil.which("ffmpeg")
    if found:
        return found
    pattern = os.path.expandvars(
        r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\ffmpeg-*\bin\ffmpeg.exe"
    )
    hits = sorted(glob.glob(pattern))
    return hits[-1] if hits else None


def parse_ebur128(stderr: str) -> float | None:
    m = _I_RE.search(stderr)
    return float(m.group(1)) if m else None


def parse_duration(stderr: str) -> float | None:
    m = _DUR_RE.search(stderr)
    if not m:
        return None
    h, mnt, s = m.groups()
    return int(h) * 3600 + int(mnt) * 60 + float(s)


def parse_silence(stderr: str, duration: float) -> tuple[float, float]:
    events = [(kind, float(v)) for kind, v in _SIL_RE.findall(stderr)]
    start, end = 0.0, float(duration)
    # Pair up starts with ends; a trailing start with no end runs to EOF.
    spans: list[tuple[float, float]] = []
    open_at = None
    for kind, t in events:
        if kind == "start":
            open_at = t
        elif open_at is not None:
            spans.append((open_at, t))
            open_at = None
    if open_at is not None:
        spans.append((open_at, float(duration)))
    for s, e in spans:
        if s <= EDGE:
            start = e
        if e >= duration - EDGE and s > start:
            end = s
    return start, end


def _neutral(duration: float | None = None) -> dict:
    d = float(duration or 0.0)
    return {"loudness": None, "start": 0.0, "end": d, "duration": d}


def analyze(path: Path) -> dict:
    path = Path(path)
    sidecar = path.with_suffix(".json")
    if sidecar.exists():
        try:
            return json.loads(sidecar.read_text(encoding="utf-8"))
        except ValueError:
            pass
    ffmpeg = find_ffmpeg()
    if ffmpeg is None:
        return _neutral()
    try:
        proc = subprocess.run(
            [ffmpeg, "-nostats", "-hide_banner", "-i", str(path),
             "-af", "ebur128,silencedetect=n=-45dB:d=0.4", "-f", "null", "-"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180,
        )
        stderr = proc.stderr
    except (OSError, subprocess.SubprocessError):
        log.exception("ffmpeg analysis failed: %s", path)
        return _neutral()
    duration = parse_duration(stderr)
    if not duration:
        return _neutral()
    start, end = parse_silence(stderr, duration)
    info = {
        "loudness": parse_ebur128(stderr),
        "start": round(start, 3),
        "end": round(end, 3),
        "duration": round(duration, 3),
    }
    sidecar.write_text(json.dumps(info), encoding="utf-8")
    return info
