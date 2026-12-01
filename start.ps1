# Starts the audio server + Cloudflare tunnel. Close this window (or Ctrl+C) to stop.
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot\server"
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$py = '.venv\Scripts\python.exe'

if (-not (Test-Path 'config.json')) {
    Write-Host 'ยังไม่ได้ตั้งค่า — รัน setup.ps1 ก่อน' -ForegroundColor Red
    Read-Host 'กด Enter เพื่อปิด'
    exit 1
}

function Invoke-Quietly([scriptblock]$Block) {
    # PS 5.1 + 'Stop' turns any native stderr line into a terminating error;
    # an update warning or no internet must never stop the server from starting.
    $ErrorActionPreference = 'Continue'
    try { & $Block 2>&1 | Out-Null } catch { }
}

Write-Host 'อัปเดต yt-dlp…' -ForegroundColor Cyan
Invoke-Quietly { & $py -m pip install -q --disable-pip-version-check --upgrade "yt-dlp[default]" }

Write-Host 'เปิดเซิร์ฟเวอร์…' -ForegroundColor Cyan
$server = Start-Process -FilePath $py -ArgumentList '-m', 'app' -NoNewWindow -PassThru
try {
    Start-Sleep -Seconds 2
    Write-Host 'เปิด tunnel (รอสักครู่จนขึ้นว่า "เซิร์ฟเวอร์ออนไลน์")…' -ForegroundColor Cyan
    & $py -m app.tunnel
}
finally {
    if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force }
}
