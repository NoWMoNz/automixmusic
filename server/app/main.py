import hmac
import re

from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse
from starlette.routing import Route

from .config import Config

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


def create_app(config: Config, *, extractor=None, downloader=None, analyzer=None) -> Starlette:
    routes = [
        Route("/api/health", health),
        Route("/api/ping", ping),
    ]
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
    return app
