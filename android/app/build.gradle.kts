plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// CI passes -PversionCode=<build number> so every published build is newer than the last;
// the app compares this number to decide whether to offer an update.
val buildNumber = (project.findProperty("versionCode") as String?)?.toIntOrNull() ?: 3

// The permanent release key comes from the environment (GitHub secrets in CI, see android-signing/README.txt).
// Every update must be signed with the same key, or Android refuses to install it over the old app.
val keystorePath: String? = System.getenv("ANDROID_KEYSTORE_PATH")
// Trimmed: a password pasted into GitHub secrets often carries a trailing line break.
val keystorePassword: String? = System.getenv("ANDROID_KEYSTORE_PASSWORD")?.trim()?.ifEmpty { null }

android {
    namespace = "com.otpinbox.forwarder"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.otpinbox.forwarder"
        minSdk = 24
        // 35 would force edge-to-edge drawing on Android 15, putting the inbox under the status and
        // navigation bars. This app is installed directly (not from the Play Store), so 34 is fine.
        targetSdk = 34
        versionCode = buildNumber
        versionName = "2.4.$buildNumber"
    }

    // "standard" is the app for everyone. "company" also reads SMS directly (RECEIVE_SMS), which Android 15
    // doesn't hide codes from; it goes only on the company phones, since Play Protect may warn about it.
    // Same package and key, so one can be installed over the other without losing the pairing.
    flavorDimensions += "audience"
    productFlavors {
        create("standard") { dimension = "audience" }
        create("company") { dimension = "audience" }
    }

    signingConfigs {
        if (keystorePath != null && keystorePassword != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = keystorePassword
                storeType = "pkcs12"
                keyAlias = "otpinbox"
                keyPassword = keystorePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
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
