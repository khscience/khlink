# No screen capture. Draw a synthetic editor and feed the production encoders.
$ErrorActionPreference = 'Stop'
& "$PSScriptRoot\..\..\scripts\skydive-share.ps1" -CompileOnly
$bitmap = [Drawing.Bitmap]::new(1920,1080)
$g = [Drawing.Graphics]::FromImage($bitmap)
$font = [Drawing.Font]::new('Consolas', 21.0, [Drawing.GraphicsUnit]::Pixel)
try {
    foreach ($scene in @('static', 'caret', 'typing', 'scroll', 'redraw')) {
        $enc = [KhLink.SkydiveShare+PreviewEncoder]::new()
        $interval = if ($scene -eq 'static') { 500 } else { 250 }
        $lastFull = -30000
        for ($t=0; $t -lt 30000; $t+=$interval) {
            $i = [int]($t / $interval)
            if ($i -eq 0 -or $scene -in @('scroll', 'redraw')) {
                $g.Clear([Drawing.Color]::White)
                $g.FillRectangle([Drawing.Brushes]::WhiteSmoke,0,0,320,1080)
                if ($scene -eq 'redraw' -and $i % 2) {
                    $g.Clear([Drawing.Color]::LightSteelBlue)
                }
                for ($j=0; $j -lt 32; $j++) {
                    $g.DrawString(('  source / part{0:D2}.js' -f $j),$font,[Drawing.Brushes]::SlateGray,8,16+33*$j)
                    $n = $j + $i
                    $line = '{0,4}     const item{1} = await client.loadPage({2}, options).then(formatResult);   // Batch {3}' -f ($n+1),($n%13),($n*21367%10000),($n%17)
                    $g.DrawString($line,$font,[Drawing.Brushes]::MidnightBlue,340,16+33*$j)
                }
            }
            if ($scene -in @('caret','typing')) {
                $g.FillRectangle([Drawing.Brushes]::White,340,505,1480,40)
                if ($scene -eq 'typing') {
                    $g.DrawString(('> Generating report ... {0:D3} / 120' -f ($i+1)),$font,[Drawing.Brushes]::Teal,392,511)
                } elseif ($i % 4 -lt 2) {
                    $g.FillRectangle([Drawing.Brushes]::Navy,392,511,3,26)
                }
            }
            $old = [KhLink.SkydiveShare]::EncodePreview($bitmap)
            $new = $enc.Encode($bitmap, $true, ($t - $lastFull -lt 30000))
            if (!$new.unchanged -and !$new.patch) { $lastFull = $t }
            [Console]::WriteLine((@{ scene=$scene; t=$t; old=$old; updated=$new } | ConvertTo-Json -Depth 5 -Compress))
        }
    }
} finally { $g.Dispose(); $font.Dispose(); $bitmap.Dispose() }
