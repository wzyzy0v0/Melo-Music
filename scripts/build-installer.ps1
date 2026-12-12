$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
Write-Host "=== Building Melo v$version ===" -ForegroundColor Cyan

# 1. Stop running app & sidecar
Get-Process -Name 'aura-music','Melo','melo-setup' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$conn = Get-NetTCPConnection -LocalPort 41920 -ErrorAction SilentlyContinue
if ($conn) {
    $conn | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
}

# 2. Build main Melo binary (with latest frontend + Rust backend)
Push-Location $root
pnpm tauri build --no-bundle
if ($LASTEXITCODE -ne 0) { throw "Main app build failed." }
Pop-Location

$mainExe = Join-Path $root 'src-tauri\target\release\aura-music.exe'
if (!(Test-Path $mainExe)) { throw "Missing main binary: $mainExe" }

# 3. Stage clean payload (Melo.exe + flat, symlink-free sidecar/)
$stageDir = Join-Path $root 'installer\stage'
if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'sidecar') | Out-Null

Copy-Item $mainExe (Join-Path $stageDir 'Melo.exe') -Force
Copy-Item (Join-Path $root 'sidecar\*.mjs') (Join-Path $stageDir 'sidecar') -Force
Copy-Item (Join-Path $root 'sidecar\package.json') (Join-Path $stageDir 'sidecar\package.json') -Force

Write-Host "=== Installing flat production sidecar dependencies ===" -ForegroundColor Cyan
Set-Content -Path (Join-Path $stageDir 'sidecar\pnpm-workspace.yaml') -Value "nodeLinker: hoisted`npackages:`n  - '.'" -Encoding Ascii
Push-Location (Join-Path $stageDir 'sidecar')
pnpm install --prod --prefer-offline --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw "pnpm install for sidecar failed." }
Pop-Location
Remove-Item (Join-Path $stageDir 'sidecar\pnpm-workspace.yaml') -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $stageDir 'sidecar\pnpm-lock.yaml') -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $stageDir 'sidecar\node_modules\.pnpm') -Recurse -Force -ErrorAction SilentlyContinue

# Trim docs/tests/maps inside sidecar/node_modules to keep installer lean
$nm = Join-Path $stageDir 'sidecar\node_modules'
Get-ChildItem $nm -Recurse -Include '*.md','*.map','*.ts','LICENSE*','CHANGELOG*' -File -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue

# 4. Pack payload.zip
$payloadZip = Join-Path $root 'installer\src-tauri\payload.zip'
if (Test-Path $payloadZip) { Remove-Item $payloadZip -Force }

Write-Host "=== Creating compressed payload.zip ===" -ForegroundColor Cyan
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $stageDir,
    $payloadZip,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false
)
$zipMB = [math]::Round((Get-Item $payloadZip).Length / 1MB, 2)
Write-Host "payload.zip created: $zipMB MB" -ForegroundColor Green

# 5. Build WinUI 3 Mica single-file installer
Write-Host "=== Compiling WinUI 3 Mica Installer ===" -ForegroundColor Cyan
Push-Location (Join-Path $root 'installer\src-tauri')
cargo build --release
if ($LASTEXITCODE -ne 0) { throw "Installer build failed." }
Pop-Location

$outDir = Join-Path $root 'dist-release'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$finalExe = Join-Path $outDir ("Melo-Setup-$version-x64.exe")
Copy-Item (Join-Path $root 'installer\src-tauri\target\release\melo-setup.exe') $finalExe -Force

# Refresh desktop shortcut to deployed D:\Program Files\Melo or main binary
$appDir = 'D:\Program Files\Melo'
if (!(Test-Path $appDir)) { New-Item -ItemType Directory -Force -Path $appDir | Out-Null }
Copy-Item $mainExe (Join-Path $appDir 'Melo.exe') -Force
Copy-Item (Join-Path $root 'src-tauri\icons\icon.ico') (Join-Path $appDir 'Melo.ico') -Force
Copy-Item (Join-Path $root 'sidecar\*.mjs') (Join-Path $appDir 'sidecar') -Force -ErrorAction SilentlyContinue

$ws = New-Object -ComObject WScript.Shell
$deskLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Melo.lnk'
$sc = $ws.CreateShortcut($deskLnk)
$sc.TargetPath = (Join-Path $appDir 'Melo.exe')
$sc.WorkingDirectory = $appDir
$sc.IconLocation = (Join-Path $appDir 'Melo.ico') + ',0'
$sc.Description = 'Melo'
$sc.Save()

# Clean up temporary / bloated build artifacts automatically
Write-Host "=== Cleaning temporary build artifacts ===" -ForegroundColor Cyan
Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $payloadZip -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $root 'src-tauri\target\release\incremental') -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $root 'installer\src-tauri\target\release\incremental') -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem (Join-Path $root 'src-tauri\target\release') -Filter '*.pdb' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem (Join-Path $root 'installer\src-tauri\target\release') -Filter '*.pdb' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

$finalMB = [math]::Round((Get-Item $finalExe).Length / 1MB, 2)
Write-Host "=== Done! Modern installer ready: $finalExe ($finalMB MB) ===" -ForegroundColor Green
