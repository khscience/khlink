# Private stdio only. No remote strings are passed to PowerShell as code.
param([switch]$CompileOnly, [switch]$ProbeOnly, [switch]$ManageTrust, [switch]$MicStartup, [switch]$RemoveMic,
    [string]$BuildShareDirectory,
    [ValidatePattern('^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$')][string]$SelectedGrant)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$wpf = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'WPF'
$refs = @('System','System.Core','System.Drawing','System.Windows.Forms','System.Web.Extensions',
    "$wpf\UIAutomationClient.dll","$wpf\UIAutomationTypes.dll","$wpf\WindowsBase.dll")
$parts='SkydiveShare.cs','SkydiveMic.cs','SkydivePanel.cs','SkydiveTrust.cs','SkydiveAudio.cs'
$source=($parts | ForEach-Object { [IO.File]::ReadAllText("$PSScriptRoot\$_") }) -join "`n"
# The connector starts a fresh process on each connection. Use the packaged
# panel only if the exact sources AND its bytes match the build's stamp.
function Get-PanelDigest([byte[]]$Bytes) {
    $hash=[Security.Cryptography.SHA256]::Create()
    try { [Convert]::ToBase64String($hash.ComputeHash($Bytes)) }
    finally { $hash.Dispose() }
}
$sourceHash=Get-PanelDigest ([Text.Encoding]::UTF8.GetBytes($source.Replace("`r`n","`n")))
$name='khLink-SkydiveShare.dll'
if ($BuildShareDirectory) {
    if (!$CompileOnly -or $ManageTrust -or $MicStartup -or $RemoveMic -or $ProbeOnly) {throw 'Build mode requires CompileOnly'}
    $out=Join-Path (Resolve-Path -LiteralPath $BuildShareDirectory).Path $name
    $tmp=$out+'.'+[guid]::NewGuid().ToString('N')+'.dll'
    try {
        Add-Type -ReferencedAssemblies $refs -TypeDefinition $source -OutputAssembly $tmp
        $built=[IO.File]::ReadAllBytes($tmp)
        [IO.File]::WriteAllBytes($out,$built)
        [IO.File]::WriteAllText("$out.sha256",$sourceHash+' '+(Get-PanelDigest $built))
    } finally {
        if ([IO.File]::Exists($tmp)) {[IO.File]::Delete($tmp)}
    }
    return
}
$dll="$PSScriptRoot\$name"
$loaded=$false
if ([IO.File]::Exists($dll) -and [IO.File]::Exists("$dll.sha256")) {
    try {
        $stamp=[IO.File]::ReadAllText("$dll.sha256")
        $bytes=[IO.File]::ReadAllBytes($dll)
        if ($stamp -ceq ($sourceHash+' '+(Get-PanelDigest $bytes))) {
            $panelAssembly=[Reflection.Assembly]::Load($bytes)
            $loaded=$null -ne $panelAssembly.GetType('KhLink.SkydiveShare')
        }
    } catch { $loaded=$false }
}
if (!$loaded) { Add-Type -ReferencedAssemblies $refs -TypeDefinition $source }
if ($MicStartup) {
    $hostPath=Join-Path $PSScriptRoot 'khLink-SkydiveMic.exe'
    $result=[KhLink.SkydiveTrust]::OnDesktopStart($hostPath)
    if ($result -eq 'changed' -and [KhLink.SkydiveShare]::FirstMicStart()) {
        [KhLink.SkydiveTrust]::Manage($hostPath)
    }
    $result
}
elseif ($RemoveMic) { [KhLink.SkydiveTrust]::RemoveMic((Join-Path $PSScriptRoot 'khLink-SkydiveMic.exe')) }
elseif ($ManageTrust) { [KhLink.SkydiveTrust]::Manage((Join-Path $PSScriptRoot 'khLink-SkydiveMic.exe'), $SelectedGrant) }
elseif ($ProbeOnly) { [KhLink.SkydiveShare]::ProbePanel() }
elseif (!$CompileOnly) { [KhLink.SkydiveShare]::Run() }
