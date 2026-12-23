plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "com.ericedouard.life"
    compileSdk { version = release(37) { minorApiLevel = 2 } }

    defaultConfig {
        applicationId = "com.ericedouard.life"
        // Android 13: the Bluetooth, notification and foreground-service rules this app follows, without older branches.
        minSdk = 33
        targetSdk = 36
        versionCode = 1
        versionName = "0.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures.compose = true

    // The pictures (`androidTest`), taken by `.github/workflows/android-pictures.yml`: Life's shared answers, on an emulator Gradle makes.
    sourceSets.getByName("androidTest").assets.directories.add("../../../fixtures/wire/life")
    testOptions {
        animationsDisabled = true
        managedDevices.localDevices.create("pixel") {
            device = "Pixel 9"
            apiLevel = 36
            systemImageSource = "google_apis"
        }
    }
    // The design basics (`design-basics.json`), the one copy every app reads.
    sourceSets.getByName("main").resources.directories += "../../ios/LifeWire/Sources/LifeWire/Resources"

    // iroh's jar also carries its desktop libraries (65 MB): the phone's own come from its AAR.
    packaging.resources.excludes += listOf("darwin-*/**", "linux-*/**", "win32-*/**")
}

dependencies {
    implementation(project(":api"))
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
    implementation(libs.iroh.android)
    implementation(libs.coroutines.android)
    implementation(libs.coroutines.play)
    implementation(libs.work)
    testImplementation(libs.junit)
    // The tests run the real link: iroh's desktop library is in its jar, its loader here.
    testRuntimeOnly(libs.jna)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.uiautomator)
    androidTestImplementation(libs.mockwebserver)
}

// The tests open the shared fixtures, the brand's tokens and the settings list by path: a changed fixture must run them again, never restore a cached pass.
tasks.withType<Test>().configureEach {
    // iroh's classes are Java 21's.
    javaLauncher = javaToolchains.launcherFor { languageVersion = JavaLanguageVersion.of(21) }
    // A failure on GitHub says what was expected, not only where.
    testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    inputs.dir(rootDir.resolve("../../fixtures/wire")).withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.files(
        rootDir.resolve("../../assets/brand/tokens.css"),
        rootDir.resolve("../../fixtures/design/read_settings.json"),
        rootDir.resolve("../server/src/wire/settings/setting-rows.json"),
    ).withPathSensitivity(PathSensitivity.RELATIVE)
}

// It would install over the app of whatever phone is plugged in, then remove it with the recordings it still holds.
tasks.configureEach {
    if (name.startsWith("connected") && name.endsWith("AndroidTest")) doFirst { error("Device tests run on the managed emulator only: pixelDebugAndroidTest.") }
}
