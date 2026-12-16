$ErrorActionPreference = "Stop"
$fxc = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\fxc.exe" | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
if (-not $fxc) { throw "未找到 Windows SDK fxc.exe。" }
$inc = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\Include\*\um" | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
$outDir = Join-Path $PSScriptRoot "..\Assets\Shaders"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
& $fxc /O3 /T ps_4_0_level_9_3 /E main /D D2D_FULL_SHADER /D D2D_ENTRY=main /I $inc /Fo (Join-Path $outDir "MeloFluidBackground.cso") (Join-Path $PSScriptRoot "MeloFluidBackground.hlsl")
Write-Host "Win2D 流光着色器编译成功!" -ForegroundColor Green
