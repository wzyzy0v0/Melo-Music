param(
    [switch]$SkipMainBuild
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $pkg.version

Write-Host "=== Building Melo v$version (Inno Setup 6 + Portable ZIP) ===" -ForegroundColor Cyan

# 1. Locate Inno Setup 6 compiler (ISCC.exe)
$iscc = $null
$cmd = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
if ($cmd) {
    $iscc = $cmd.Source
} else {
    $candidates = @(
        $env:INNO_SETUP_ISCC,
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
        'C:\ProgramData\chocolatey\bin\ISCC.exe'
    ) | Where-Object { $_ -and (Test-Path $_) }
    $iscc = @($candidates) | Select-Object -First 1
}

if (-not $iscc) {
    throw "Inno Setup 6 (ISCC.exe) not found. Install it via: winget install -e --id JRSoftware.InnoSetup"
}
Write-Host "[Inno Setup] Using compiler: $iscc" -ForegroundColor Green

# Detect Inno Setup capabilities (6.7+ supports windows11 + dynamic dark + PNG)
$isccDir = Split-Path -Parent $iscc
$whatsNewPath = Join-Path $isccDir 'whatsnew.htm'
$useModernWin11 = $false
$useDynamicDark = $false
if (Test-Path $whatsNewPath) {
    $whatsNew = Get-Content $whatsNewPath -Raw -ErrorAction SilentlyContinue
    if ($whatsNew -match 'WizardImageFileDynamicDark') {
        $useDynamicDark = $true
    }
    if ($whatsNew -match 'windows11' -and $whatsNew -match 'hidebevels' -and $whatsNew -match 'Added support for \.png files') {
        $useModernWin11 = $true
    }
}
Write-Host "[Inno Setup] Mode: UseModernWin11=$useModernWin11 UseDynamicDark=$useDynamicDark" -ForegroundColor Cyan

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

# 4. Build main Melo binary (strictly sequential: frontend dist -> Rust embed)
$mainExe = Join-Path $root 'src-tauri\target\release\melo-music.exe'
if ($SkipMainBuild) {
    Write-Host "=== Skipping main app build (-SkipMainBuild) ===" -ForegroundColor Yellow
    if (!(Test-Path $mainExe)) { throw "Missing prebuilt main binary: $mainExe" }
} else {
    Write-Host "=== Building main Melo binary ===" -ForegroundColor Cyan
    Push-Location $root
    pnpm tauri build --no-bundle
    if ($LASTEXITCODE -ne 0) { throw "Main app build failed." }
    Pop-Location
    if (!(Test-Path $mainExe)) { throw "Missing main binary: $mainExe" }
}

# 5. Generate HD light/dark brand artwork for Inno Setup wizard
Write-Host "=== Generating Inno Setup brand artwork ===" -ForegroundColor Cyan
& (Join-Path $root 'scripts\generate-installer-art.ps1')
if ($LASTEXITCODE -ne 0) { throw "Installer artwork generation failed." }

# 6. Stage files for both Setup.exe and Portable .zip
$installerDir = Join-Path $root 'installer'
$stageDir = Join-Path $installerDir 'stage'
if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'runtime') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'sidecar') | Out-Null

Copy-Item $mainExe (Join-Path $stageDir 'Melo.exe') -Force
Copy-Item (Join-Path $root 'src-tauri\icons\icon.ico') (Join-Path $stageDir 'Melo.ico') -Force
Copy-Item $bundledNode (Join-Path $stageDir 'runtime\node.exe') -Force
Copy-Item $sidecarBundle (Join-Path $stageDir 'sidecar\index.cjs') -Force
Copy-Item $sidecarSecurityBundle (Join-Path $stageDir 'sidecar\security.mjs') -Force

# 7. Compile Inno Setup installer
$outDir = Join-Path $root 'dist-release'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$finalExe = Join-Path $outDir ("Melo-Setup-$version-x64.exe")
if (Test-Path $finalExe) { Remove-Item $finalExe -Force }

$issPath = Join-Path $installerDir 'melo.iss'
$isccArgs = @("/DMyAppVersion=$version")
if ($useModernWin11) {
    $isccArgs += '/DUseModernWin11=1'
} elseif ($useDynamicDark) {
    $isccArgs += '/DUseDynamicDark=1'
}
$isccArgs += $issPath

Write-Host "=== Compiling Setup.exe via Inno Setup 6 ===" -ForegroundColor Cyan
& $iscc @isccArgs
if ($LASTEXITCODE -ne 0) { throw "Inno Setup compilation failed." }
if (!(Test-Path $finalExe)) { throw "Expected installer missing: $finalExe" }

# 8. Build Portable .zip archive
Write-Host "=== Packaging Portable ZIP ===" -ForegroundColor Cyan
$portableStage = Join-Path $installerDir 'stage-portable'
if (Test-Path $portableStage) { Remove-Item $portableStage -Recurse -Force }
Copy-Item $stageDir $portableStage -Recurse -Force

$portableReadme = @"
Melo v$version 便携版 (Portable)
================================

1. 解压本压缩包到任意可写目录后，直接双击 Melo.exe 启动即可。
2. 已内置运行所需的 Node.js 环境，无需额外安装 Node.js。
3. 个人曲库、歌单与加密登录凭证保存在系统用户目录：%LOCALAPPDATA%\Melo
4. 如需彻底移除，直接删除本目录（若不再需要个人数据，可一并删除 %LOCALAPPDATA%\Melo）。
5. 项目主页与源码：https://github.com/wzyzy0v0/Melo-Music
"@
[System.IO.File]::WriteAllText((Join-Path $portableStage 'README-Portable.txt'), $portableReadme, (New-Object System.Text.UTF8Encoding($false)))

$finalZip = Join-Path $outDir ("Melo-Portable-$version-win-x64.zip")
if (Test-Path $finalZip) { Remove-Item $finalZip -Force }
Compress-Archive -Path (Join-Path $portableStage '*') -DestinationPath $finalZip -CompressionLevel Optimal
Remove-Item $portableStage -Recurse -Force -ErrorAction SilentlyContinue

# 9. Write combined SHA256SUMS.txt
$exeHash = (Get-FileHash -Path $finalExe -Algorithm SHA256).Hash.ToLowerInvariant()
$zipHash = (Get-FileHash -Path $finalZip -Algorithm SHA256).Hash.ToLowerInvariant()
$nodeHash = (Get-FileHash -Path $bundledNode -Algorithm SHA256).Hash.ToLowerInvariant()

$sums = @(
    "$exeHash  Melo-Setup-$version-x64.exe",
    "$zipHash  Melo-Portable-$version-win-x64.zip"
) -join "`n"
$sumsPath = Join-Path $outDir 'SHA256SUMS.txt'
[System.IO.File]::WriteAllText($sumsPath, "$sums`n", (New-Object System.Text.UTF8Encoding($false)))

# 10. Local dev convenience: sync updated app binaries to D:\Program Files\Melo (skip in CI)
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

# 11. Clean temporary staging artifacts
Write-Host "=== Cleaning temporary build artifacts ===" -ForegroundColor Cyan
Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
if (-not $SkipMainBuild) {
    Remove-Item (Join-Path $root 'src-tauri\target\release\incremental') -Recurse -Force -ErrorAction SilentlyContinue
    Get-ChildItem (Join-Path $root 'src-tauri\target\release') -Filter '*.pdb' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
}

$exeMB = [math]::Round((Get-Item $finalExe).Length / 1MB, 2)
$zipMB = [math]::Round((Get-Item $finalZip).Length / 1MB, 2)
Write-Host "=== Done! Artifacts ready ===" -ForegroundColor Green
Write-Host "Setup EXE   : $finalExe ($exeMB MB)  SHA256=$exeHash" -ForegroundColor Cyan
Write-Host "Portable ZIP: $finalZip ($zipMB MB)  SHA256=$zipHash" -ForegroundColor Cyan
Write-Host "Checksums   : $sumsPath" -ForegroundColor Cyan
Write-Host "Bundled node: SHA256=$nodeHash" -ForegroundColor Cyan
