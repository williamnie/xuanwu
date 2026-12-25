import java.util.Properties

plugins {
    id("com.android.application")
    id("com.google.gms.google-services")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// External config is consumed in place; never copy Firebase credentials into source control.
// 新玄武试用包：ORG_GRADLE_PROJECT_xuanwuNext=1 flutter build apk …，另起一个包名，和正式 App 并排装，各配各的电脑。
val next = project.hasProperty("xuanwuNext")
val firebaseConfig = file(System.getenv("XUANWU_GOOGLE_SERVICES") ?: "${System.getProperty("user.home")}/.xuanwu/android/google-services${if (next) "-next" else ""}.json")
gradle.projectsEvaluated {
    tasks.withType<com.google.gms.googleservices.GoogleServicesTask>().configureEach {
        // 试用包没有自己那份配置也能编，只是收不到推送。
        enabled = !next || firebaseConfig.isFile
        googleServicesJsonFiles.set(listOf(firebaseConfig))
    }
}

val signingFile = file(System.getenv("XUANWU_ANDROID_SIGNING") ?: "${System.getProperty("user.home")}/.xuanwu/android/signing.properties")
val releaseKeys = Properties().apply { if (signingFile.isFile) signingFile.inputStream().use { load(it) } }
gradle.taskGraph.whenReady {
    if (allTasks.any { it.name == "assembleRelease" || it.name == "bundleRelease" } && !signingFile.isFile) {
        throw GradleException("Release signing is required; see mobile/README.md")
    }
}

android {
    namespace = "dev.xuanwu.xuanwu_mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // ADR 0099: local sideload distribution.
        applicationId = "dev.xuanwu.xuanwu_mobile" + if (next) ".next" else ""
        manifestPlaceholders["appLabel"] = if (next) "玄武（新）" else "玄武"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (signingFile.isFile) create("localRelease") {
            storeFile = file(releaseKeys.getProperty("storeFile"))
            storePassword = releaseKeys.getProperty("storePassword")
            keyAlias = releaseKeys.getProperty("keyAlias")
            keyPassword = releaseKeys.getProperty("keyPassword")
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("localRelease")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
