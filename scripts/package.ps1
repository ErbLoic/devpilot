# Construit les binaires release et prépare la distribution.
# Usage : .\scripts\package.ps1 [-Portable]
param([switch]$Portable)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

Push-Location $root
cargo build --release -p devpilot-cli
Push-Location apps/desktop
npm ci
npx tauri build
Pop-Location

$out = Join-Path $root "dist"
New-Item -ItemType Directory -Force $out, "$out\bin" | Out-Null
Copy-Item target\release\DevPilot.exe $out -Force
Copy-Item target\release\devpilot-cli.exe $out -Force
# Raccourci `devpilot` sans conflit avec DevPilot.exe (Windows ignore la casse).
Set-Content -Encoding ascii "$out\bin\devpilot.cmd" "@`"%~dp0..\devpilot-cli.exe`" %*"
if ($Portable) {
    # Version portable : marqueur + archive zip autonome (données dans .\data).
    $p = Join-Path $out "DevPilot-portable"
    Remove-Item -Recurse -Force $p -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force $p, "$pin" | Out-Null
    Copy-Item "$out\DevPilot.exe", "$out\devpilot-cli.exe" $p
    Copy-Item "$outin\devpilot.cmd" "$pin"
    New-Item -ItemType File -Force "$p\devpilot.portable" | Out-Null
    $ver = (Get-Content apps\desktop\src-tauri	auri.conf.json -Raw | ConvertFrom-Json).version
    $zip = Join-Path $out "DevPilot-$ver-portable-x64.zip"
    Compress-Archive -Path "$p\*" -DestinationPath $zip -Force
    Write-Host "Archive portable : $zip"
}
Copy-Item target\release\bundle\nsis\*.exe $out -ErrorAction SilentlyContinue
Copy-Item target\release\bundle\msi\*.msi $out -ErrorAction SilentlyContinue
Pop-Location
Write-Host "Distribution prête dans $out"
