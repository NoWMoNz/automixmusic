from pathlib import Path

import pytest

from app.youtube import AUDIO_FORMAT, download_audio


class FakeYDL:
    seen_opts = None

    def __init__(self, opts):
        FakeYDL.seen_opts = opts
        self.opts = opts

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def download(self, urls):
        out = self.opts["outtmpl"]
        out = out["default"] if isinstance(out, dict) else out
        Path(out.replace("%(ext)s", "m4a")).write_bytes(b"audio")


def test_download_audio_writes_exact_dest(tmp_path):
    dest = tmp_path / "aaaaaaaaaaa.part"
    download_audio("aaaaaaaaaaa", dest, ydl_factory=FakeYDL)
    assert dest.read_bytes() == b"audio"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["aaaaaaaaaaa.part"]


def test_download_audio_uses_node_runtime_and_format(tmp_path):
    download_audio("aaaaaaaaaaa", tmp_path / "x.part", ydl_factory=FakeYDL)
    assert FakeYDL.seen_opts["format"] == AUDIO_FORMAT
    assert "node" in FakeYDL.seen_opts["js_runtimes"]


def test_download_audio_passes_ffmpeg_location(tmp_path, monkeypatch):
    from app import analyze

    monkeypatch.setattr(analyze, "find_ffmpeg", lambda: r"C:\ff\bin\ffmpeg.exe")
    download_audio("aaaaaaaaaaa", tmp_path / "x.part", ydl_factory=FakeYDL)
    assert FakeYDL.seen_opts["ffmpeg_location"] == r"C:\ff\bin"


def test_download_audio_raises_when_nothing_written(tmp_path):
    class NoopYDL(FakeYDL):
        def download(self, urls):
            pass

    with pytest.raises(RuntimeError):
        download_audio("aaaaaaaaaaa", tmp_path / "x.part", ydl_factory=NoopYDL)
