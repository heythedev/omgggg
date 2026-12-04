plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.otpinbox.forwarder"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.otpinbox.forwarder"
        minSdk = 24
        // 35 would force edge-to-edge drawing on Android 15, putting the inbox under the status and
        // navigation bars. This app is installed directly (not from the Play Store), so 34 is fine.
        targetSdk = 34
        versionCode = 2
        versionName = "1.1"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Internal app installed straight from your server, so the debug key is enough to sign it.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}
