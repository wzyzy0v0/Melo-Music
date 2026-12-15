$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
Write-Host "=== Building Melo v$version (Self-Contained, Zero System Node) ===" -ForegroundColor Cyan

# 1. Stop running app & sidecar
Get-Process -Name 'melo-music','aura-music','Melo','melo-setup' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$conn = Get-NetTCPConnection -LocalPort 41920 -ErrorAction SilentlyContinue
if ($conn) {
    $conn | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {
        Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue
    }
}
Start-Sleep -Milliseconds 400

# 2. Verify locked official Node LTS binary (version + SHA256)
Write-Host "=== Verifying bundled Node.js LTS runtime ===" -ForegroundColor Cyan
powershell -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\fetch-node-runtime.ps1')
if ($LASTEXITCODE -ne 0) { throw "Node runtime fetch/verification failed." }

$bundledNode = Join-Path $root 'src-tauri\binaries\node-x86_64-pc-windows-msvc.exe'
if (!(Test-Path $bundledNode)) { throw "Missing verified Node binary: $bundledNode" }

# 3. Bundle sidecar into single CJS file (eliminates thousands of node_modules files)
Write-Host "=== Bundling sidecar into single index.cjs ===" -ForegroundColor Cyan
Push-Location $root
if (!(Test-Path (Join-Path $root 'sidecar\node_modules'))) {
    pnpm --dir sidecar install --ignore-workspace --frozen-lockfile --prod --prefer-offline
    if ($LASTEXITCODE -ne 0) { throw "sidecar dependency install failed." }
}
& $bundledNode (Join-Path $root 'scripts\bundle-sidecar.mjs')
if ($LASTEXITCODE -ne 0) { throw "Sidecar single-file bundle failed." }
Pop-Location

$sidecarBundle = Join-Path $root 'sidecar-dist\index.cjs'
if (!(Test-Path $sidecarBundle)) { throw "Missing sidecar bundle: $sidecarBundle" }

# 4. Build main Melo binary (with latest frontend + Rust backend)
Write-Host "=== Building main Melo binary ===" -ForegroundColor Cyan
Push-Location $root
pnpm tauri build --no-bundle
if ($LASTEXITCODE -ne 0) { throw "Main app build failed." }
Pop-Location

$mainExe = Join-Path $root 'src-tauri\target\release\melo-music.exe'
if (!(Test-Path $mainExe)) { throw "Missing main binary: $mainExe" }

# 5. Stage clean self-contained payload (Melo.exe + runtime/node.exe + sidecar/index.cjs)
$stageDir = Join-Path $root 'installer\stage'
if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'runtime') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'sidecar') | Out-Null

Copy-Item $mainExe (Join-Path $stageDir 'Melo.exe') -Force
Copy-Item $bundledNode (Join-Path $stageDir 'runtime\node.exe') -Force
Copy-Item $sidecarBundle (Join-Path $stageDir 'sidecar\index.cjs') -Force

# 6. Pack payload.zip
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
$payloadShaPath = Join-Path $root 'installer\src-tauri\payload.sha256'
$payloadHash = (Get-FileHash -Path $payloadZip -Algorithm SHA256).Hash.ToLower()
[System.IO.File]::WriteAllText($payloadShaPath, $payloadHash, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "payload.zip created: $zipMB MB (SHA256: $payloadHash)" -ForegroundColor Green

# 7. Build WinUI 3 Mica single-file installer
Write-Host "=== Compiling WinUI 3 Mica Installer ===" -ForegroundColor Cyan
Push-Location (Join-Path $root 'installer\src-tauri')
cargo build --release
if ($LASTEXITCODE -ne 0) { throw "Installer build failed." }
Pop-Location

$outDir = Join-Path $root 'dist-release'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$finalExe = Join-Path $outDir ("Melo-Setup-$version-x64.exe")
Copy-Item (Join-Path $root 'installer\src-tauri\target\release\melo-setup.exe') $finalExe -Force

# 8. Deploy clean self-contained installation to D:\Program Files\Melo
$appDir = 'D:\Program Files\Melo'
New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'runtime') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'sidecar') | Out-Null
Copy-Item $mainExe (Join-Path $appDir 'Melo.exe') -Force
Copy-Item $bundledNode (Join-Path $appDir 'runtime\node.exe') -Force
Copy-Item $sidecarBundle (Join-Path $appDir 'sidecar\index.cjs') -Force
Copy-Item (Join-Path $root 'src-tauri\icons\icon.ico') (Join-Path $appDir 'Melo.ico') -Force
# Clean obsolete legacy unbundled sidecar files if present
Remove-Item (Join-Path $appDir 'sidecar\node_modules') -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem (Join-Path $appDir 'sidecar') -Filter '*.mjs' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $appDir 'sidecar\package.json') -Force -ErrorAction SilentlyContinue

$ws = New-Object -ComObject WScript.Shell
$deskLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Melo.lnk'
$sc = $ws.CreateShortcut($deskLnk)
$sc.TargetPath = (Join-Path $appDir 'Melo.exe')
$sc.WorkingDirectory = $appDir
$sc.IconLocation = (Join-Path $appDir 'Melo.ico') + ',0'
$sc.Description = 'Melo'
$sc.Save()

# 9. Clean temporary / bloated build artifacts automatically
Write-Host "=== Cleaning temporary build artifacts ===" -ForegroundColor Cyan
Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $payloadZip -Force -ErrorAction SilentlyContinue
Remove-Item $payloadShaPath -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $root 'src-tauri\target\release\incremental') -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $root 'installer\src-tauri\target\release\incremental') -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem (Join-Path $root 'src-tauri\target\release') -Filter '*.pdb' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem (Join-Path $root 'installer\src-tauri\target\release') -Filter '*.pdb' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

$finalMB = [math]::Round((Get-Item $finalExe).Length / 1MB, 2)
$finalHash = (Get-FileHash -Path $finalExe -Algorithm SHA256).Hash.ToLower()
$nodeHash = (Get-FileHash -Path $bundledNode -Algorithm SHA256).Hash.ToLower()
$shaFile = "$finalExe.sha256"
[System.IO.File]::WriteAllText($shaFile, "$finalHash  Melo-Setup-$version-x64.exe`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Host "=== Done! Self-contained installer ready: $finalExe ($finalMB MB) ===" -ForegroundColor Green
Write-Host "Installer SHA256: $finalHash" -ForegroundColor Cyan
Write-Host "Bundled node.exe SHA256: $nodeHash" -ForegroundColor Cyan
