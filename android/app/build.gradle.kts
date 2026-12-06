plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val sharedPackageJson = file("../../desktop/package.json").takeIf { it.exists() }
val sharedVersionName = sharedPackageJson?.readText()
    ?.let { Regex(""""version"\s*:\s*"([^"]+)"""").find(it)?.groupValues?.get(1) }
    ?: "0.1.0"
val sharedVersionCode = (System.getenv("ANDROID_VERSION_CODE")
    ?: System.getenv("GITHUB_RUN_NUMBER"))?.toIntOrNull()?.coerceAtLeast(1) ?: 1

android {
    namespace = "com.tfts19.coach"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.tfts19.coach"
        minSdk = 26
        targetSdk = 36
        versionCode = sharedVersionCode
        versionName = sharedVersionName
    }

    signingConfigs {
        val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
        if (!ksPath.isNullOrBlank() && file(ksPath).exists()) {
            create("releaseCustom") {
                storeFile = file(ksPath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: "tfts19coach"
                keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "tfts19"
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: "tfts19coach"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("releaseCustom")
                ?: signingConfigs.getByName("debug")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
}
