"""Run a Cloudflare quick tunnel and publish its URL to a GitHub Gist.

python -m app.tunnel [--config config.json]
"""
import argparse
import json
import logging
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from .config import load_config

log = logging.getLogger("automix.tunnel")
_URL_RE = re.compile(r"https://(?!api\.)[a-z0-9-]+\.trycloudflare\.com")
GIST_FILE = "server.json"
RETRY_SEC = 60


def extract_tunnel_url(line: str) -> str | None:
    m = _URL_RE.search(line)
    return m.group(0) if m else None


def is_registered(line: str) -> bool:
    return "Registered tunnel connection" in line


def is_rate_limited(line: str) -> bool:
    return "provisioning failed" in line and "429" in line


def _urllib_http(req: urllib.request.Request) -> tuple[int, bytes]:
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def _gist_request(method: str, url: str, token: str, payload: dict) -> urllib.request.Request:
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), method=method)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("Content-Type", "application/json")
    req.add_header("User-Agent", "automix-player")
    return req


def _server_json(url: str | None) -> str:
    return json.dumps({"url": url, "updated": datetime.now(timezone.utc).isoformat()})


def publish_url(url: str, token: str, gist_id: str, http=None) -> None:
    http = http or _urllib_http
    req = _gist_request("PATCH", f"https://api.github.com/gists/{gist_id}", token,
                        {"files": {GIST_FILE: {"content": _server_json(url)}}})
    status, body = http(req)
    if status >= 300:
        raise RuntimeError(f"gist update failed: HTTP {status} {body[:200]!r}")


def create_gist(token: str, http=None) -> str:
    http = http or _urllib_http
    req = _gist_request("POST", "https://api.github.com/gists", token, {
        "description": "automix player server address",
        "public": False,
        "files": {GIST_FILE: {"content": _server_json(None)}},
    })
    status, body = http(req)
    if status >= 300:
        raise RuntimeError(f"gist create failed: HTTP {status} {body[:200]!r}")
    return json.loads(body)["id"]


def find_cloudflared() -> str | None:
    found = shutil.which("cloudflared")
    if found:
        return found
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles")):
        if base:
            p = Path(base) / "cloudflared" / "cloudflared.exe"
            if p.exists():
                return str(p)
    return None


def run_once(cloudflared: str, port: int, token: str, gist_id: str) -> str:
    """Run one tunnel until it exits. Returns 'rate_limited' or 'exited'."""
    proc = subprocess.Popen(
        [cloudflared, "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", f"http://localhost:{port}"],
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
    )
    url = None
    published = False
    rate_limited = False
    try:
        for line in proc.stderr:
            if is_rate_limited(line):
                rate_limited = True
            url = url or extract_tunnel_url(line)
            if url and not published and is_registered(line):
                try:
                    publish_url(url, token, gist_id)
                    published = True
                    log.info("ออนไลน์แล้ว: %s (อัปเดตลิงก์ใน gist แล้ว)", url)
                    print(f"\n  เซิร์ฟเวอร์ออนไลน์: {url}\n  เพื่อนเปิดลิงก์เดิมได้เลย\n", flush=True)
                except Exception:
                    log.exception("อัปเดต gist ไม่สำเร็จ")
    finally:
        proc.wait()
    return "rate_limited" if rate_limited else "exited"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=str(Path(__file__).resolve().parents[1] / "config.json"))
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    cfg = load_config(Path(args.config))
    cloudflared = find_cloudflared()
    if not cloudflared:
        raise SystemExit("ไม่พบ cloudflared — รัน setup.ps1 ก่อน")
    if not (cfg.github_token and cfg.gist_id):
        raise SystemExit("config.json ยังไม่มี github_token / gist_id — รัน setup.ps1 ก่อน")
    while True:
        result = run_once(cloudflared, cfg.port, cfg.github_token, cfg.gist_id)
        wait = RETRY_SEC if result == "rate_limited" else 5
        log.warning("tunnel หลุด (%s) — ลองใหม่ใน %d วินาที", result, wait)
        time.sleep(wait)


if __name__ == "__main__":
    main()
