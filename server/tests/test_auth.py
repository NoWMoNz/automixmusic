import json

from starlette.testclient import TestClient

from app.config import load_config
from app.main import create_app


def client(config):
    return TestClient(create_app(config))


def test_health_without_key_is_ok(config):
    r = client(config).get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"ok": True}


def test_api_without_key_is_401(config):
    assert client(config).get("/api/ping").status_code == 401


def test_api_with_wrong_key_is_401(config):
    assert client(config).get("/api/ping?key=nope").status_code == 401


def test_api_with_key_is_200(config):
    assert client(config).get("/api/ping?key=secret").status_code == 200


def preflight(c, origin):
    return c.options(
        "/api/ping",
        headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
    )


def test_cors_allows_configured_origin(config):
    r = preflight(client(config), "https://friend.github.io")
    assert r.headers.get("access-control-allow-origin") == "https://friend.github.io"


def test_cors_allows_localhost(config):
    r = preflight(client(config), "http://localhost:5500")
    assert r.headers.get("access-control-allow-origin") == "http://localhost:5500"


def test_cors_rejects_other_origin(config):
    r = preflight(client(config), "https://evil.com")
    assert "access-control-allow-origin" not in r.headers


def test_load_config_reads_json(tmp_path):
    p = tmp_path / "config.json"
    p.write_text(json.dumps({
        "key": "k", "allowed_origins": ["https://a.github.io"],
        "cache_dir": "cache", "cache_max_bytes": 100, "port": 9000,
        "github_token": "t", "gist_id": "g",
    }))
    c = load_config(p)
    assert c.key == "k"
    assert c.cache_dir == tmp_path / "cache"
    assert c.port == 9000
