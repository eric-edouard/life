plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

val lifeVersion = providers.environmentVariable("LIFE_VERSION").getOrElse("0.0.0")
val (major, minor, patch) = lifeVersion.split(".").map(String::toInt).also { require(it.size == 3 && it[1] < 1_000 && it[2] < 10_000) }

android {
    namespace = "com.ericedouard.life.wear"
    compileSdk { version = release(37) { minorApiLevel = 2 } }

    defaultConfig {
        // Must match `:app`'s applicationId so Google Play Services Wearable Data Layer pairs phone and watch.
        applicationId = "com.ericedouard.life"
        minSdk = 33
        targetSdk = 36
        versionCode = maxOf(1, major * 10_000_000 + minor * 10_000 + patch)
        versionName = lifeVersion
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures.compose = true
}

dependencies {
    implementation(project(":watch"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.foundation)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.compose)
    implementation(libs.coroutines.android)
    implementation(libs.coroutines.play)
    implementation(libs.play.services.wearable)
    implementation(libs.watchface.complications)
    testImplementation(libs.junit)
}

tasks.withType<Test>().configureEach {
    javaLauncher = javaToolchains.launcherFor { languageVersion = JavaLanguageVersion.of(21) }
    testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
}
