# First-time setup: installs ffmpeg + cloudflared, creates the Python venv,
# then asks for your GitHub username/token and prints the share link.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Update-SessionPath {
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

Write-Host "`n[1/4] ตรวจ ffmpeg" -ForegroundColor Cyan
Update-SessionPath
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements --silent
    Update-SessionPath
}

Write-Host "[2/4] ตรวจ cloudflared" -ForegroundColor Cyan
$cf = (Get-Command cloudflared -ErrorAction SilentlyContinue)
if (-not $cf -and -not (Test-Path "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe")) {
    winget install -e --id Cloudflare.cloudflared --accept-source-agreements --accept-package-agreements --silent
}

Write-Host "[3/4] ติดตั้ง Python packages" -ForegroundColor Cyan
if (-not (Test-Path 'server\.venv\Scripts\python.exe')) { py -m venv server\.venv }
& server\.venv\Scripts\python.exe -m pip install -q --upgrade pip
& server\.venv\Scripts\python.exe -m pip install -q -r server\requirements.txt

Write-Host "[4/4] ตั้งค่า GitHub + สร้างลิงก์แชร์" -ForegroundColor Cyan
Push-Location server
& .venv\Scripts\python.exe -m app.setup
Pop-Location

Write-Host "ต่อไป: ดับเบิลคลิก start.bat ทุกครั้งที่จะเปิดให้เพื่อนฟัง" -ForegroundColor Green
