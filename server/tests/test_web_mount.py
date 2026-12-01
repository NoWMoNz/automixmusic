from starlette.testclient import TestClient

from app.main import create_app


def test_web_dir_is_served_without_key(config, tmp_path):
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<h1>hi</h1>")
    c = TestClient(create_app(config, web_dir=web))
    r = c.get("/web/")
    assert r.status_code == 200 and "hi" in r.text


def test_web_dir_not_served_by_default(config):
    assert TestClient(create_app(config)).get("/web/").status_code == 404
