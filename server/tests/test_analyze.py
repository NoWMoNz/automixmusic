import json
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from app import analyze as an
from app.main import create_app

FIX = Path(__file__).parent / "fixtures"
STDERR = (FIX / "ffmpeg_tone_stderr.txt").read_text(encoding="utf-8")


def test_parse_ebur128_reads_integrated_summary():
    assert an.parse_ebur128(STDERR) == pytest.approx(-27.9)


def test_parse_ebur128_none_when_missing():
    assert an.parse_ebur128("nothing here") is None


def test_parse_duration():
    assert an.parse_duration(STDERR) == pytest.approx(8.0)


def test_parse_silence_trims_leading_and_trailing():
    start, end = an.parse_silence(STDERR, 8.0)
    assert start == pytest.approx(1.0, abs=0.1)
    assert end == pytest.approx(6.0, abs=0.1)


def test_parse_silence_ignores_silence_in_the_middle():
    s = (
        "[silencedetect] silence_start: 50.0\n"
        "[silencedetect] silence_end: 52.0 | silence_duration: 2.0\n"
    )
    assert an.parse_silence(s, 200.0) == (0.0, 200.0)


def test_parse_silence_trailing_silence_without_end_line():
    s = "[silencedetect] silence_start: 190.5\n"
    assert an.parse_silence(s, 200.0) == (0.0, 190.5)


def test_analyze_real_file_and_caches_json(tmp_path):
    if an.find_ffmpeg() is None:
        pytest.skip("ffmpeg not installed")
    src = tmp_path / "aaaaaaaaaaa.m4a"
    src.write_bytes((FIX / "tone.m4a").read_bytes())
    info = an.analyze(src)
    assert info["loudness"] == pytest.approx(-27.9, abs=0.5)
    assert info["start"] == pytest.approx(1.0, abs=0.1)
    assert info["end"] == pytest.approx(6.0, abs=0.1)
    assert info["duration"] == pytest.approx(8.0, abs=0.1)
    cached = json.loads(src.with_suffix(".json").read_text())
    assert cached == info


def test_analyze_without_ffmpeg_returns_neutral(tmp_path, monkeypatch):
    monkeypatch.setattr(an, "find_ffmpeg", lambda: None)
    src = tmp_path / "aaaaaaaaaaa.m4a"
    src.write_bytes(b"x")
    assert an.analyze(src) == {"loudness": None, "start": 0.0, "end": 0.0, "duration": 0.0}


def test_analyze_ffmpeg_failure_returns_neutral(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise OSError("crash")

    monkeypatch.setattr(an.subprocess, "run", boom)
    monkeypatch.setattr(an, "find_ffmpeg", lambda: "ffmpeg")
    src = tmp_path / "aaaaaaaaaaa.m4a"
    src.write_bytes(b"x")
    assert an.analyze(src)["loudness"] is None


def test_info_endpoint(config):
    def dl(video_id, dest):
        dest.write_bytes(b"x")

    fake = {"loudness": -10.0, "start": 0.5, "end": 100.0, "duration": 101.0}
    c = TestClient(create_app(config, downloader=dl, analyzer=lambda p: fake))
    r = c.get("/api/track/aaaaaaaaaaa/info", params={"key": "secret"})
    assert r.status_code == 200
    assert r.json() == fake


def test_info_endpoint_bad_id(config):
    c = TestClient(create_app(config, downloader=lambda v, d: None, analyzer=lambda p: {}))
    assert c.get("/api/track/nope/info", params={"key": "secret"}).status_code == 400
