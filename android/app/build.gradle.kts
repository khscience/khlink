import java.security.MessageDigest
import java.util.HexFormat
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
}

// The distribution's relay and update key; see khlink-official.properties.
val distribution = Properties().apply {
    rootProject.file("khlink-official.properties").takeIf { it.isFile }?.reader(Charsets.UTF_8)?.use { load(it) }
}
fun distributionField(name: String): String =
    "\"" + distribution.getProperty(name, "").trim().replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = "vip.fengzhu.bridge"
    compileSdk = 36

    defaultConfig {
        applicationId = "vip.fengzhu.bridge"
        minSdk = 24
        targetSdk = 36
        versionCode = 513
        versionName = "0.4.43"
        // The production phone is arm64-v8a.  WebRTC ships four native
        // architectures in its universal AAR; keeping only the device ABI
        // avoids putting unused x86/32-bit libraries in the release APK.
        ndk { abiFilters += setOf("arm64-v8a") }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "BRIDGE_SERVER", distributionField("bridgeServer"))
        buildConfigField("String", "LEGACY_BRIDGE_SERVERS", distributionField("legacyBridgeServers"))
        buildConfigField("boolean", "ACCOUNT_LOGIN", distribution.getProperty("accountLogin", "false").trim().toBoolean().toString())
        buildConfigField("String", "TRUSTED_BRIDGE_SERVERS", distributionField("trustedBridgeServers"))
        buildConfigField("String", "UPDATE_PUBLIC_KEY", distributionField("updatePublicKey"))
        buildConfigField("String", "UPDATE_MIRRORS", distributionField("updateMirrors"))
    }
    val releaseStore = System.getenv("FENGZHU_RELEASE_STORE")
    // A release signed with the official key must carry the official service.
    check(releaseStore.isNullOrBlank() || !distribution.isEmpty) { "khlink-official.properties is missing for the official release build" }
    if (!releaseStore.isNullOrBlank()) signingConfigs {
        create("release") {
            storeFile = file(releaseStore)
            storePassword = System.getenv("FENGZHU_RELEASE_STORE_PASSWORD")
            keyAlias = "fengzhu-bridge"
            keyPassword = System.getenv("FENGZHU_RELEASE_KEY_PASSWORD")
        }
    }
    // -PkhlinkDemo builds a separate debug app (vip.fengzhu.bridge.demo) that
    // shows made-up sessions for screenshots and never connects anywhere.
    val demo = project.hasProperty("khlinkDemo")
    buildTypes {
        debug {
            buildConfigField("boolean", "DEMO", demo.toString())
            if (demo) applicationIdSuffix = ".demo"
        }
        release {
            buildConfigField("boolean", "DEMO", "false")
            isMinifyEnabled = true
            isShrinkResources = true
            if (!releaseStore.isNullOrBlank()) signingConfig = signingConfigs.getByName("release")
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true; buildConfig = true }
    packaging { resources.excludes += setOf("META-INF/DEPENDENCIES", "META-INF/LICENSE*") }
}

// The version and signing key can match several successive local builds.
// Include a fingerprint of the runtime sources inside the signed APK. The
// publication tool computes it independently before copying the artifact.
val releasePaths = rootProject.file("release-inputs.txt").readLines().filter { it.isNotBlank() }
val releaseStampDir = layout.buildDirectory.dir("generated/khLinkRelease")
val stampReleaseInputs = tasks.register("stampReleaseInputs") {
    val root = rootProject.projectDir.parentFile
    val sources = fileTree(root) { include(releasePaths) }
    val output = releaseStampDir.get().asFile
    inputs.files(sources).withPathSensitivity(PathSensitivity.RELATIVE)
    outputs.dir(output)
    doLast {
        val digest = MessageDigest.getInstance("SHA-256")
        val content = MessageDigest.getInstance("SHA-256")
        val files = sources.files.associateBy { it.relativeTo(root).invariantSeparatorsPath }
        check("android/app/src/main/AndroidManifest.xml" in files && "kh-link-desktop/src/workbench.js" in files)
        for ((name, file) in files.toSortedMap()) {
            digest.update(name.toByteArray())
            digest.update(0.toByte())
            digest.update(content.digest(file.readBytes()))
        }
        val name = "khlink-source-" + HexFormat.of().formatHex(digest.digest()) + ".txt"
        output.mkdirs()
        output.listFiles()?.filter { it.name.startsWith("khlink-source-") && it.name != name }
            ?.forEach { check(it.delete()) }
        output.resolve(name).writeText("v1\n")
    }
}
android.sourceSets.getByName("release").assets.srcDir(releaseStampDir.get().asFile)
tasks.matching { it.name == "preReleaseBuild" }.configureEach { dependsOn(stampReleaseInputs) }

// Both clients ship the same workbench renderer, forms and interaction logic.
val sharedWorkbench = tasks.register<Sync>("bundleWorkbenchAssets") {
    from(rootProject.file("../kh-link-desktop/src")) {
        val prefix = "kh-link-desktop/src/"
        include(releasePaths.filter { it.startsWith(prefix) }.map { it.removePrefix(prefix) })
    }
    into(layout.buildDirectory.dir("generated/workbenchAssets/workbench"))
}
android.sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("generated/workbenchAssets").get().asFile)
// A Sync with no desktop sources reports NO-SOURCE even when the mobile
// page still needs those scripts. Check the actual merged inputs on every
// build, including incremental builds with stale files in generated/.
val verifyWorkbenchAssets = tasks.register("verifyWorkbenchAssets") {
    dependsOn(sharedWorkbench)
    val mobileAssets = file("src/main/assets/workbench")
    val desktopAssets = rootProject.file("../kh-link-desktop/src")
    val generatedAssets = layout.buildDirectory.dir("generated/workbenchAssets/workbench")
    doLast {
        val html = mobileAssets.resolve("mobile.html").readText()
        val script = desktopAssets.resolve("workbench.js")
        check(script.isFile && script.length() > 0) {
            "Missing kh-link-desktop/src/workbench.js. Build Android with the desktop sources."
        }
        val refs = Regex("""(?:src|href)=["']([^"']+)["']""").findAll(html).map { it.groupValues[1] }
        val logos = Regex("""brand/agent_[a-z0-9_]+\.png""").findAll(script.readText()).map { it.value }
        val required = (refs + logos + sequenceOf("workbench.js", "vendor/markdown-it.LICENSE")).toSet()
        check(html.isNotBlank() && "mobile.js" in required) { "Incomplete mobile workbench page" }
        val missing = required.filter { name ->
            val local = mobileAssets.resolve(name)
            val shared = desktopAssets.resolve(name)
            val bundled = generatedAssets.get().asFile.resolve(name)
            !(local.isFile && local.length() > 0) &&
                !(shared.isFile && shared.length() > 0 && bundled.isFile && bundled.readBytes().contentEquals(shared.readBytes()))
        }
        check(missing.isEmpty()) { "Missing Android workbench assets: ${missing.joinToString()}" }
    }
}
tasks.named("preBuild").configure { dependsOn(verifyWorkbenchAssets) }

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.05.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.exifinterface:exifinterface:1.4.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.10.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.10.0")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.navigation:navigation-compose:2.9.3")
    implementation("androidx.room:room-runtime:2.8.4")
    implementation("androidx.room:room-ktx:2.8.4")
    ksp("androidx.room:room-compiler:2.8.4")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.mikepenz:multiplatform-markdown-renderer-m3:0.37.0")
    implementation("io.coil-kt:coil-compose:2.5.0")
    implementation("io.coil-kt:coil-gif:2.5.0")
    implementation("io.coil-kt:coil-svg:2.5.0")
    implementation("com.goterl:lazysodium-android:5.2.0@aar")
    implementation("net.java.dev.jna:jna:5.17.0@aar")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("io.github.webrtc-sdk:android:150.7871.01")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
