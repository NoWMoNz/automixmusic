import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Config  # noqa: E402


@pytest.fixture
def config(tmp_path):
    return Config(
        key="secret",
        allowed_origins=["https://friend.github.io"],
        cache_dir=tmp_path / "cache",
        cache_max_bytes=2147483648,
        port=8787,
        github_token="",
        gist_id="",
    )
