// 川嶋 SIM発信（Android）。GitHub Actions で自動で APK を作る（.github/workflows/android-apk.yml）
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "kawashima-sim-dialer"
include(":app")
