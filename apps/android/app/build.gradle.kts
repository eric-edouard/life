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
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures.compose = true
}

dependencies {
    implementation(project(":api"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.foundation)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.compose)
    implementation(libs.code.scanner)
    implementation(libs.coroutines.android)
    implementation(libs.coroutines.play)
    testImplementation(libs.junit)
}

// The tests open the shared fixtures by path: a changed fixture must run them again, never restore a cached pass.
tasks.withType<Test>().configureEach {
    inputs.dir(rootDir.resolve("../../fixtures/wire")).withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.files(
        rootDir.resolve("../../fixtures/design/read_settings.json"),
        rootDir.resolve("../server/src/wire/settings/setting-rows.json"),
    ).withPathSensitivity(PathSensitivity.RELATIVE)
}
