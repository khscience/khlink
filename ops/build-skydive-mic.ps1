# Run during the Windows build, never from the permission prompt.
param([string]$OutputDirectory = "$PSScriptRoot\..\fengzhu-connect\scripts")
$ErrorActionPreference='Stop'
$src=Join-Path $PSScriptRoot '..\fengzhu-connect\scripts'
$fx=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$wpf=Join-Path $fx WPF
# The installed helper is compared by digest, so unchanged inputs must produce
# identical bytes or every update would ask Windows for consent again. Framework csc embeds a different MVID on every invocation.
$sdk=& dotnet --list-sdks | Select-Object -Last 1
if ($sdk -notmatch '^([^\s]+) \[(.+)\]$') {throw 'The Skydive helper build needs the .NET SDK (Roslyn).'}
$compiler=Join-Path $Matches[2] ($Matches[1]+'\Roslyn\bincore\csc.dll')
if (!(Test-Path -LiteralPath $compiler)) {throw 'Roslyn compiler not found'}
$dir=(Resolve-Path -LiteralPath $OutputDirectory).Path
$target=Join-Path $dir 'khLink-SkydiveMic.exe'
$inputFile=Join-Path ([IO.Path]::GetTempPath()) ("khlink-mic-"+[guid]::NewGuid().ToString('N')+".cs")
$icon=(Resolve-Path (Join-Path $PSScriptRoot '..\kh-link-desktop\src-tauri\icons\icon.ico')).Path
$launcher=Join-Path ([IO.Path]::GetTempPath()) ("khlink-mic-start-"+[guid]::NewGuid().ToString('N'))
try {
    New-Item -ItemType Directory -Path $launcher | Out-Null
    # The output name ends up in the binary, keep it fixed.
    $start=Join-Path $launcher 'start.exe'
    & rustc --edition 2024 --crate-name khlink_mic_start -C opt-level=s -C panic=abort -C strip=symbols -C target-feature=+crt-static -C link-arg=/Brepro -o $start (Join-Path $PSScriptRoot 'skydive-mic\launch.rs')
    if($LASTEXITCODE){throw 'Failed to build the microphone helper launcher'}
    $parts='SkydiveMicHost.cs','SkydiveMic.cs','SkydiveTrust.cs','SkydiveAudio.cs'
    $source=(($parts|ForEach-Object {Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $src $_)}) -join [Environment]::NewLine).Replace([Environment]::NewLine,[string][char]10)
    [IO.File]::WriteAllText($inputFile,$source,[Text.UTF8Encoding]::new($true))
    $refs=@('mscorlib','System','System.Core','System.Management','System.Web.Extensions','System.Windows.Forms','System.Drawing') |
        ForEach-Object {"/r:$fx\$_.dll"}
    & dotnet $compiler /nologo /noconfig /nostdlib+ /deterministic+ /platform:x64 /target:winexe /optimize+ /define:KHLINK_MIC "/out:$target" "/resource:$start,launch.exe" "/win32icon:$icon" "/resource:$icon,tray.ico" $refs "/r:$wpf\UIAutomationClient.dll" "/r:$wpf\UIAutomationTypes.dll" "/r:$wpf\WindowsBase.dll" $inputFile
    if($LASTEXITCODE){throw "Failed to build the microphone helper"}
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -STA -File (Join-Path $src 'skydive-share.ps1') -CompileOnly -BuildShareDirectory $dir
    if($LASTEXITCODE){throw "Failed to precompile the Skydive share panel"}
    Get-FileHash -LiteralPath $target
} finally {
    if(Test-Path -LiteralPath $inputFile) {Remove-Item -LiteralPath $inputFile}
    if(Test-Path -LiteralPath $launcher) {Remove-Item -Recurse -LiteralPath $launcher}
}
