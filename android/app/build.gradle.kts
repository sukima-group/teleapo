plugins {
    id("com.android.application")
}

// 版の番号は GitHub Actions が決める（KM_VERSION_CODE）。手元で作るときは 1
val kmVersionCode = (System.getenv("KM_VERSION_CODE") ?: "1").toInt()

android {
    namespace = "jp.sukima.kmdialer"
    compileSdk = 35

    defaultConfig {
        applicationId = "jp.sukima.kmdialer"
        minSdk = 26
        targetSdk = 35
        versionCode = kmVersionCode
        versionName = "1.0.$kmVersionCode"
        // つないでよいエンジンの場所（GitHub の Variables：KM_ENGINE_HOSTS。例「kawashima-sim.up.railway.app」）。
        // 空なら、つなぐときに、つなぎ先を画面に出して確かめる
        manifestPlaceholders["engineHosts"] = (System.getenv("KM_ENGINE_HOSTS") ?: "").trim()
    }

    // 署名の鍵は、リポジトリに置かない（公開のため）。GitHub の Secrets（KMDIALER_KEYSTORE_B64・KMDIALER_KEYSTORE_PASSWORD）から
    // ワークフローが KM_KEYSTORE・KM_KEYSTORE_PASSWORD に入れる。鍵は、エンジンの管理画面「端末・SIM → 署名の鍵を作る」で作れる
    val ksPath = System.getenv("KM_KEYSTORE")
    signingConfigs {
        if (!ksPath.isNullOrBlank()) {
            create("release") {
                storeFile = file(ksPath)
                storeType = "pkcs12"
                storePassword = System.getenv("KM_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KM_KEY_ALIAS") ?: "kmdialer"
                keyPassword = System.getenv("KM_KEY_PASSWORD") ?: System.getenv("KM_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // 鍵が無いとき（手元で試すとき）は、署名なしの APK になる（スマホには入らない。debug を使う）
            if (!ksPath.isNullOrBlank()) signingConfig = signingConfigs.getByName("release")
        }
        debug {
            applicationIdSuffix = ".debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    // 端末の守り（番号の決まり）の確認だけに使う。アプリ本体には入らない
    testImplementation("junit:junit:4.13.2")
}
