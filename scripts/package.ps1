# Construit les binaires release et prépare la distribution.
# Usage : .\scripts\package.ps1 [-Portable] [-Clean]   (-Clean : réinstalle node_modules via npm ci)
param([switch]$Portable, [switch]$Clean)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

# Les outils natifs (cargo, npm) écrivent leur progression sur stderr :
# on juge leur succès au code de retour, pas à stderr (PowerShell 5.1).
function Invoke-Native([string]$label, [scriptblock]$cmd) {
    $ErrorActionPreference = "Continue"
    & $cmd 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) { throw "$label a échoué (code $LASTEXITCODE)" }
}

Push-Location $root
Invoke-Native "cargo build" { cargo build --release -p devpilot-cli }
Push-Location apps/desktop
if ($Clean -or -not (Test-Path node_modules)) { Invoke-Native "npm ci" { npm ci } }
Invoke-Native "tauri build" { npx tauri build }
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
    New-Item -ItemType Directory -Force $p, "$p\bin" | Out-Null
    Copy-Item "$out\DevPilot.exe", "$out\devpilot-cli.exe" $p
    Copy-Item "$out\bin\devpilot.cmd" "$p\bin"
    New-Item -ItemType File -Force "$p\devpilot.portable" | Out-Null
    $ver = (Get-Content apps\desktop\src-tauri\tauri.conf.json -Raw | ConvertFrom-Json).version
    $zip = Join-Path $out "DevPilot-$ver-portable-x64.zip"
    Compress-Archive -Path "$p\*" -DestinationPath $zip -Force
    Write-Host "Archive portable : $zip"
}
Copy-Item target\release\bundle\nsis\*.exe $out -ErrorAction SilentlyContinue
Copy-Item target\release\bundle\msi\*.msi $out -ErrorAction SilentlyContinue
Pop-Location
Write-Host "Distribution prête dans $out"
