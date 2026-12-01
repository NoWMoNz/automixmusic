from app import setup


def test_share_link():
    assert setup.share_link("kato", "music", "KEY", "GID") == "https://kato.github.io/music/#k=KEY&g=GID"


def test_share_link_user_site_repo():
    # repo named <user>.github.io is served at the root
    assert setup.share_link("kato", "kato.github.io", "K", "G") == "https://kato.github.io/#k=K&g=G"


def test_fill_config_sets_key_origin_and_token():
    cfg = setup.fill_config({"key": "CHANGE-ME", "allowed_origins": ["https://YOUR-GITHUB-USERNAME.github.io"]},
                            user="Kato", token="tok")
    assert cfg["key"] != "CHANGE-ME" and len(cfg["key"]) >= 20
    assert cfg["allowed_origins"] == ["https://kato.github.io"]
    assert cfg["github_token"] == "tok"


def test_fill_config_keeps_existing_key():
    cfg = setup.fill_config({"key": "already-set-key-123456", "allowed_origins": []}, user="a", token="t")
    assert cfg["key"] == "already-set-key-123456"
