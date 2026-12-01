# มิกซ์ต่อ — เล่นเพลย์ลิสต์ YouTube ไม่มีโฆษณา + auto mix

หน้าเว็บอยู่บน GitHub Pages ส่วนตัวดึงเสียงรันบนคอมเจ้าของ (Windows) แล้วต่อออกเน็ตผ่าน Cloudflare Tunnel

## ตั้งค่าครั้งแรก (ทำครั้งเดียว)

1. สร้าง GitHub token แบบ classic ที่ติ๊กสิทธิ์ **gist** อย่างเดียว: https://github.com/settings/tokens/new
2. คลิกขวา `setup.ps1` → **Run with PowerShell** แล้วตอบคำถาม (ชื่อผู้ใช้ GitHub, ชื่อ repo, token)
3. ได้ลิงก์แชร์ใน `share-link.txt` — ส่งให้เพื่อน (ลิงก์นี้มีรหัสเข้าใช้ อย่าโพสต์สาธารณะ)

## ขึ้นเว็บบน GitHub Pages

1. push โปรเจกต์นี้ขึ้น repo บน GitHub (branch `main`)
2. ใน repo: **Settings → Pages → Source: GitHub Actions**
3. รอ action "Deploy web to GitHub Pages" เขียว

## ใช้งานทุกครั้ง

ดับเบิลคลิก `start.bat` แล้วรอจนขึ้น **เซิร์ฟเวอร์ออนไลน์** — เพื่อนเปิดลิงก์เดิมได้เลย ปิดหน้าต่างเมื่อเลิกใช้

## หมายเหตุ

- คอมต้องเปิดไว้ตอนมีคนฟัง ใช้เน็ตบ้านประมาณ 4–5 MB ต่อเพลงต่อคน
- เพลงเก็บไว้ใน `server/cache` (สูงสุด 2 GB ลบเพลงเก่าเอง)
- ถ้า Cloudflare ตอบ 429 ตอนเปิด tunnel ระบบจะลองใหม่เองทุก 1 นาที
- ทดสอบในเครื่อง: `cd server` แล้ว `set AUTOMIX_SERVE_WEB=1 && .venv\Scripts\python -m app` เปิด `http://localhost:8787/web/#k=<key>`
- รันเทสต์: `cd server && .venv\Scripts\python -m pytest` และ `cd web && npm test`
- **iPhone หน้าจอล็อกไม่ขึ้นชื่อเพลง/รูป:** ตรวจว่าไม่ได้เปิดใน Safari แท็บส่วนตัว (Private) — Safari ซ่อนข้อมูลเพลงบนหน้าจอล็อกในโหมดนั้น
- **ดีบักบนมือถือ:** ต่อท้ายลิงก์แชร์ด้วย `&debug=1` จะมีกล่องสถานะ/บันทึกเหตุการณ์ด้านล่างจอ
