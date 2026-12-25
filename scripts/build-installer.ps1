$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $pkg.version
$dropkitVersion = 'v0.1.1'

Write-Host "=== Building Melo v$version with DropKit (Self-Contained, Zero System Node) ===" -ForegroundColor Cyan

# 1. Resolve DropKit toolchain (dropkit.exe + dropkit-stub.exe + ui/)
$dropkitDir = $null
$candidates = @(
    @(
        $env:DROPKIT_DIR,
        (Join-Path $root 'tools\dropkit'),
        'C:\Users\wzy\Downloads\Programs\DropKit-Builder'
    ) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'dropkit.exe')) -and (Test-Path (Join-Path $_ 'dropkit-stub.exe')) }
)

if ($candidates.Count -gt 0) {
    $dropkitDir = $candidates[0]
    Write-Host "[DropKit] Using local toolchain: $dropkitDir" -ForegroundColor Green
} else {
    $dropkitDir = Join-Path $root 'tools\dropkit'
    New-Item -ItemType Directory -Force -Path $dropkitDir | Out-Null
    $zipUrl = "https://github.com/wzyzy0v0/DropKit/releases/download/$dropkitVersion/DropKit-Builder-$dropkitVersion-win-x64.zip"
    $zipTmp = Join-Path $root "tools\DropKit-Builder-$dropkitVersion-win-x64.zip"
    Write-Host "[DropKit] Downloading $zipUrl ..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri $zipUrl -OutFile $zipTmp -UseBasicParsing
    Expand-Archive -Path $zipTmp -DestinationPath $dropkitDir -Force
    Remove-Item $zipTmp -Force -ErrorAction SilentlyContinue
    Write-Host "[DropKit] Extracted to $dropkitDir" -ForegroundColor Green
}

$dropkitCli = Join-Path $dropkitDir 'dropkit.exe'
$dropkitStub = Join-Path $dropkitDir 'dropkit-stub.exe'
$dropkitUiDir = Join-Path $dropkitDir 'ui'

# 2. Ensure verified portable Node.js LTS runtime is present
Write-Host "=== Verifying bundled Node.js LTS runtime ===" -ForegroundColor Cyan
& (Join-Path $root 'scripts\fetch-node-runtime.ps1')
if ($LASTEXITCODE -ne 0) { throw "Node runtime fetch/verification failed." }

$bundledNode = Join-Path $root 'src-tauri\binaries\node-x86_64-pc-windows-msvc.exe'
if (!(Test-Path $bundledNode)) { throw "Missing verified Node binary: $bundledNode" }

# 3. Bundle sidecar into single CJS file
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
$sidecarSecurityBundle = Join-Path $root 'sidecar-dist\security.mjs'
if (!(Test-Path $sidecarSecurityBundle)) { throw "Missing sidecar security bundle: $sidecarSecurityBundle" }

# 4. Build main Melo binary (with latest frontend + Rust backend)
Write-Host "=== Building main Melo binary ===" -ForegroundColor Cyan
Push-Location $root
pnpm tauri build --no-bundle
if ($LASTEXITCODE -ne 0) { throw "Main app build failed." }
Pop-Location

$mainExe = Join-Path $root 'src-tauri\target\release\melo-music.exe'
if (!(Test-Path $mainExe)) { throw "Missing main binary: $mainExe" }

# 5. Stage files for DropKit
$dropkitCfgDir = Join-Path $root 'dropkit'
$stageDir = Join-Path $dropkitCfgDir 'stage'
if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'runtime') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'sidecar') | Out-Null

Copy-Item $mainExe (Join-Path $stageDir 'Melo.exe') -Force
Copy-Item $bundledNode (Join-Path $stageDir 'runtime\node.exe') -Force
Copy-Item $sidecarBundle (Join-Path $stageDir 'sidecar\index.cjs') -Force
Copy-Item $sidecarSecurityBundle (Join-Path $stageDir 'sidecar\security.mjs') -Force
Copy-Item (Join-Path $root 'src-tauri\icons\icon.ico') (Join-Path $dropkitCfgDir 'melo.ico') -Force

# Sync version in dropkit/installer.toml
$tomlPath = Join-Path $dropkitCfgDir 'installer.toml'
$tomlRaw = Get-Content $tomlPath -Raw -Encoding UTF8
$tomlUpdated = [regex]::Replace($tomlRaw, '(?m)^version\s*=\s*"[^"]+"', "version = `"$version`"")
[System.IO.File]::WriteAllText($tomlPath, $tomlUpdated, (New-Object System.Text.UTF8Encoding($false)))

# 6. Validate and build single-file Setup.exe with DropKit
Write-Host "=== Validating DropKit config ===" -ForegroundColor Cyan
& $dropkitCli validate $tomlPath
if ($LASTEXITCODE -ne 0) { throw "DropKit config validation failed." }

$outDir = Join-Path $root 'dist-release'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$finalExe = Join-Path $outDir ("Melo-Setup-$version-x64.exe")
if (Test-Path $finalExe) { Remove-Item $finalExe -Force }

Write-Host "=== Packaging Setup.exe via DropKit ===" -ForegroundColor Cyan
$buildArgs = @('build', $tomlPath, '--stub', $dropkitStub, '--out', $finalExe, '--no-sign')
if (Test-Path (Join-Path $dropkitUiDir 'DropKit.UI.exe')) {
    $buildArgs += @('--ui-dir', $dropkitUiDir)
}
& $dropkitCli @buildArgs
if ($LASTEXITCODE -ne 0) { throw "DropKit build failed." }

Write-Host "=== Inspecting built installer ===" -ForegroundColor Cyan
& $dropkitCli inspect $finalExe

# 7. Local dev convenience: sync to D:\Program Files\Melo when running locally (skip in CI)
if (-not $env:GITHUB_ACTIONS -and (Test-Path 'D:\Program Files\Melo')) {
    $appDir = 'D:\Program Files\Melo'
    Get-Process -Name 'melo-music','Melo' -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Milliseconds 500
    New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'runtime') | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'sidecar') | Out-Null
    Copy-Item $mainExe (Join-Path $appDir 'Melo.exe') -Force
    Copy-Item $bundledNode (Join-Path $appDir 'runtime\node.exe') -Force
    Copy-Item $sidecarBundle (Join-Path $appDir 'sidecar\index.cjs') -Force
    Copy-Item $sidecarSecurityBundle (Join-Path $appDir 'sidecar\security.mjs') -Force
    Copy-Item (Join-Path $root 'src-tauri\icons\icon.ico') (Join-Path $appDir 'Melo.ico') -Force
}

# 8. Clean temporary build staging artifacts
Write-Host "=== Cleaning temporary build artifacts ===" -ForegroundColor Cyan
Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $root 'src-tauri\target\release\incremental') -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem (Join-Path $root 'src-tauri\target\release') -Filter '*.pdb' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

$finalMB = [math]::Round((Get-Item $finalExe).Length / 1MB, 2)
$finalHash = (Get-FileHash -Path $finalExe -Algorithm SHA256).Hash.ToLower()
$nodeHash = (Get-FileHash -Path $bundledNode -Algorithm SHA256).Hash.ToLower()
$shaFile = "$finalExe.sha256"
[System.IO.File]::WriteAllText($shaFile, "$finalHash  Melo-Setup-$version-x64.exe`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Host "=== Done! DropKit installer ready: $finalExe ($finalMB MB) ===" -ForegroundColor Green
Write-Host "Installer SHA256: $finalHash" -ForegroundColor Cyan
Write-Host "Bundled node.exe SHA256: $nodeHash" -ForegroundColor Cyan
