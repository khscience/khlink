# Build a standalone Android Runtime probe. No APK, manifest, account or microphone.
$ErrorActionPreference = 'Stop'
$android = (Resolve-Path "$PSScriptRoot/../..").Path
$src = "$android/app/src/main/java/vip/fengzhu/bridge"
$cache = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { "$HOME/.gradle" }
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }
$platform = (Resolve-Path "$sdk/platforms/android-36/android.jar").Path
$builder = (Get-Item "$cache/caches/modules-2/files-2.1/com.android.tools.build/builder/9.3.1/*/builder-9.3.1.jar" | Select-Object -First 1).FullName
if (!$builder) { throw 'Run the debug build first to cache the Android Gradle plugin.' }
# Use the compiler cached by this project's Gradle wrapper.
$lib = (Get-Item "$cache/wrapper/dists/gradle-9.5.0-bin/*/gradle-9.5.0/lib" | Select-Object -First 1).FullName
if (!$lib) { throw 'Run the Android Gradle wrapper first.' }
$stdlib = (Get-Item "$lib/kotlin-stdlib-*.jar").FullName
$coroutines = (Get-Item "$lib/kotlinx-coroutines-core-jvm-*.jar").FullName
$out = (New-Item -ItemType Directory -Force "$android/app/build/qa/freefall-adb").FullName
$files = 'SkydiveLink','AccountSkydive','FreefallDictation','SkydiveVoice','SkydivePack','FreefallTarget' | ForEach-Object { "$src/$_.kt" }
& java -cp "$lib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath "$platform;$stdlib;$coroutines" -d "$out/probe.jar" @files "$PSScriptRoot/VoiceProbe.kt"
if ($LASTEXITCODE) { throw 'Kotlin compilation failed' }
& java -cp $builder com.android.tools.r8.D8 --release --min-api 28 --lib "$platform" --output "$out/voice.jar" "$out/probe.jar" $stdlib $coroutines
if ($LASTEXITCODE) { throw 'D8 compilation failed' }
(Get-FileHash -Algorithm SHA256 -LiteralPath "$out/voice.jar").Hash
