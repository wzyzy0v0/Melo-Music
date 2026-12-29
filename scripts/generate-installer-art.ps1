$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$logoPath = Join-Path $root 'src\assets\melo-logo.png'
$pkgPath = Join-Path $root 'package.json'
$outDir = Join-Path $root 'installer\assets'

if (!(Test-Path $logoPath)) {
    throw "Logo not found: $logoPath"
}

$version = '2.0.0'
if (Test-Path $pkgPath) {
    $pkg = Get-Content $pkgPath -Raw | ConvertFrom-Json
    if ($pkg.version) { $version = [string]$pkg.version }
}
$verParts = $version.Split('.')
$displayVer = if ($verParts.Length -ge 2) { "$($verParts[0]).$($verParts[1])" } else { $version }

New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$srcBytes = [System.IO.File]::ReadAllBytes($logoPath)
$srcStream = New-Object System.IO.MemoryStream(,$srcBytes)
$logo = [System.Drawing.Bitmap]::new($srcStream)

# Measure luminance range of opaque pixels for lossless neutral recoloring
$minL = 1.0; $maxL = 0.0
for ($y = 0; $y -lt $logo.Height; $y++) {
    for ($x = 0; $x -lt $logo.Width; $x++) {
        $px = $logo.GetPixel($x, $y)
        if ($px.A -gt 200) {
            $l = (0.299 * $px.R + 0.587 * $px.G + 0.114 * $px.B) / 255.0
            if ($l -lt $minL) { $minL = $l }
            if ($l -gt $maxL) { $maxL = $l }
        }
    }
}
$lumSpan = [math]::Max(0.05, $maxL - $minL)

function New-RecoloredLogo {
    param(
        [System.Drawing.Bitmap]$SrcBmp,
        [System.Drawing.Color]$C1,
        [System.Drawing.Color]$C2
    )
    $dst = [System.Drawing.Bitmap]::new($SrcBmp.Width, $SrcBmp.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    for ($y = 0; $y -lt $SrcBmp.Height; $y++) {
        for ($x = 0; $x -lt $SrcBmp.Width; $x++) {
            $c = $SrcBmp.GetPixel($x, $y)
            if ($c.A -eq 0) { continue }
            $l = (0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B) / 255.0
            $t = ($l - $minL) / $lumSpan
            if ($t -lt 0) { $t = 0 } elseif ($t -gt 1) { $t = 1 }
            $r = [int]([math]::Round($C1.R + ($C2.R - $C1.R) * $t))
            $g = [int]([math]::Round($C1.G + ($C2.G - $C1.G) * $t))
            $b = [int]([math]::Round($C1.B + ($C2.B - $C1.B) * $t))
            $dst.SetPixel($x, $y, [System.Drawing.Color]::FromArgb($c.A, $r, $g, $b))
        }
    }
    return $dst
}

$logoLight = New-RecoloredLogo $logo `
    ([System.Drawing.Color]::FromArgb(255, 51, 68, 92)) `
    ([System.Drawing.Color]::FromArgb(255, 134, 155, 184))

$logoDark = New-RecoloredLogo $logo `
    ([System.Drawing.Color]::FromArgb(255, 244, 246, 250)) `
    ([System.Drawing.Color]::FromArgb(255, 154, 164, 182))

function Save-SideImage {
    param(
        [string]$FileName,
        [int]$Width,
        [int]$Height,
        [bool]$Dark,
        [System.Drawing.Imaging.ImageFormat]$Format
    )
    $bmp = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

    # Ultra-clean subtle vertical gradient backdrop (zero imagery, zero clutter)
    $rect = New-Object System.Drawing.Rectangle(0, 0, $Width, $Height)
    if ($Dark) {
        $c1 = [System.Drawing.Color]::FromArgb(255, 26, 28, 33)  # #1A1C21
        $c2 = [System.Drawing.Color]::FromArgb(255, 19, 21, 25)  # #131519
    } else {
        $c1 = [System.Drawing.Color]::FromArgb(255, 246, 247, 249) # #F6F7F9
        $c2 = [System.Drawing.Color]::FromArgb(255, 238, 240, 244) # #EEF0F4
    }
    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, $c1, $c2, 90)
    $g.FillRectangle($bgBrush, $rect)
    $bgBrush.Dispose()

    # 1px hairline divider on right edge
    $scale = $Width / 328.0
    $divW = [float]([math]::Max(1.0, 1.0 * $scale))
    $divColor = if ($Dark) { [System.Drawing.Color]::FromArgb(18, 255, 255, 255) } else { [System.Drawing.Color]::FromArgb(15, 0, 0, 0) }
    $divPen = New-Object System.Drawing.Pen($divColor, $divW)
    $divX = [float]($Width - $divW * 0.5)
    $g.DrawLine($divPen, $divX, 0, $divX, $Height)
    $divPen.Dispose()

    # Foreground: only 3 elements, centered with generous breathing space
    $logoSize = [float](92 * $scale)
    $lx = [float](($Width - $logoSize) / 2.0)
    $ly = [float](205 * $scale)

    $markImg = if ($Dark) { $logoDark } else { $logoLight }
    $markRect = New-Object System.Drawing.RectangleF($lx, $ly, $logoSize, $logoSize)
    $g.DrawImage($markImg, $markRect)

    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Near

    $brandFont = New-Object System.Drawing.Font('Segoe UI', ([float](26 * $scale)), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $verFont   = New-Object System.Drawing.Font('Segoe UI', ([float](12.5 * $scale)), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)

    $brandColor = if ($Dark) { [System.Drawing.Color]::FromArgb(245, 246, 248, 252) } else { [System.Drawing.Color]::FromArgb(242, 34, 39, 48) }
    $verColor   = if ($Dark) { [System.Drawing.Color]::FromArgb(148, 184, 192, 208) } else { [System.Drawing.Color]::FromArgb(152, 86, 94, 108) }

    $brandBrush = New-Object System.Drawing.SolidBrush($brandColor)
    $verBrush   = New-Object System.Drawing.SolidBrush($verColor)

    $brandY = [float]($ly + $logoSize + 18 * $scale)
    $brandH = [float](38 * $scale)
    $verY   = [float]($brandY + 38 * $scale)
    $verH   = [float](22 * $scale)

    $g.DrawString('Melo', $brandFont, $brandBrush, (New-Object System.Drawing.RectangleF(0, $brandY, $Width, $brandH)), $sf)
    $g.DrawString($displayVer, $verFont, $verBrush, (New-Object System.Drawing.RectangleF(0, $verY, $Width, $verH)), $sf)

    $brandFont.Dispose(); $verFont.Dispose()
    $brandBrush.Dispose(); $verBrush.Dispose()
    $sf.Dispose()
    $g.Dispose()

    $outPath = Join-Path $outDir $FileName
    $bmp.Save($outPath, $Format)
    $bmp.Dispose()
}

function Save-SmallImage {
    param(
        [string]$FileName,
        [int]$Size,
        [bool]$Dark,
        [System.Drawing.Imaging.ImageFormat]$Format
    )
    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

    $bg = if ($Format -eq [System.Drawing.Imaging.ImageFormat]::Png) {
        [System.Drawing.Color]::Transparent
    } elseif ($Dark) {
        [System.Drawing.Color]::FromArgb(255, 32, 32, 32)
    } else {
        [System.Drawing.Color]::FromArgb(255, 255, 255, 255)
    }
    $g.Clear($bg)

    $pad = [float]($Size * 0.10)
    $inner = [float]($Size - $pad * 2)
    $dstRect = New-Object System.Drawing.RectangleF($pad, $pad, $inner, $inner)
    $markImg = if ($Dark) { $logoDark } else { $logoLight }
    $g.DrawImage($markImg, $dstRect)
    $g.Dispose()

    $outPath = Join-Path $outDir $FileName
    $bmp.Save($outPath, $Format)
    $bmp.Dispose()
}

# 3x HD PNG assets for Inno Setup 6.7+
Save-SideImage -FileName 'wizard-side-light.png'     -Width 492 -Height 942 -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Png)
Save-SideImage -FileName 'wizard-side-dark.png'      -Width 492 -Height 942 -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Png)
Save-SmallImage -FileName 'wizard-small-light.png'   -Size 165  -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Png)
Save-SmallImage -FileName 'wizard-small-dark.png'    -Size 165  -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Png)

# Standard BMP fallback assets (200% + 100%)
Save-SideImage -FileName 'wizard-side-light.bmp'     -Width 164 -Height 314 -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SideImage -FileName 'wizard-side-light-200.bmp' -Width 328 -Height 628 -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SideImage -FileName 'wizard-side-dark.bmp'      -Width 164 -Height 314 -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SideImage -FileName 'wizard-side-dark-200.bmp'  -Width 328 -Height 628 -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SmallImage -FileName 'wizard-small-light.bmp'   -Size 55   -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SmallImage -FileName 'wizard-small-dark.bmp'    -Size 55   -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)

$logoLight.Dispose(); $logoDark.Dispose(); $logo.Dispose(); $srcStream.Dispose()
Write-Host "Generated pure minimalist Melo $displayVer installer artwork in $outDir" -ForegroundColor Green
Get-ChildItem -Path $outDir | Select-Object Name, Length
