plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// Life's version, `x.y.z`: the release workflow sets it from the newest version tag. Without it, a build for development.
val lifeVersion = providers.environmentVariable("LIFE_VERSION").getOrElse("0.0.0")
val (major, minor, patch) = lifeVersion.split(".").map(String::toInt).also { require(it.size == 3 && it[1] < 1_000 && it[2] < 10_000) }

android {
    namespace = "com.ericedouard.life"
    compileSdk { version = release(37) { minorApiLevel = 2 } }

    defaultConfig {
        applicationId = "com.ericedouard.life"
        // Android 13: the Bluetooth, notification and foreground-service rules this app follows, without older branches.
        minSdk = 33
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Android refuses an older version over a newer one.
        versionCode = maxOf(1, major * 10_000_000 + minor * 10_000 + patch)
        versionName = lifeVersion
        // Google's key to register a phone for pushes, and nothing else: readable in any app that takes them, yet shaped like a
        // secret, so it stays out of git. Without it a build gets no push, and reads his thread every few minutes as before.
        providers.environmentVariable("LIFE_FIREBASE_KEY").orNull?.ifEmpty { null }?.let { resValue("string", "google_api_key", it) }
    }

    // The file people install, minified. Gradle leaves it unsigned: `release/sign.sh` signs it, on GitHub alone.
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // The two kinds of real phones. 32-bit is not only old: the Galaxy A13 runs Android 13 and 14 on it.
            ndk.abiFilters += listOf("arm64-v8a", "armeabi-v7a")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures.compose = true
    buildFeatures.resValues = true
    buildFeatures.buildConfig = true

    // The pictures (`androidTest`), taken by `.github/workflows/android-pictures.yml`: Life's shared answers, on an emulator Gradle makes.
    sourceSets.getByName("androidTest").assets.directories.addAll(listOf("../../../fixtures/wire/life", "../../../fixtures/e2e/files"))
    testOptions {
        animationsDisabled = true
        unitTests.isIncludeAndroidResources = true
        unitTests.all { it.maxParallelForks = 2 }
        managedDevices.localDevices.create("pixel") {
            device = "Pixel 9"
            apiLevel = 36
            systemImageSource = "google_apis"
        }
    }
    // The networks' marks, the one copy every app draws.
    sourceSets.getByName("main").assets.directories.add("../../../assets/marks/networks")
    // The design basics (`design-basics.json`), the one copy every app reads.
    sourceSets.getByName("main").resources.directories += "../../ios/LifeWire/Sources/LifeWire/Resources"

    // The Omi's firmware image, the one copy both phone apps carry.
    sourceSets.getByName("main").assets.directories += "../../ios/Life/Pendant/Phone/OmiFirmware"

    // Compressed in the file, as people download it by hand.
    packaging.jniLibs.useLegacyPackaging = true
    // iroh's jar also carries its desktop libraries (65 MB): the phone's own come from its AAR.
    packaging.resources.excludes += listOf("darwin-*/**", "linux-*/**", "win32-*/**")
}

dependencies {
    implementation(project(":api"))
    implementation(project(":watch"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.adaptive)
    implementation(libs.compose.adaptive.navigation3)
    implementation(libs.compose.navigation.suite)
    implementation(libs.navigation3.runtime)
    implementation(libs.navigation3.ui)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.compose)
    implementation(libs.code.scanner)
    implementation(libs.credential.transfer)
    implementation(libs.credential.transfer.play)
    // The scanner brings 1.1, too old for the way this app asks for permissions.
    constraints { implementation(libs.fragment) }
    implementation(libs.commonmark)
    implementation(libs.commonmark.strikethrough)
    implementation(libs.commonmark.tables)
    implementation(libs.commonmark.tasks)
    // Google's push alone (`push/`), with no Analytics or Crashlytics beside it.
    implementation(libs.firebase.messaging)
    implementation(libs.iroh.android)
    implementation(libs.coroutines.android)
    implementation(libs.coroutines.play)
    implementation(libs.work)
    // Read-only Health Connect sleep and workouts (O2a, C149, B29).
    implementation(libs.health.connect)
    // Dead proxy for sealed WebViews (`sealedpage/SealedProxy`).
    implementation(libs.webkit)
    // Phone -> Wear OS Data Layer sync (`watch/WatchRelay`).
    implementation(libs.play.services.wearable)
    // Draws a QR code, on the phone alone.
    implementation(libs.zxing.core)
    // On-device Hey Life wake-word detector (CPU only, telemetry disabled; binary audited for zero hosts).
    implementation(libs.onnxruntime.android)
    // Nordic's, for the Omi's firmware update alone: MCUmgr over Bluetooth, no network of its own.
    implementation(libs.mcumgr.ble)
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.compose.ui.test.junit4)
    debugImplementation(libs.compose.ui.test.manifest)
    testImplementation(libs.onnxruntime.jvm)
    testImplementation(libs.mockwebserver)
    // The tests run the real link: iroh's desktop library is in its jar, its loader here.
    testRuntimeOnly(libs.jna)
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    debugImplementation(platform(libs.compose.bom))
    debugImplementation(libs.compose.ui.test.manifest)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.uiautomator)
    androidTestImplementation(libs.mockwebserver)
}

// The tests open the shared fixtures, the brand's tokens, the settings list and the Omi's firmware by path: a changed fixture must run them again, never restore a cached pass.
tasks.withType<Test>().configureEach {
    // iroh's classes are Java 21's.
    javaLauncher = javaToolchains.launcherFor { languageVersion = JavaLanguageVersion.of(21) }
    // A failure on GitHub says what was expected, not only where.
    testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    inputs.dir(rootDir.resolve("../../fixtures/wire")).withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.files(
        rootDir.resolve("../../assets/brand/tokens.css"),
        rootDir.resolve("../../fixtures/design/read_settings.json"),
        rootDir.resolve("../ios/Kit/Tests/PendantProtocolTests/Fixtures/omi").listFiles(),
        rootDir.resolve("../../fixtures/migrations/v0.14/host-update.json"),
        rootDir.resolve("../server/src/wire/settings/setting-rows.json"),
        rootDir.resolve("../server/src/wire/settings/settings-links.json"),
        rootDir.resolve("../ios/Life/Pendant/Phone/OmiFirmware/omi-cv1-3.0.26.bin"),
        rootDir.resolve("../ios/Kit/Sources/LifeNavigation/Navigation/RichVisualWebKit.swift"),
        rootDir.resolve("../voice-server/assets/lk_ship_std.onnx"),
        file("src/main/AndroidManifest.xml"),
    ).withPathSensitivity(PathSensitivity.RELATIVE)
}

// It would install over the app of whatever phone is plugged in, then remove it with the recordings it still holds.
tasks.configureEach {
    if (name.startsWith("connected") && name.endsWith("AndroidTest")) doFirst { error("Device tests run on the managed emulator only: pixelDebugAndroidTest.") }
}
