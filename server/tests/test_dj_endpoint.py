import asyncio
import json

from starlette.testclient import TestClient

from app import analyze as an
from app.cache import TrackCache
from app.main import create_app

A = "aaaaaaaaaaa"
FAKE = {"bpm": 124.0, "beats": [0.5, 0.98], "downbeat": 0, "key": "A minor", "camelot": "8A"}


def dl(video_id, dest):
    dest.write_bytes(b"x")


def test_dj_endpoint_returns_analysis(config):
    c = TestClient(create_app(config, downloader=dl, dj_analyzer=lambda p: FAKE))
    r = c.get(f"/api/track/{A}/dj", params={"key": "secret"})
    assert r.status_code == 200
    assert r.json() == FAKE


def test_dj_endpoint_bad_id(config):
    c = TestClient(create_app(config, downloader=dl, dj_analyzer=lambda p: FAKE))
    assert c.get("/api/track/nope/dj", params={"key": "secret"}).status_code == 400


def test_dj_endpoint_requires_key(config):
    c = TestClient(create_app(config, downloader=dl, dj_analyzer=lambda p: FAKE))
    assert c.get(f"/api/track/{A}/dj").status_code == 401


def test_dj_analysis_is_cached_next_to_the_track(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(an, "find_ffmpeg", lambda: "ffmpeg")
    monkeypatch.setattr(an.dj, "analyze_file", lambda p, ff: calls.append(p) or dict(FAKE))
    src = tmp_path / f"{A}.m4a"
    src.write_bytes(b"x")
    assert an.dj_analysis(src) == FAKE
    assert an.dj_analysis(src) == FAKE
    assert len(calls) == 1
    assert json.loads((tmp_path / f"{A}.dj.json").read_text())["camelot"] == "8A"


def test_dj_analysis_failure_is_not_cached(tmp_path, monkeypatch):
    monkeypatch.setattr(an, "find_ffmpeg", lambda: None)
    src = tmp_path / f"{A}.m4a"
    src.write_bytes(b"x")
    assert an.dj_analysis(src)["bpm"] is None
    assert not (tmp_path / f"{A}.dj.json").exists()


def test_eviction_removes_dj_sidecar(tmp_path):
    def big(video_id, dest):
        dest.write_bytes(b"0" * 1000)

    cache = TrackCache(tmp_path, 1500, big)
    asyncio.run(cache.ensure(A))
    (tmp_path / f"{A}.dj.json").write_text("{}")
    import time
    time.sleep(0.02)
    asyncio.run(cache.ensure("bbbbbbbbbbb"))
    assert not (tmp_path / f"{A}.dj.json").exists()


def test_dj_analysis_from_an_older_version_is_redone(tmp_path, monkeypatch):
    monkeypatch.setattr(an, "find_ffmpeg", lambda: "ffmpeg")
    monkeypatch.setattr(an.dj, "analyze_file", lambda p, ff: dict(FAKE))
    src = tmp_path / f"{A}.m4a"
    src.write_bytes(b"x")
    (tmp_path / f"{A}.dj.json").write_text(json.dumps({**FAKE, "camelot": "OLD"}))
    assert an.dj_analysis(src)["camelot"] == "8A"
