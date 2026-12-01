import pytest
from starlette.testclient import TestClient

from app.main import create_app
from app.youtube import fetch_playlist, parse_youtube_url

PL = "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"
VID = "dQw4w9WgXcQ"


@pytest.mark.parametrize("url,expected", [
    (f"https://www.youtube.com/watch?v={VID}&list={PL}", (PL, VID)),
    (f"https://www.youtube.com/playlist?list={PL}", (PL, None)),
    (f"https://youtu.be/{VID}", (None, VID)),
    (f"https://youtu.be/{VID}?si=abc", (None, VID)),
    (f"https://music.youtube.com/watch?v={VID}&list={PL}", (PL, VID)),
    (f"https://music.youtube.com/playlist?list={PL}", (PL, None)),
    (f"https://m.youtube.com/watch?v={VID}", (None, VID)),
    (f"https://www.youtube.com/shorts/{VID}", (None, VID)),
    (f"youtube.com/watch?v={VID}", (None, VID)),
])
def test_parse_youtube_url_accepts(url, expected):
    assert parse_youtube_url(url) == expected


@pytest.mark.parametrize("url", [
    "https://example.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/",
    "not a url",
    "",
])
def test_parse_youtube_url_rejects(url):
    with pytest.raises(ValueError):
        parse_youtube_url(url)


def entry(i, title):
    return {"id": i, "title": title, "channel": "Ch", "duration": 200.0}


def test_fetch_playlist_drops_private_and_deleted():
    calls = []

    def extractor(url):
        calls.append(url)
        return {"entries": [
            entry("aaaaaaaaaaa", "Song A"),
            entry("bbbbbbbbbbb", "[Private video]"),
            entry("ccccccccccc", "[Deleted video]"),
        ]}

    tracks = fetch_playlist(f"https://www.youtube.com/watch?v={VID}&list={PL}", extractor)
    assert [t["id"] for t in tracks] == ["aaaaaaaaaaa"]
    assert tracks[0] == {
        "id": "aaaaaaaaaaa", "title": "Song A", "channel": "Ch", "duration": 200.0,
        "thumbnail": "https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg",
    }
    assert calls == [f"https://www.youtube.com/playlist?list={PL}"]


def test_fetch_playlist_youtube_mix_uses_watch_url():
    calls = []

    def extractor(url):
        calls.append(url)
        return {"entries": [entry("aaaaaaaaaaa", "A")]}

    fetch_playlist("https://youtube.com/playlist?list=RDdWROnKelkzk&playnext=1&si=x", extractor)
    assert calls == ["https://www.youtube.com/watch?v=dWROnKelkzk&list=RDdWROnKelkzk"]


def test_fetch_playlist_youtube_mix_prefers_given_video():
    calls = []
    fetch_playlist(f"https://www.youtube.com/watch?v={VID}&list=RDMMxyz123",
                   lambda u: calls.append(u) or {"entries": []})
    assert calls == [f"https://www.youtube.com/watch?v={VID}&list=RDMMxyz123"]


def test_fetch_playlist_youtube_mix_is_capped():
    many = {"entries": [entry(f"{i:011d}", f"t{i}") for i in range(500)]}
    tracks = fetch_playlist("https://www.youtube.com/playlist?list=RDdWROnKelkzk", lambda u: many)
    assert len(tracks) == 200


def test_fetch_playlist_single_video():
    def extractor(url):
        assert url == f"https://www.youtube.com/watch?v={VID}"
        return {"id": VID, "title": "One", "uploader": "Up", "duration": 10}

    tracks = fetch_playlist(f"https://youtu.be/{VID}", extractor)
    assert len(tracks) == 1
    assert tracks[0]["id"] == VID and tracks[0]["channel"] == "Up"


def test_endpoint_bad_url_is_400(config):
    c = TestClient(create_app(config, extractor=lambda u: {}))
    r = c.get("/api/playlist", params={"key": "secret", "url": "https://example.com"})
    assert r.status_code == 400
    assert r.json() == {"error": "bad_url"}


def test_endpoint_youtube_failure_is_502(config):
    def boom(url):
        raise RuntimeError("blocked")

    c = TestClient(create_app(config, extractor=boom))
    r = c.get("/api/playlist", params={"key": "secret", "url": f"https://youtu.be/{VID}"})
    assert r.status_code == 502
    assert r.json() == {"error": "youtube_failed"}


def test_endpoint_returns_tracks(config):
    c = TestClient(create_app(config, extractor=lambda u: {"entries": [entry("aaaaaaaaaaa", "A")]}))
    r = c.get("/api/playlist", params={"key": "secret", "url": f"https://www.youtube.com/playlist?list={PL}"})
    assert r.status_code == 200
    assert r.json()["tracks"][0]["id"] == "aaaaaaaaaaa"
