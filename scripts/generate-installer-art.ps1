$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$logoPath = Join-Path $root 'src\assets\melo-logo.png'
$outDir = Join-Path $root 'installer\assets'

if (!(Test-Path $logoPath)) {
    throw "Logo not found: $logoPath"
}

New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$logo = [System.Drawing.Image]::FromFile($logoPath)

function New-RoundedRectPath {
    param(
        [float]$X, [float]$Y, [float]$W, [float]$H, [float]$R
    )
    $d = $R * 2
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($X, $Y, $d, $d, 180, 90)
    $path.AddArc($X + $W - $d, $Y, $d, $d, 270, 90)
    $path.AddArc($X + $W - $d, $Y + $H - $d, $d, $d, 0, 90)
    $path.AddArc($X, $Y + $H - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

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
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

    $rect = New-Object System.Drawing.Rectangle(0, 0, $Width, $Height)

    # Fluent Win11 soft multi-stop diagonal background
    if ($Dark) {
        $c1 = [System.Drawing.Color]::FromArgb(255, 16, 26, 44)
        $c2 = [System.Drawing.Color]::FromArgb(255, 11, 18, 30)
    } else {
        $c1 = [System.Drawing.Color]::FromArgb(255, 240, 247, 255)
        $c2 = [System.Drawing.Color]::FromArgb(255, 219, 234, 252)
    }
    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, $c1, $c2, 128)
    $g.FillRectangle($bgBrush, $rect)
    $bgBrush.Dispose()

    # Soft radial ambient glows (top-left & bottom-right)
    $glowSpecs = if ($Dark) {
        @(
            @{ CX = [float]($Width * 0.25); CY = [float]($Height * 0.22); R = [float]($Width * 1.15); Color = [System.Drawing.Color]::FromArgb(95, 38, 140, 240) },
            @{ CX = [float]($Width * 0.88); CY = [float]($Height * 0.78); R = [float]($Width * 0.95); Color = [System.Drawing.Color]::FromArgb(65, 86, 178, 255) }
        )
    } else {
        @(
            @{ CX = [float]($Width * 0.22); CY = [float]($Height * 0.20); R = [float]($Width * 1.10); Color = [System.Drawing.Color]::FromArgb(135, 255, 255, 255) },
            @{ CX = [float]($Width * 0.85); CY = [float]($Height * 0.80); R = [float]($Width * 0.95); Color = [System.Drawing.Color]::FromArgb(80, 110, 184, 255) }
        )
    }

    foreach ($gs in $glowSpecs) {
        $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
        $gp.AddEllipse($gs.CX - $gs.R, $gs.CY - $gs.R, $gs.R * 2, $gs.R * 2)
        $pgb = New-Object System.Drawing.Drawing2D.PathGradientBrush($gp)
        $pgb.CenterColor = $gs.Color
        $pgb.SurroundColors = @([System.Drawing.Color]::FromArgb(0, $gs.Color.R, $gs.Color.G, $gs.Color.B))
        $g.FillPath($pgb, $gp)
        $pgb.Dispose()
        $gp.Dispose()
    }

    # Subtle vertical hairline divider on right edge
    $dividerColor = if ($Dark) { [System.Drawing.Color]::FromArgb(40, 255, 255, 255) } else { [System.Drawing.Color]::FromArgb(30, 0, 60, 130) }
    $pen = New-Object System.Drawing.Pen($dividerColor, [float]([math]::Max(1, $Width / 328.0)))
    $g.DrawLine($pen, $Width - 1, 0, $Width - 1, $Height)
    $pen.Dispose()

    # Concentric minimal acoustic wave arcs (very delicate)
    $scale = $Width / 328.0
    $logoBox = [float](136 * $scale)
    $logoCardX = ($Width - $logoBox) / 2.0
    $logoCardY = [float](156 * $scale)
    $cx = $Width / 2.0
    $cy = $logoCardY + $logoBox / 2.0

    foreach ($ring in @(112, 148, 186)) {
        $rr = [float]($ring * $scale)
        $alpha = if ($Dark) { [int](36 - ($ring - 112) * 0.25) } else { [int](30 - ($ring - 112) * 0.20) }
        $rColor = if ($Dark) { [System.Drawing.Color]::FromArgb($alpha, 135, 200, 255) } else { [System.Drawing.Color]::FromArgb($alpha, 0, 103, 192) }
        $rPen = New-Object System.Drawing.Pen($rColor, [float](1.2 * $scale))
        $g.DrawEllipse($rPen, $cx - $rr, $cy - $rr, $rr * 2, $rr * 2)
        $rPen.Dispose()
    }

    # Frosted rounded glass tile behind logo
    $radius = [float](30 * $scale)
    # Soft drop shadow
    $shadowOffset = [float](12 * $scale)
    $shadowPath = New-RoundedRectPath ($logoCardX + 0) ($logoCardY + $shadowOffset * 0.55) $logoBox $logoBox $radius
    $shadowColor = if ($Dark) { [System.Drawing.Color]::FromArgb(72, 0, 0, 0) } else { [System.Drawing.Color]::FromArgb(30, 0, 65, 140) }
    $shadowBrush = New-Object System.Drawing.SolidBrush($shadowColor)
    $g.FillPath($shadowBrush, $shadowPath)
    $shadowBrush.Dispose()
    $shadowPath.Dispose()

    $tilePath = New-RoundedRectPath $logoCardX $logoCardY $logoBox $logoBox $radius
    $tileFill = if ($Dark) {
        [System.Drawing.Color]::FromArgb(228, 30, 44, 68)
    } else {
        [System.Drawing.Color]::FromArgb(245, 255, 255, 255)
    }
    $tileBrush = New-Object System.Drawing.SolidBrush($tileFill)
    $g.FillPath($tileBrush, $tilePath)
    $tileBrush.Dispose()

    $borderColor = if ($Dark) { [System.Drawing.Color]::FromArgb(70, 150, 205, 255) } else { [System.Drawing.Color]::FromArgb(200, 255, 255, 255) }
    $borderPen = New-Object System.Drawing.Pen($borderColor, [float]([math]::Max(1, 1.5 * $scale)))
    $g.DrawPath($borderPen, $tilePath)
    $borderPen.Dispose()
    $tilePath.Dispose()

    # Draw dual-tone Melo logo inside frosted tile
    $pad = [float](24 * $scale)
    $imgSize = $logoBox - $pad * 2
    $dstRect = New-Object System.Drawing.RectangleF(($logoCardX + $pad), ($logoCardY + $pad), $imgSize, $imgSize)
    if ($Dark) {
        # Gently lift brightness/blue tint on dark tile while preserving hue
        $cm = New-Object System.Drawing.Imaging.ColorMatrix
        $cm.Matrix00 = 1.25; $cm.Matrix11 = 1.22; $cm.Matrix22 = 1.15
        $cm.Matrix40 = 0.08; $cm.Matrix41 = 0.08; $cm.Matrix42 = 0.08
        $ia = New-Object System.Drawing.Imaging.ImageAttributes
        $ia.SetColorMatrix($cm)
        $g.DrawImage($logo, [System.Drawing.Rectangle]::Round($dstRect), 0, 0, $logo.Width, $logo.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
        $ia.Dispose()
    } else {
        $g.DrawImage($logo, $dstRect)
    }

    # Brand wordmark & minimal subtitle
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Near

    $titleFont = New-Object System.Drawing.Font('Microsoft YaHei UI', [float](26 * $scale), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $subFont = New-Object System.Drawing.Font('Microsoft YaHei UI', [float](13 * $scale), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)

    $titleColor = if ($Dark) { [System.Drawing.Color]::FromArgb(245, 248, 252, 255) } else { [System.Drawing.Color]::FromArgb(245, 16, 40, 74) }
    $subColor = if ($Dark) { [System.Drawing.Color]::FromArgb(185, 178, 206, 238) } else { [System.Drawing.Color]::FromArgb(190, 52, 86, 128) }

    $titleBrush = New-Object System.Drawing.SolidBrush($titleColor)
    $subBrush = New-Object System.Drawing.SolidBrush($subColor)

    $textY = $logoCardY + $logoBox + [float](28 * $scale)
    $g.DrawString('Melo', $titleFont, $titleBrush, (New-Object System.Drawing.RectangleF(0, $textY, $Width, 44 * $scale)), $sf)
    $g.DrawString('Windows 11 桌面音乐播放器', $subFont, $subBrush, (New-Object System.Drawing.RectangleF(0, ($textY + 42 * $scale), $Width, 30 * $scale)), $sf)

    # Bottom accent bar
    $pillW = [float](48 * $scale)
    $pillH = [float](4 * $scale)
    $pillX = ($Width - $pillW) / 2.0
    $pillY = $Height - [float](56 * $scale)
    $pillPath = New-RoundedRectPath $pillX $pillY $pillW $pillH ($pillH / 2.0)
    $pillBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.RectangleF($pillX, $pillY, $pillW, $pillH)),
        [System.Drawing.Color]::FromArgb(255, 0, 103, 192),
        [System.Drawing.Color]::FromArgb(255, 38, 140, 240),
        0
    )
    $g.FillPath($pillBrush, $pillPath)
    $pillBrush.Dispose()
    $pillPath.Dispose()

    $titleFont.Dispose(); $subFont.Dispose(); $titleBrush.Dispose(); $subBrush.Dispose(); $sf.Dispose()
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

    # Match Inno 6.7 windows11 header background so PNG blends cleanly
    $bg = if ($Format -eq [System.Drawing.Imaging.ImageFormat]::Png) {
        [System.Drawing.Color]::Transparent
    } elseif ($Dark) {
        [System.Drawing.Color]::FromArgb(255, 32, 32, 32)
    } else {
        [System.Drawing.Color]::FromArgb(255, 255, 255, 255)
    }
    $g.Clear($bg)

    $pad = [float]($Size * 0.08)
    $dstRect = New-Object System.Drawing.RectangleF($pad, $pad, ($Size - $pad * 2), ($Size - $pad * 2))
    if ($Dark) {
        $cm = New-Object System.Drawing.Imaging.ColorMatrix
        $cm.Matrix00 = 1.25; $cm.Matrix11 = 1.22; $cm.Matrix22 = 1.15
        $cm.Matrix40 = 0.08; $cm.Matrix41 = 0.08; $cm.Matrix42 = 0.08
        $ia = New-Object System.Drawing.Imaging.ImageAttributes
        $ia.SetColorMatrix($cm)
        $g.DrawImage($logo, [System.Drawing.Rectangle]::Round($dstRect), 0, 0, $logo.Width, $logo.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
        $ia.Dispose()
    } else {
        $g.DrawImage($logo, $dstRect)
    }
    $g.Dispose()

    $outPath = Join-Path $outDir $FileName
    $bmp.Save($outPath, $Format)
    $bmp.Dispose()
}

# HD PNG assets for Inno Setup 6.6+/6.7+ (crisp alpha transparency & DPI scaling)
Save-SideImage -FileName 'wizard-side-light.png'     -Width 328 -Height 628 -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Png)
Save-SideImage -FileName 'wizard-side-dark.png'      -Width 328 -Height 628 -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Png)
Save-SmallImage -FileName 'wizard-small-light.png'   -Size 110  -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Png)
Save-SmallImage -FileName 'wizard-small-dark.png'    -Size 110  -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Png)

# Standard BMP fallback assets (200% + 100%)
Save-SideImage -FileName 'wizard-side-light.bmp'     -Width 164 -Height 314 -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SideImage -FileName 'wizard-side-light-200.bmp' -Width 328 -Height 628 -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SideImage -FileName 'wizard-side-dark.bmp'      -Width 164 -Height 314 -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SideImage -FileName 'wizard-side-dark-200.bmp'  -Width 328 -Height 628 -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SmallImage -FileName 'wizard-small-light.bmp'   -Size 55   -Dark $false -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
Save-SmallImage -FileName 'wizard-small-dark.bmp'    -Size 55   -Dark $true  -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)

$logo.Dispose()
Write-Host "Generated installer artwork in $outDir" -ForegroundColor Green
Get-ChildItem -Path $outDir | Select-Object Name, Length
