import json
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Config:
    key: str
    allowed_origins: list[str]
    cache_dir: Path
    cache_max_bytes: int = 2147483648
    port: int = 8787
    github_token: str = ""
    gist_id: str = ""


def load_config(path: Path) -> Config:
    path = Path(path)
    data = json.loads(path.read_text(encoding="utf-8"))
    cache_dir = Path(data.get("cache_dir", "cache"))
    if not cache_dir.is_absolute():
        cache_dir = path.parent / cache_dir
    return Config(
        key=data["key"],
        allowed_origins=list(data.get("allowed_origins", [])),
        cache_dir=cache_dir,
        cache_max_bytes=int(data.get("cache_max_bytes", 2147483648)),
        port=int(data.get("port", 8787)),
        github_token=data.get("github_token", ""),
        gist_id=data.get("gist_id", ""),
    )
