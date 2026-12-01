import json

from app import tunnel

URL_LINE = "2026-12-01T07:33:01Z INF |  https://jar-impose-jets-frequencies.trycloudflare.com                                     |"
REQ_LINE = "2026-12-01T07:32:57Z INF Requesting new quick Tunnel on trycloudflare.com..."
REG_LINE = ("2026-12-01T07:33:01Z INF Registered tunnel connection connIndex=0 connection=0f4b "
            "event=0 ip=198.41.192.47 location=bkk09 protocol=http2")
LIMIT_LINE = "quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed"


def test_extract_tunnel_url_from_banner_line():
    assert tunnel.extract_tunnel_url(URL_LINE) == "https://jar-impose-jets-frequencies.trycloudflare.com"


def test_extract_tunnel_url_ignores_request_line():
    assert tunnel.extract_tunnel_url(REQ_LINE) is None


def test_extract_tunnel_url_ignores_api_host():
    assert tunnel.extract_tunnel_url("calling https://api.trycloudflare.com/tunnel") is None


def test_line_classifiers():
    assert tunnel.is_registered(REG_LINE)
    assert not tunnel.is_registered(URL_LINE)
    assert tunnel.is_rate_limited(LIMIT_LINE)
    assert not tunnel.is_rate_limited(REG_LINE)


class FakeHttp:
    def __init__(self, status=200, body=b"{}"):
        self.requests = []
        self.status, self.body = status, body

    def __call__(self, req):
        self.requests.append(req)
        return self.status, self.body


def test_publish_url_patches_gist():
    http = FakeHttp()
    tunnel.publish_url("https://x.trycloudflare.com", "tok", "gid123", http=http)
    (req,) = http.requests
    assert req.get_method() == "PATCH"
    assert req.full_url == "https://api.github.com/gists/gid123"
    assert req.get_header("Authorization") == "Bearer tok"
    body = json.loads(req.data)
    content = json.loads(body["files"]["server.json"]["content"])
    assert content["url"] == "https://x.trycloudflare.com"
    assert "updated" in content


def test_publish_url_raises_on_http_error():
    import pytest

    with pytest.raises(RuntimeError):
        tunnel.publish_url("https://x.trycloudflare.com", "tok", "gid", http=FakeHttp(status=401))


def test_create_gist_returns_id():
    http = FakeHttp(status=201, body=json.dumps({"id": "abc123"}).encode())
    assert tunnel.create_gist("tok", http=http) == "abc123"
    (req,) = http.requests
    assert req.get_method() == "POST"
    body = json.loads(req.data)
    assert body["public"] is False
    assert "server.json" in body["files"]
