# Builds one NSIS installer that contains the desktop console and a self-contained
# connector (Node runtime + production dependencies + task script).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File ops\build-combined-installer.ps1
#   ... -ConnectorTgz releases\fengzhu-connect-0.2.75.tgz
#   ... -FromWorkspace -InstallLocal
#
# The connector payload is staged under .build\connector-payload (gitignored).
# The normal desktop build is unchanged; this script passes
# src-tauri\tauri.combined.conf.json so only the combined package gets the
# connector resources and the NSIS install/uninstall hooks.
# -CargoTargetDir defaults to $env:CARGO_TARGET_DIR, else .build\cargo-target.
# Both the default and -FromWorkspace pack the current connector sources.
# -ConnectorTgz selects a specific archive for comparison tests.
# -InstallLocal atomically updates $env:LOCALAPPDATA\khLink (desktop exe + bundled connector)
# and restarts the unified background engine.
param(
  [string]$ConnectorTgz = '',
  [string]$CargoTargetDir = '',
  [switch]$SkipNpmInstall,
  [switch]$FromWorkspace,
  [switch]$InstallLocal
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$stage = Join-Path $root '.build\connector-payload'
$desktop = Join-Path $root 'kh-link-desktop'
if (-not $CargoTargetDir) { $CargoTargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root '.build\cargo-target' } }

# Modification times do not identify the connector built for this desktop.
if ($FromWorkspace -or -not $ConnectorTgz) {
  $origin = 'workspace'
  & "$PSScriptRoot\build-freefall-guard.ps1"
  & "$PSScriptRoot\build-skydive-mic.ps1"
  $packDir = Join-Path $root '.build\connector-pack'
  New-Item -ItemType Directory -Path $packDir -Force | Out-Null
  $connSrc = Join-Path $root 'fengzhu-connect'
  Write-Host "Packing workspace connector from $connSrc"
  Push-Location $connSrc
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $packOut = & npm.cmd pack --pack-destination $packDir 2>&1
    $packCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevPref
    Pop-Location
  }
  if ($packCode -ne 0) { throw ("npm pack for fengzhu-connect failed (exit {0}): {1}" -f $packCode, ($packOut -join "`n")) }
  $connectorVersion = (Get-Content (Join-Path $connSrc 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
  $ConnectorTgz = Join-Path $packDir "fengzhu-connect-$connectorVersion.tgz"
} else {
  $origin = 'explicit'
}
if (-not $ConnectorTgz -or -not (Test-Path $ConnectorTgz)) { throw 'No connector tgz found. Publish, pass -FromWorkspace, or pass -ConnectorTgz.' }
$ConnectorTgz = (Resolve-Path $ConnectorTgz).Path

if (Test-Path -LiteralPath $stage) {
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction Stop
}
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Write-Host "Staging connector from $ConnectorTgz"
# Windows' own tar (bsdtar): started from Git Bash, a plain "tar" can be Git's
# GNU tar, which reads "I:\..." as a remote host and stages nothing.
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path $tar)) { $tar = 'tar' }
& $tar -xzf $ConnectorTgz -C $stage --strip-components=1
if ($LASTEXITCODE -ne 0) { throw 'Connector archive extraction failed' }
if (-not (Test-Path (Join-Path $stage 'src\cli.js'))) { throw 'Connector tgz is incomplete (no src/cli.js).' }
if (Test-Path (Join-Path $stage 'src\skydive-share.js')) {
  foreach ($file in 'khLink-SkydiveMic.exe','khLink-SkydiveShare.dll','khLink-SkydiveShare.dll.sha256','Skydive-Manage.cmd') {
    if (!(Test-Path (Join-Path $stage "scripts\$file") -PathType Leaf)) { throw "Connector missing Skydive component $file" }
  }
}

if (-not $SkipNpmInstall) {
  Push-Location $stage
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & npm.cmd install --omit=dev --no-audit --no-fund 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "npm install failed (exit $LASTEXITCODE)" }
  } finally {
    $ErrorActionPreference = $prevPref
    Pop-Location
  }
}

$nodeSource = (Get-Command node.exe).Source
Copy-Item $nodeSource (Join-Path $stage 'node.exe') -Force
Copy-Item (Join-Path $root 'ops\connector-task.ps1') (Join-Path $stage 'connector-task.ps1') -Force
Copy-Item (Join-Path $root 'ops\run-program-hidden.vbs') (Join-Path $stage 'run-program-hidden.vbs') -Force

# Cross-network direct links run a Cloudflare quick tunnel (cloudflared,
# Apache-2.0). It ships with the installer so users need nothing else; only a
# pinned, Cloudflare-signed build is accepted. Put the official
# cloudflared-windows-amd64.exe of that release at the path below.
$cloudflaredVersion = '2026.5.0'
$cloudflaredSha256 = 'F141CDED099C239171AD2CEA6FB5DA0FDAA2BD36104C3074D883F9546519EBA7'
$cloudflared = Join-Path $root ".build\vendor\cloudflared-$cloudflaredVersion-windows-amd64.exe"
if (-not (Test-Path $cloudflared)) { throw "Missing $cloudflared (official cloudflared $cloudflaredVersion for Windows x64)." }
if ((Get-FileHash $cloudflared -Algorithm SHA256).Hash -ne $cloudflaredSha256) { throw "cloudflared $cloudflaredVersion does not match its pinned SHA-256." }
$signature = Get-AuthenticodeSignature $cloudflared
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O="Cloudflare, Inc\."') { throw "cloudflared is not signed by Cloudflare: $($signature.Status)" }
$tools = Join-Path $stage 'tools'
New-Item -ItemType Directory -Path $tools -Force | Out-Null
Copy-Item $cloudflared (Join-Path $tools 'cloudflared.exe') -Force
Set-Content -Path (Join-Path $tools 'cloudflared-NOTICE.txt') -Encoding UTF8 -Value @"
cloudflared $cloudflaredVersion (https://github.com/cloudflare/cloudflared)
Copyright Cloudflare, Inc. Licensed under the Apache License, Version 2.0:
https://www.apache.org/licenses/LICENSE-2.0
khLink runs it only for cross-network direct links (a Cloudflare quick tunnel).
"@
Write-Host "Bundled cloudflared $cloudflaredVersion (signed by Cloudflare)"

$node = Join-Path $stage 'node.exe'
$cli = Join-Path $stage 'src\cli.js'
if (-not (Test-Path $node)) { throw "Staged node.exe missing: $node" }
# Resolve from the staged tree itself using $nodeSource: running a copied exe
# directly inside the repo folder can hit STATUS_DLL_INIT_FAILED (0xC0000142)
# when the repo carries extra sandbox ACLs.
& $nodeSource (Join-Path $PSScriptRoot 'verify-connector-payload.cjs') $stage
if ($LASTEXITCODE -ne 0) { throw 'The staged connector is incomplete or depends on files outside the installer.' }
Write-Host 'Connector dependencies and remote controls verified'
$proof = Join-Path $PSScriptRoot 'desktop-build.cjs'
$before = & $nodeSource $proof snapshot $stage $origin
if ($LASTEXITCODE -ne 0 -or !$before) { throw 'Cannot verify desktop build inputs' }

$size = (Get-ChildItem $stage -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("Connector payload: {0:N1} MB, node {1}" -f ($size / 1MB), (& $nodeSource --version))

# Snapshot version before build so a concurrent edit cannot mismatch the produced filename.
$version = (Get-Content (Join-Path $root 'kh-link-desktop\src-tauri\tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$env:CARGO_TARGET_DIR = $CargoTargetDir
Push-Location $desktop
$prevPref = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  # Tauri can return success even if a fresh executable was locked and still
  # carries the UNK bundle marker. Retry packaging without recompiling. Never
  # seal an installer if the retry has the same warning.
  foreach ($action in 'build', 'bundle') {
    $bundleLog = @()
    & npx.cmd --yes @tauri-apps/cli@2.12.2 $action --config src-tauri/tauri.combined.conf.json --bundles nsis 2>&1 |
      Tee-Object -Variable bundleLog | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "tauri $action failed" }
    if (-not ($bundleLog -match 'Failed to add bundler type to the binary')) { break }
    if ($action -eq 'bundle') { throw 'Tauri could not mark the NSIS binary. Installer not verified.' }
    Write-Warning 'Tauri did not mark the NSIS binary. Retrying packaging once.'
    Start-Sleep -Seconds 2
  }
} finally {
  $ErrorActionPreference = $prevPref
  Pop-Location
}

$setup = Join-Path $CargoTargetDir ("release\bundle\nsis\khLink_{0}_x64-setup.exe" -f $version)
if (-not (Test-Path $setup)) { throw "Installer not found: $setup" }
& $nodeSource $proof seal $stage $setup $before $origin
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify desktop build output' }
$hash = (Get-FileHash $setup -Algorithm SHA256).Hash
Write-Host ("Combined installer: {0}" -f $setup)
Write-Host ("{0:N0} bytes  SHA-256 {1}" -f (Get-Item $setup).Length, $hash)

# A copy outside the repository for installing on this computer: started from
# inside the repo, setups first get "Open File - Security Warning" and then
# NSIS fails with "Error writing temporary file" (the repo folder carries the
# Codex sandbox's extra ACLs; 2026-11-29). Override with KHLINK_LOCAL_INSTALLERS.
$localDir = if ($env:KHLINK_LOCAL_INSTALLERS) { $env:KHLINK_LOCAL_INSTALLERS } else { 'I:\tmp\khlink-installers' }
try {
  New-Item -ItemType Directory -Force -Path $localDir | Out-Null
  $copy = Join-Path $localDir (Split-Path $setup -Leaf)
  Copy-Item $setup $copy -Force
  Copy-Item -LiteralPath "$setup.build.json" -Destination "$copy.build.json" -Force
  Write-Host ("Local install copy: {0}" -f $copy)
} catch {
  Write-Warning ("Could not copy the installer to {0}: {1}" -f $localDir, $_.Exception.Message)
}

if ($InstallLocal) {
  $installDir = Join-Path $env:LOCALAPPDATA 'khLink'
  $installedExe = Join-Path $installDir 'kh-link-desktop.exe'
  $installedConn = Join-Path $installDir 'connector'
  $builtExe = Join-Path $CargoTargetDir 'release\kh-link-desktop.exe'
  if (-not (Test-Path $builtExe)) { throw "Built desktop binary not found: $builtExe" }

  Write-Host ("Installing unified khLink locally into {0}..." -f $installDir)
  New-Item -ItemType Directory -Force -Path $installDir | Out-Null

  Get-Process -Name 'kh-link-desktop' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  $taskScript = Join-Path $installedConn 'connector-task.ps1'
  if (Test-Path $taskScript) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $taskScript -Action stop | Out-Host
  }
  Start-Sleep -Milliseconds 600

  Copy-Item $builtExe $installedExe -Force
  New-Item -ItemType Directory -Force -Path $installedConn | Out-Null
  # A Skydive helper from before 0.4.31 runs from here. Windows lets a running
  # file be renamed, so it keeps serving until its replacement is confirmed.
  $oldMic = Join-Path $installedConn 'scripts\khLink-SkydiveMic.exe'
  if (Test-Path $oldMic) { Move-Item $oldMic (Join-Path $env:TEMP ('khlink-old-mic-' + [guid]::NewGuid().ToString('N') + '.exe')) }
  # npm gives every packed file the same date, so a new version number of the
  # same length looks unchanged. /IS and /IM copy those files as well.
  & robocopy.exe $stage $installedConn /MIR /IS /IM /R:3 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Host
  if ($LASTEXITCODE -ge 8) { throw "Failed to sync bundled connector payload (robocopy exit $LASTEXITCODE)." }

  $newTaskScript = Join-Path $installedConn 'connector-task.ps1'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $newTaskScript -Action install | Out-Host
  Write-Host ("Unified khLink {0} installed locally (desktop + embedded engine synced)." -f $version)
}
