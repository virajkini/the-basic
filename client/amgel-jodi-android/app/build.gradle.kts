import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.hilt)
    alias(libs.plugins.ksp)
    alias(libs.plugins.google.services)
}

val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) load(file.inputStream())
}

android {
    namespace = "com.amgeljodi.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.amgeljodi.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 10
        versionName = "1.2.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        buildConfigField("String", "POSTHOG_API_KEY", "\"${localProperties.getProperty("posthog.apiKey", "")}\"")
        buildConfigField("String", "POSTHOG_HOST", "\"${localProperties.getProperty("posthog.host", "https://eu.i.posthog.com")}\"")
        buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"${localProperties.getProperty("google.webClientId", "")}\"")
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
            isDebuggable = true
            buildConfigField("String", "BASE_URL", "\"https://app.amgeljodi.com/dashboard\"")
            buildConfigField("String", "DEBUG_URL", "\"${localProperties.getProperty("dev.webAppUrl", "http://localhost:3002/dashboard")}\"")
            buildConfigField("String", "API_BASE_URL", "\"${localProperties.getProperty("dev.apiUrl", "https://api.amgeljodi.com/api")}\"")
            buildConfigField("Boolean", "ALLOW_URL_TOGGLE", "true")
        }
        // Test build for tests/android (AI UX review on the emulator). Everything points at the
        // local stage stack, reached through `adb reverse tcp:3000/3001/3002`. Same applicationId
        // as prod so google-services.json (push) still works; it replaces the installed app on
        // the emulator only. PostHog goes to a dead address so test sessions never hit analytics.
        create("stage") {
            initWith(getByName("debug"))
            matchingFallbacks += listOf("debug")
            buildConfigField("String", "BASE_URL", "\"http://localhost:3002/dashboard\"")
            buildConfigField("String", "DEBUG_URL", "\"http://localhost:3002/dashboard\"")
            buildConfigField("String", "API_BASE_URL", "\"http://localhost:3001/api\"")
            buildConfigField("Boolean", "ALLOW_URL_TOGGLE", "true")
            buildConfigField("String", "POSTHOG_HOST", "\"http://127.0.0.1:9\"")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            buildConfigField("String", "BASE_URL", "\"https://app.amgeljodi.com/dashboard\"")
            buildConfigField("String", "DEBUG_URL", "\"https://app.amgeljodi.com/dashboard\"")
            buildConfigField("String", "API_BASE_URL", "\"https://api.amgeljodi.com/api\"")
            buildConfigField("Boolean", "ALLOW_URL_TOGGLE", "false")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    // Core Android
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)

    // Compose
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material.icons.extended)
    debugImplementation(libs.androidx.ui.tooling)

    // Navigation
    implementation(libs.androidx.navigation.compose)

    // Hilt
    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    // DataStore
    implementation(libs.androidx.datastore.preferences)

    // Splash Screen
    implementation(libs.androidx.splashscreen)

    // Biometric
    implementation(libs.androidx.biometric)

    // WebView
    implementation(libs.androidx.webkit)

    // Coroutines
    implementation(libs.kotlinx.coroutines.android)

    // Image Loading
    implementation(libs.coil.compose)

    // JSON
    implementation(libs.gson)

    // Lottie
    implementation(libs.lottie.compose)

    // Accompanist
    implementation(libs.accompanist.permissions)
    implementation(libs.accompanist.systemuicontroller)

    // ExifInterface for image rotation handling
    implementation(libs.androidx.exifinterface)

    // Networking and secure storage
    implementation(libs.okhttp)
    implementation(libs.androidx.security.crypto)

    // PostHog Analytics
    implementation("com.posthog:posthog-android:3.+")

    // Google Sign-In via Credential Manager
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services)
    implementation(libs.google.identity.googleid)

    // Firebase
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging.ktx)
}
