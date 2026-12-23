# Only a throwaway copy. No real grant, screen capture, helper or microphone.
$ErrorActionPreference='Stop'
$base=Join-Path ([IO.Path]::GetTempPath()) ('khlink-panel-'+[guid]::NewGuid().ToString('N'))
$dir=New-Item -Type Directory -Path $base
$script=Join-Path $base 'skydive-share.ps1'
$dll=Join-Path $base 'khLink-SkydiveShare.dll'
$probe=Join-Path $base 'test-load.ps1'
$exe=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
function Confirm-PanelLoad($kind,$note) {
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $answer=& $exe -STA -NoProfile -NonInteractive -File $probe
    if ($LASTEXITCODE -or $answer -ne $kind) {throw "$note - expected $kind, got $answer"}
    "PASS $note $($timer.ElapsedMilliseconds) ms"
}
try {
    foreach ($name in 'skydive-share.ps1','SkydiveShare.cs','SkydiveMic.cs','SkydivePanel.cs','SkydiveTrust.cs','SkydiveAudio.cs') {
        Copy-Item -LiteralPath "$PSScriptRoot\..\..\scripts\$name" -Destination $base
    }
    [IO.File]::WriteAllText($probe, @'
$ErrorActionPreference='Stop'
. "$PSScriptRoot\skydive-share.ps1" -CompileOnly
if($loaded -and [KhLink.SkydiveShare].Assembly -eq $panelAssembly) {'cache'}
elseif([KhLink.SkydiveTrust]::Eligible('a'*64)) {'source'}
'@)
    & $exe -STA -NoProfile -NonInteractive -File $script -CompileOnly -BuildShareDirectory $base
    if($LASTEXITCODE) {throw 'panel build failed'}
    Confirm-PanelLoad cache 'compiled panel'
    $bytes=[IO.File]::ReadAllBytes($dll)
    [IO.File]::WriteAllBytes($dll,[byte[]]@(0,1))
    Confirm-PanelLoad source 'damaged panel ignored'
    [IO.File]::WriteAllBytes($dll,$bytes)
    [IO.File]::AppendAllText((Join-Path $base 'SkydivePanel.cs'),'// fixture')
    Confirm-PanelLoad source 'old panel ignored after source change'
}finally {
    foreach ($item in $dir.GetFiles()) { $item.Delete() }
    $dir.Delete()
}
