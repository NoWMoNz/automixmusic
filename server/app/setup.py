"""Interactive first-time setup: python -m app.setup"""
import json
import secrets
from pathlib import Path

from .tunnel import create_gist

ROOT = Path(__file__).resolve().parents[1]
PLACEHOLDER_KEYS = {"", "CHANGE-ME"}


def share_link(user: str, repo: str, key: str, gist_id: str) -> str:
    user = user.lower()
    path = "" if repo.lower() == f"{user}.github.io" else f"{repo}/"
    return f"https://{user}.github.io/{path}#k={key}&g={gist_id}"


def fill_config(cfg: dict, *, user: str, token: str) -> dict:
    cfg = dict(cfg)
    if cfg.get("key", "") in PLACEHOLDER_KEYS:
        cfg["key"] = secrets.token_urlsafe(18)
    cfg["allowed_origins"] = [f"https://{user.lower()}.github.io"]
    cfg["github_token"] = token
    return cfg


def main() -> None:
    cfg_path = ROOT / "config.json"
    if cfg_path.exists():
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    else:
        cfg = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))

    print("\n=== ตั้งค่าครั้งแรก ===\n")
    user = input("ชื่อผู้ใช้ GitHub ของคุณ: ").strip()
    repo = input("ชื่อ repo ที่จะใช้ขึ้นเว็บ (เช่น music): ").strip() or "music"
    token = cfg.get("github_token") or ""
    if token:
        print("มี GitHub token อยู่แล้ว (กด Enter เพื่อใช้ตัวเดิม)")
    new_token = input("GitHub token (สิทธิ์ gist): ").strip()
    token = new_token or token
    if not (user and token):
        raise SystemExit("ต้องใส่ทั้งชื่อผู้ใช้และ token")

    cfg = fill_config(cfg, user=user, token=token)
    if not cfg.get("gist_id"):
        print("กำลังสร้าง gist สำหรับเก็บที่อยู่เซิร์ฟเวอร์…")
        cfg["gist_id"] = create_gist(token)
    cfg_path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")

    link = share_link(user, repo, cfg["key"], cfg["gist_id"])
    (ROOT.parent / "share-link.txt").write_text(link + "\n", encoding="utf-8")
    print("\nเสร็จแล้ว! ลิงก์สำหรับแชร์ให้เพื่อน (บันทึกไว้ใน share-link.txt ด้วย):\n")
    print("  " + link + "\n")


if __name__ == "__main__":
    main()
