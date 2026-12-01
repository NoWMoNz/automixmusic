import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
LIST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,64}$")
YT_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
UNAVAILABLE_TITLES = {"[Private video]", "[Deleted video]"}
AUDIO_FORMAT = "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio"


def parse_youtube_url(url: str) -> tuple[str | None, str | None]:
    """Return (list_id, video_id). Raise ValueError if not a YouTube URL."""
    url = (url or "").strip()
    if not url:
        raise ValueError("empty url")
    if "://" not in url:
        url = "https://" + url
    u = urlparse(url)
    host = (u.hostname or "").lower()
    qs = parse_qs(u.query)
    list_id = video_id = None

    if host == "youtu.be":
        video_id = u.path.strip("/").split("/")[0]
    elif host in YT_HOSTS:
        if u.path.startswith("/shorts/"):
            video_id = u.path.split("/")[2]
        else:
            video_id = (qs.get("v") or [None])[0]
        list_id = (qs.get("list") or [None])[0]
    else:
        raise ValueError("not youtube")

    if video_id is not None and not VIDEO_ID_RE.match(video_id):
        video_id = None
    if list_id is not None and not LIST_ID_RE.match(list_id):
        list_id = None
    if list_id is None and video_id is None:
        raise ValueError("no video or list id")
    return list_id, video_id


def _default_extractor(url: str) -> dict:
    import yt_dlp

    opts = {"extract_flat": "in_playlist", "quiet": True, "no_warnings": True, "skip_download": True}
    with yt_dlp.YoutubeDL(opts) as ydl:
        return ydl.extract_info(url, download=False)


def _to_track(e: dict) -> dict:
    vid = e["id"]
    return {
        "id": vid,
        "title": e.get("title") or vid,
        "channel": e.get("channel") or e.get("uploader") or "",
        "duration": float(e["duration"]) if e.get("duration") is not None else None,
        "thumbnail": f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg",
    }


def fetch_playlist(url: str, extractor=None) -> list[dict]:
    extractor = extractor or _default_extractor
    list_id, video_id = parse_youtube_url(url)
    if list_id:
        target = f"https://www.youtube.com/playlist?list={list_id}"
    else:
        target = f"https://www.youtube.com/watch?v={video_id}"
    info = extractor(target) or {}
    entries = info["entries"] if "entries" in info else [info]
    tracks = []
    for e in entries:
        if not e or not VIDEO_ID_RE.match(str(e.get("id", ""))):
            continue
        if e.get("title") in UNAVAILABLE_TITLES:
            continue
        tracks.append(_to_track(e))
    return tracks
