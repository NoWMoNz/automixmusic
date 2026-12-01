import asyncio
import threading
import time

from starlette.testclient import TestClient

from app.cache import TrackCache
from app.main import create_app

A, B, C = "aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"


class FakeDownloader:
    def __init__(self, size=1000, delay=0.0, fail=False):
        self.size, self.delay, self.fail = size, delay, fail
        self.calls = []
        self.lock = threading.Lock()

    def __call__(self, video_id, dest):
        with self.lock:
            self.calls.append(video_id)
        time.sleep(self.delay)
        if self.fail:
            raise RuntimeError("blocked")
        dest.write_bytes(bytes(i % 256 for i in range(self.size)))


def test_ensure_downloads_once_and_returns_path(tmp_path):
    dl = FakeDownloader()
    cache = TrackCache(tmp_path, 10_000, dl)
    p1 = asyncio.run(cache.ensure(A))
    p2 = asyncio.run(cache.ensure(A))
    assert p1 == p2 == tmp_path / f"{A}.m4a"
    assert p1.stat().st_size == 1000
    assert dl.calls == [A]


def test_concurrent_ensure_same_id_downloads_once(tmp_path):
    dl = FakeDownloader(delay=0.2)
    cache = TrackCache(tmp_path, 10_000, dl)

    async def both():
        return await asyncio.gather(cache.ensure(A), cache.ensure(A))

    p1, p2 = asyncio.run(both())
    assert p1 == p2 and p1.exists()
    assert dl.calls == [A]


def test_eviction_removes_oldest_only(tmp_path):
    dl = FakeDownloader()
    cache = TrackCache(tmp_path, 2500, dl)
    for vid in (A, B, C):
        asyncio.run(cache.ensure(vid))
        time.sleep(0.02)
    assert not (tmp_path / f"{A}.m4a").exists()
    assert (tmp_path / f"{B}.m4a").exists()
    assert (tmp_path / f"{C}.m4a").exists()


def test_eviction_never_removes_just_ensured_file(tmp_path):
    cache = TrackCache(tmp_path, 500, FakeDownloader(size=1000))
    p = asyncio.run(cache.ensure(A))
    assert p.exists()


def test_locked_old_file_does_not_fail_new_download(tmp_path, monkeypatch):
    from pathlib import Path

    cache = TrackCache(tmp_path, 1500, FakeDownloader())
    asyncio.run(cache.ensure(A))
    time.sleep(0.02)
    real_unlink = Path.unlink

    def unlink(self, missing_ok=False):
        if self.name == f"{A}.m4a":
            raise PermissionError("file in use (being streamed)")
        return real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink)
    p = asyncio.run(cache.ensure(B))
    assert p.exists()


def test_failed_download_leaves_no_file(tmp_path):
    cache = TrackCache(tmp_path, 10_000, FakeDownloader(fail=True))
    try:
        asyncio.run(cache.ensure(A))
    except RuntimeError:
        pass
    assert list(tmp_path.glob("*.m4a")) == []


def make_client(config, dl):
    return TestClient(create_app(config, downloader=dl))


def test_track_endpoint_serves_range(config):
    c = make_client(config, FakeDownloader())
    r = c.get(f"/api/track/{A}", params={"key": "secret"}, headers={"Range": "bytes=0-99"})
    assert r.status_code == 206
    assert len(r.content) == 100
    assert r.headers["content-range"] == "bytes 0-99/1000"
    assert r.headers["content-type"].startswith("audio/mp4")


def test_track_endpoint_full(config):
    c = make_client(config, FakeDownloader())
    r = c.get(f"/api/track/{A}", params={"key": "secret"})
    assert r.status_code == 200 and len(r.content) == 1000


def test_track_endpoint_bad_id_is_400(config):
    c = make_client(config, FakeDownloader())
    assert c.get("/api/track/bad!", params={"key": "secret"}).status_code == 400
    assert c.get("/api/track/short", params={"key": "secret"}).status_code == 400


def test_track_endpoint_download_failure_is_502(config):
    c = make_client(config, FakeDownloader(fail=True))
    r = c.get(f"/api/track/{A}", params={"key": "secret"})
    assert r.status_code == 502
    assert r.json() == {"error": "download_failed"}
