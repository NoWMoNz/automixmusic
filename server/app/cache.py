import asyncio
import os
from pathlib import Path

from starlette.concurrency import run_in_threadpool


class TrackCache:
    """Disk cache of audio files, one download per video id at a time."""

    def __init__(self, dir: Path, max_bytes: int, downloader):
        self.dir = Path(dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.max_bytes = max_bytes
        self.downloader = downloader
        self._locks: dict[str, asyncio.Lock] = {}

    def path_for(self, video_id: str) -> Path:
        return self.dir / f"{video_id}.m4a"

    async def ensure(self, video_id: str) -> Path:
        path = self.path_for(video_id)
        lock = self._locks.setdefault(video_id, asyncio.Lock())
        try:
            async with lock:
                if path.exists():
                    os.utime(path)
                    return path
                part = self.dir / f"{video_id}.part"
                try:
                    await run_in_threadpool(self.downloader, video_id, part)
                    os.replace(part, path)
                finally:
                    part.unlink(missing_ok=True)
        finally:
            if not lock.locked() and self._locks.get(video_id) is lock:
                del self._locks[video_id]
        self._evict(keep=path)
        return path

    def _evict(self, keep: Path) -> None:
        files = [p for p in self.dir.glob("*.m4a") if p.is_file()]
        total = sum(p.stat().st_size for p in files)
        for p in sorted(files, key=lambda p: p.stat().st_mtime):
            if total <= self.max_bytes:
                break
            if p == keep:
                continue
            size = p.stat().st_size
            try:
                p.unlink(missing_ok=True)
            except OSError:
                continue  # still being streamed (Windows locks it); try again next time
            p.with_suffix(".json").unlink(missing_ok=True)
            p.with_name(p.stem + ".dj.json").unlink(missing_ok=True)
            total -= size
