import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
LIST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,64}$")
YT_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
UNAVAILABLE_TITLES = {"[Private video]", "[Deleted video]"}
MIX_MAX_TRACKS = 200  # YouTube Mixes are near-endless
AUDIO_FORMAT ="bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio"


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

    opts = {**_ydl_base_opts(), "extract_flat": "in_playlist", "skip_download": True}
    with yt_dlp.YoutubeDL(opts) as ydl:
        return ydl.extract_info(url, download=False)


def _ydl_base_opts() -> dict:
    from . import analyze

    opts = {"quiet": True, "no_warnings": True, "noprogress": True, "js_runtimes": {"node": {}}}
    ffmpeg = analyze.find_ffmpeg()
    if ffmpeg:
        opts["ffmpeg_location"] = str(Path(ffmpeg).parent)
    return opts


def download_audio(video_id: str, dest: Path, ydl_factory=None) -> None:
    """Download the best iOS-playable audio stream of video_id to exactly `dest`."""
    if ydl_factory is None:
        from yt_dlp import YoutubeDL as ydl_factory

    dest = Path(dest)
    stem = dest.parent / f"{video_id}.dl"
    opts = {
        **_ydl_base_opts(),
        "format": AUDIO_FORMAT,
        "outtmpl": str(stem) + ".%(ext)s",
        "noplaylist": True,
        "overwrites": True,
    }
    try:
        with ydl_factory(opts) as ydl:
            ydl.download([f"https://www.youtube.com/watch?v={video_id}"])
        produced = [p for p in dest.parent.glob(stem.name + ".*") if p.suffix != ".part"]
        if not produced:
            raise RuntimeError(f"download produced no file for {video_id}")
        produced[0].replace(dest)
    finally:
        for p in dest.parent.glob(stem.name + ".*"):
            p.unlink(missing_ok=True)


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
    is_mix = bool(list_id and list_id.startswith("RD"))
    if is_mix:
        # YouTube Mixes ("RD…") are unviewable as /playlist; they only open from a watch page.
        seed = video_id or list_id[2:13]
        target = f"https://www.youtube.com/watch?v={seed}&list={list_id}"
    elif list_id:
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
    return tracks[:MIX_MAX_TRACKS] if is_mix else tracks
