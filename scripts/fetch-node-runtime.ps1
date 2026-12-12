$ErrorActionPreference = 'Stop'

# Locked official Node.js LTS binary (upgrade here only)
$NODE_VERSION = 'v22.24.0'
$NODE_EXE_SHA256 = 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825'

$root = Split-Path -Parent $PSScriptRoot
$binDir = Join-Path $root 'src-tauri\binaries'
$target = Join-Path $binDir 'node-x86_64-pc-windows-msvc.exe'

New-Item -ItemType Directory -Force -Path $binDir | Out-Null

function Test-NodeBinary {
    param([string]$Path)
    if (!(Test-Path $Path)) { return $false }
    $hash = (Get-FileHash -Path $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne $NODE_EXE_SHA256) {
        Write-Warning "Node binary SHA256 mismatch: expected $NODE_EXE_SHA256, got $hash"
        return $false
    }
    $ver = (& $Path -v 2>$null).Trim()
    if ($ver -ne $NODE_VERSION) {
        Write-Warning "Node binary version mismatch: expected $NODE_VERSION, got $ver"
        return $false
    }
    return $true
}

if (Test-NodeBinary -Path $target) {
    Write-Host "[Node Runtime] Verified $NODE_VERSION ($target)" -ForegroundColor Green
    exit 0
}

$urls = @(
    "https://npmmirror.com/mirrors/node/$NODE_VERSION/win-x64/node.exe",
    "https://nodejs.org/dist/$NODE_VERSION/win-x64/node.exe"
)

$tmp = "$target.download"
$downloaded = $false
foreach ($u in $urls) {
    try {
        Write-Host "[Node Runtime] Downloading $NODE_VERSION from $u ..." -ForegroundColor Cyan
        $params = @{ Uri = $u; OutFile = $tmp; UseBasicParsing = $true }
        if ($env:HTTPS_PROXY) { $params.Proxy = $env:HTTPS_PROXY }
        Invoke-WebRequest @params
        if (Test-Path $tmp) {
            $downloaded = $true
            break
        }
    } catch {
        Write-Warning "Download failed from $u : $($_.Exception.Message)"
    }
}

if (!$downloaded) {
    throw "Failed to download official Node.js $NODE_VERSION win-x64/node.exe"
}

$actualHash = (Get-FileHash -Path $tmp -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualHash -ne $NODE_EXE_SHA256) {
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    throw "SHA256 verification failed! Expected $NODE_EXE_SHA256, got $actualHash"
}

Move-Item -Path $tmp -Destination $target -Force

if (!(Test-NodeBinary -Path $target)) {
    throw "Node binary verification failed after download."
}

$mb = [math]::Round((Get-Item $target).Length / 1MB, 2)
Write-Host "[Node Runtime] Ready: $target ($NODE_VERSION, $mb MB, SHA256 OK)" -ForegroundColor Green
