import hmac
import logging
import re

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from . import analyze, youtube
from .cache import TrackCache
from .config import Config

log = logging.getLogger("automix")
OPEN_PATHS = {"/api/health"}


def _origin_regex(origins: list[str]) -> str:
    parts = [re.escape(o.rstrip("/")) for o in origins]
    parts.append(r"http://localhost(:\d+)?")
    parts.append(r"http://127\.0\.0\.1(:\d+)?")
    return "^(" + "|".join(parts) + ")$"


class KeyAuthMiddleware:
    def __init__(self, app, key: str):
        self.app = app
        self.key = key

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] != "OPTIONS":
            path = scope["path"]
            if path.startswith("/api/") and path not in OPEN_PATHS:
                from urllib.parse import parse_qs

                qs = parse_qs(scope.get("query_string", b"").decode())
                given = (qs.get("key") or [""])[0]
                if not hmac.compare_digest(given, self.key):
                    resp = JSONResponse({"error": "unauthorized"}, status_code=401)
                    await resp(scope, receive, send)
                    return
        await self.app(scope, receive, send)


async def health(request):
    return JSONResponse({"ok": True})


async def ping(request):
    return JSONResponse({"ok": True})


async def playlist(request):
    url = request.query_params.get("url", "")
    try:
        youtube.parse_youtube_url(url)
    except ValueError:
        return JSONResponse({"error": "bad_url"}, status_code=400)
    try:
        tracks = await run_in_threadpool(youtube.fetch_playlist, url, request.app.state.extractor)
    except Exception:
        log.exception("playlist fetch failed: %s", url)
        return JSONResponse({"error": "youtube_failed"}, status_code=502)
    return JSONResponse({"tracks": tracks})


async def _ensure_track(request):
    """Return (path, None) or (None, error_response)."""
    video_id = request.path_params["video_id"]
    if not youtube.VIDEO_ID_RE.match(video_id):
        return None, JSONResponse({"error": "bad_id"}, status_code=400)
    try:
        return await request.app.state.cache.ensure(video_id), None
    except Exception:
        log.exception("download failed: %s", video_id)
        return None, JSONResponse({"error": "download_failed"}, status_code=502)


async def track(request):
    path, err = await _ensure_track(request)
    if err:
        return err
    return FileResponse(path, media_type="audio/mp4", headers={"Cache-Control": "private, max-age=86400"})


async def track_info(request):
    path, err = await _ensure_track(request)
    if err:
        return err
    info = await run_in_threadpool(request.app.state.analyzer, path)
    return JSONResponse(info)


async def track_dj(request):
    path, err = await _ensure_track(request)
    if err:
        return err
    return JSONResponse(await run_in_threadpool(request.app.state.dj_analyzer, path))


def create_app(config: Config, *, extractor=None, downloader=None, analyzer=None, dj_analyzer=None,
               web_dir=None) -> Starlette:
    routes = [
        Route("/api/health", health),
        Route("/api/ping", ping),
        Route("/api/playlist", playlist),
        Route("/api/track/{video_id}", track),
        Route("/api/track/{video_id}/info", track_info),
        Route("/api/track/{video_id}/dj", track_dj),
    ]
    if web_dir is not None:
        # Dev/testing only: serve the static web app from the same origin.
        routes.append(Mount("/web", StaticFiles(directory=web_dir, html=True)))
    middleware = [
        Middleware(
            CORSMiddleware,
            allow_origin_regex=_origin_regex(config.allowed_origins),
            allow_methods=["GET"],
            allow_headers=["Range"],
            expose_headers=["Content-Range", "Content-Length", "Accept-Ranges"],
        ),
        Middleware(KeyAuthMiddleware, key=config.key),
    ]
    app = Starlette(routes=routes, middleware=middleware)
    app.state.config = config
    app.state.extractor = extractor
    app.state.analyzer = analyzer or analyze.analyze
    app.state.dj_analyzer = dj_analyzer or analyze.dj_analysis
    app.state.cache = TrackCache(config.cache_dir, config.cache_max_bytes, downloader or youtube.download_audio)
    return app
