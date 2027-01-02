# Runs focused JVM tests on the device's Android Runtime. Build the demo APK
# and testDebugUnitTest from this checkout before running. No install or login.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9._:-]+$')][string]$Serial,
    [ValidateRange(1,65535)][int]$ServerPort = 5037,
    [switch]$IncludeFreefall
)
$ErrorActionPreference = 'Stop'
$android = (Resolve-Path "$PSScriptRoot/..").Path
$build = "$android/app/build"
$apk = "$build/outputs/apk/debug"
if ((Get-Content "$apk/output-metadata.json" -Raw | ConvertFrom-Json).applicationId -ne 'vip.fengzhu.bridge.demo') {
    throw 'Expected a khLink demo build'
}
$device = @('-P', "$ServerPort", '-s', $Serial)
if ((adb @device get-state) -ne 'device') { throw 'Selected device is not online' }
$cache = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { "$HOME/.gradle" }
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }
$platform = (Resolve-Path "$sdk/platforms/android-36/android.jar").Path
$modules = "$cache/caches/modules-2/files-2.1"
$builder = (Get-Item "$modules/com.android.tools.build/builder/9.3.1/*/builder-9.3.1.jar" | Select-Object -First 1).FullName
$junit = (Get-Item "$modules/junit/junit/4.13.2/*/junit-4.13.2.jar" | Select-Object -First 1).FullName
$ham = (Get-Item "$modules/org.hamcrest/hamcrest-core/1.3/*/hamcrest-core-1.3.jar" | Select-Object -First 1).FullName
$tests = 'CommandFailurePolicyTest', 'FollowupFailureNoticesTest', 'QueuedInstructionTest', 'QueueSteeringTest', 'ComputerPathTest',
    'MarkdownDocumentPathsTest', 'MarkdownLiteralTest'
$classes = "$build/intermediates/built_in_kotlinc/debugUnitTest/compileDebugUnitTestKotlin/classes/vip/fengzhu/bridge"
if ($IncludeFreefall) { $tests += 'FreefallDictationTest', 'SkyReopenTest' }
$inputs = $tests | ForEach-Object {
    (Get-Item "$classes/$_.class").FullName
    # Kotlin coroutine bodies are compiled into nested classes.
    Get-ChildItem -LiteralPath $classes -Filter ('{0}$*.class' -f $_) | Select-Object -ExpandProperty FullName
}
$out = (New-Item -ItemType Directory -Force "$build/qa/queue-adb").FullName
& java -cp $builder com.android.tools.r8.D8 --release --min-api 28 --lib $platform --output "$out/checks.jar" $junit $ham @inputs
if ($LASTEXITCODE) { throw 'Could not compile test DEX' }

# Copy only compiled demo code, with no Android resources or app data.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = [IO.Compression.ZipFile]::OpenRead("$apk/app-debug.apk")
try {
    $stream = [IO.File]::Create("$out/app.jar")
    try {
        $dest = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
        try {
            $dex = $source.Entries | Where-Object { $_.FullName -match '^classes[0-9]*\.dex$' }
            if (!$dex) { throw 'No DEX found in APK' }
            foreach ($entry in $dex) {
                $from = $entry.Open()
                try {
                    $to = $dest.CreateEntry($entry.FullName, [IO.Compression.CompressionLevel]::Fastest).Open()
                    try { $from.CopyTo($to) } finally { $to.Dispose() }
                } finally { $from.Dispose() }
            }
        } finally { $dest.Dispose() }
    } finally { $stream.Dispose() }
} finally { $source.Dispose() }

$dir = '/data/local/tmp/khlink-queue-' + [guid]::NewGuid().ToString('N')
adb @device shell mkdir $dir
if ($LASTEXITCODE) { throw 'Could not create isolated device directory' }
try {
    foreach ($jar in 'checks.jar', 'app.jar') {
        adb @device push "$out/$jar" "$dir/$jar"
        if ($LASTEXITCODE) { throw 'ADB transfer failed' }
        adb @device shell chmod 400 "$dir/$jar"
        if ($LASTEXITCODE) { throw 'Could not mark test code read-only' }
    }
    $names = $tests | ForEach-Object { "vip.fengzhu.bridge.$_" }
    # Compose initializes Android's Looper. Start with the Android runtime
    # bindings (including vendor Log natives), without launching the app.
    $result = adb @device shell "CLASSPATH=$dir/checks.jar:$dir/app.jar" app_process /system/bin org.junit.runner.JUnitCore @names
    $rc = $LASTEXITCODE
    $result
    if ($rc -or !($result -match '^OK \([1-9][0-9]* tests\)')) { throw 'Device tests failed' }
} finally {
    adb @device shell rm -f "$dir/checks.jar" "$dir/app.jar"
    adb @device shell rmdir $dir
    if ($LASTEXITCODE) { throw "Check temporary device directory $dir" }
}
