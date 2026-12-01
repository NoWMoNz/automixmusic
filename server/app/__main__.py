"""Run the server: python -m app [--config config.json]."""
import argparse
import logging
import os
from pathlib import Path

import uvicorn

from .config import load_config
from .main import create_app

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=str(ROOT / "config.json"))
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    config = load_config(Path(args.config))
    web_dir = ROOT.parent / "web" if os.environ.get("AUTOMIX_SERVE_WEB") == "1" else None
    app = create_app(config, web_dir=web_dir)
    uvicorn.run(app, host="127.0.0.1", port=config.port, log_level="warning")


if __name__ == "__main__":
    main()
