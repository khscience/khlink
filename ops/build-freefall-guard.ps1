# Build-time only. Use a clean archive of the pinned MIT-licensed SDK.
param(
  [string]$Source = "$PSScriptRoot\..\.build\freefall-src",
  [string]$OutputDirectory = "$PSScriptRoot\..\fengzhu-connect\scripts",
  [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$rev = '23c2f77a6c980ef8a0a006e224c8325723bce5bb'
if (!(Test-Path -LiteralPath $Source)) {
  if ($Offline) { throw 'Freefall v0.3.2 source missing' }
  git clone --depth 1 --branch v0.3.2 https://github.com/walidboulanouar/freefall.git $Source
  if ($LASTEXITCODE) { throw 'Freefall checkout failed' }
}
$version = git -C $Source rev-parse HEAD
if ($LASTEXITCODE -or $version -ne $rev) { throw 'Unexpected Freefall revision' }
$stage = [IO.Directory]::CreateDirectory("$PSScriptRoot\..\.build\freefall-guard").FullName
git --no-replace-objects -C $Source archive --format=tar "--output=$stage\src.tar" $rev clients LICENSE
if ($LASTEXITCODE) { throw 'Freefall archive failed' }
$src = [IO.Directory]::CreateDirectory("$stage\src-$([guid]::NewGuid().ToString('N'))").FullName
try {
  & "$env:SystemRoot\System32\tar.exe" -xf "$stage\src.tar" -C $src
  if ($LASTEXITCODE) { throw 'Freefall extraction failed' }
  Copy-Item -LiteralPath "$PSScriptRoot\freefall-guard\main.rs" -Destination "$src\clients\windows\src\bin\khlink-freefall.rs"
  $flags = @('--locked','--manifest-path',"$src\clients\Cargo.toml",'--target-dir',"$stage\target",
      '--release','-p','freefall-windows','--bin','khlink-freefall')
  if ($Offline) { $flags += '--offline' }
  cargo test @flags
  if ($LASTEXITCODE) { throw 'Freefall guard tests failed' }
  cargo build @flags
  if ($LASTEXITCODE) { throw 'Freefall guard build failed' }
  [void][IO.Directory]::CreateDirectory($OutputDirectory)
  Copy-Item -LiteralPath "$stage\target\release\khlink-freefall.exe" -Destination "$OutputDirectory\khLink-Freefall.exe" -Force
  Copy-Item -LiteralPath "$src\LICENSE" -Destination "$OutputDirectory\khLink-Freefall.LICENSE.txt" -Force
} finally {
  if ([IO.Path]::GetDirectoryName($src) -eq $stage -and [IO.Path]::GetFileName($src) -match '^src-[a-f0-9]{32}$') {
    Remove-Item -LiteralPath $src -Recurse -Force
  }
}
