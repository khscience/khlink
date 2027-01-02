# Build and run a shell-only probe against a local khLink APK. No package install.
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9._:-]+$')][string]$Serial,
    [Parameter(Mandatory=$true)][string]$Apk,
    [ValidateRange(1,65535)][int]$ServerPort = 5037
)
$ErrorActionPreference = 'Stop'
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }
$cache = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { "$HOME/.gradle" }
$platform = (Resolve-Path "$sdk/platforms/android-36/android.jar").Path
$adb = (Resolve-Path "$sdk/platform-tools/adb.exe").Path
$device = @('-P', "$ServerPort", '-s', $Serial)
$tools = (Resolve-Path "$sdk/build-tools/36.0.0").Path
$source = (Resolve-Path -LiteralPath $Apk).Path
$version = [regex]::Match((Get-Content "$PSScriptRoot/../../app/build.gradle.kts" -Raw), 'io.github.webrtc-sdk:android:([\d.]+)').Groups[1].Value
if (!$version) { throw 'Cannot find WebRTC dependency' }
$aar = (Get-Item "$cache/caches/modules-2/files-2.1/io.github.webrtc-sdk/android/$version/*/android-$version.aar" | Select-Object -First 1).FullName
if ((& $adb @device get-state) -ne 'device') { throw 'Device is not online' }
if ((& $adb @device shell getprop ro.product.cpu.abi) -ne 'arm64-v8a') { throw 'Requires ARM64 Android' }

$token = 'khlink-runtime-' + [guid]::NewGuid().ToString('N')
$dir = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) $token)).FullName
$remote = "/data/local/tmp/$token"
$created = $false
$files = @('check.jar','app.apk','libjingle_peerconnection_so.so','libsodium.so','libjnidispatch.so')
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Export-ZipMember([string]$archive,[string]$entry,[string]$file) {
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $item = $zip.GetEntry($entry)
        if (!$item) { throw "Missing $entry" }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($item, $file)
    } finally { $zip.Dispose() }
}
try {
    Copy-Item -LiteralPath $source -Destination "$dir/app.apk"
    $info = & "$tools/aapt2.exe" dump badging "$dir/app.apk"
    if ($LASTEXITCODE -or $info[0] -notmatch "^package: name='vip\.fengzhu\.bridge'") { throw 'Expected a khLink application APK' }
    Write-Output $info[0]
    Write-Output (Get-FileHash "$dir/app.apk" -Algorithm SHA256).Hash
    foreach ($name in $files) {
        if ($name.EndsWith('.so')) { Export-ZipMember "$dir/app.apk" "lib/arm64-v8a/$name" "$dir/$name" }
    }
    Export-ZipMember $aar 'classes.jar' "$dir/webrtc.jar"
    $classes = (New-Item -ItemType Directory -Path "$dir/classes").FullName
    & javac -encoding UTF-8 --release 11 -classpath "$platform;$dir/webrtc.jar" -d $classes "$PSScriptRoot/ReleaseRuntime.java"
    if ($LASTEXITCODE) { throw 'javac failed' }
    # Compile only our probe. Resolve WebRTC and JNA from the APK at runtime.
    $inputs = (Get-ChildItem -Recurse -File -LiteralPath $classes -Filter '*.class').FullName
    & "$tools/d8.bat" --release --min-api 28 --lib "$platform" --classpath "$dir/webrtc.jar" --output "$dir/check.jar" @inputs
    if ($LASTEXITCODE) { throw 'D8 failed' }
    & $adb @device shell mkdir -m 700 $remote
    if ($LASTEXITCODE) { throw 'Could not create phone test folder' }
    $created = $true
    foreach ($name in $files) {
        & $adb @device push "$dir/$name" "$remote/$name" | Out-Null
        if ($LASTEXITCODE) { throw "Failed to push $name" }
        & $adb @device shell chmod 400 "$remote/$name"
        if ($LASTEXITCODE) { throw 'Could not protect test files' }
    }
    $result = & $adb @device shell "CLASSPATH=$remote/check.jar:$remote/app.apk LD_LIBRARY_PATH=$remote timeout 35 app_process -Djava.library.path=$remote -Djna.library.path=$remote /system/bin vip.fengzhu.qa.ReleaseRuntime"
    $rc = $LASTEXITCODE
    $result
    if ($rc -or !($result -match '^PASS APK native runtime:')) { throw "APK runtime probe failed ($rc)" }
} finally {
    if ($created) {
        foreach ($name in $files) { & $adb @device shell "if [ -f $remote/$name ]; then unlink $remote/$name; fi" }
        & $adb @device shell rmdir $remote
        if ($LASTEXITCODE) { Write-Warning "Check temporary device folder $remote" }
    }
    $target = (Resolve-Path -LiteralPath $dir).Path
    if ($target -ne [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) $token))) { throw 'Unexpected temp path' }
    Remove-Item -LiteralPath $target -Recurse -Force
}
