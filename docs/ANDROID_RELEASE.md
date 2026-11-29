# DropLink Android Build & Release Guide

## 1. Environment Requirements

- **JDK:** OpenJDK 21
- **Android SDK:** `compileSdk = 36` (minor 1), `targetSdk = 36`, `minSdk = 24`
- **Gradle:** 9.3.1 (`./gradlew` wrapper committed with `gradle/wrapper/gradle-wrapper.jar` & `gradle-wrapper.properties`)
- **Application ID:** `com.aistudio.droplink.kxmrva` (namespace `com.example`)
- **Signing Configuration:** Debug builds use AGP's standard automatically generated `debug` signing configuration (`signingConfigs.getByName("debug")`) so clean checkouts and CI runners build without a committed `debug.keystore`. Release builds use the separate `release` signing config driven exclusively by environment variables (`KEYSTORE_PATH`, `STORE_PASSWORD`, `KEY_PASSWORD`).

## 2. Debug APK & Unit Tests

Run targeted JVM unit tests (offline-safe, includes `LocalTransferServer` download & upload socket tests):

```bash
./gradlew :app:testDebugUnitTest --tests "com.example.DropLinkUnitTest"
# or using system gradle:
gradle :app:testDebugUnitTest --tests "com.example.DropLinkUnitTest"
```

Run the full unit test suite (requires internet on first run for Robolectric SDK 36 artifact caching):

```bash
./gradlew :app:testDebugUnitTest
```

Build the debug APK:

```bash
./gradlew :app:assembleDebug
# or:
gradle :app:assembleDebug
```

Output path: `app/build/outputs/apk/debug/app-debug.apk`.

### Automated GitHub Release APK Publishing

The workflow `.github/workflows/release-android.yml` triggers on version tags (`v*`) or manual `workflow_dispatch`:
1. Runs `./gradlew :app:testDebugUnitTest --no-daemon` and `./gradlew :app:assembleDebug --no-daemon`.
2. Verifies `app/build/outputs/apk/debug/app-debug.apk`, generates `DropLink-<tag>-debug.apk` and `DropLink-<tag>-debug.apk.sha256`.
3. Publishes a permanent GitHub Release containing version number, APK attachment, SHA-256 checksum, release notes, and installation instructions.


## 3. Signed Release APK / Play Store AAB

> **Note:** No release APK or `.aab` was fabricated in this repository because private signing credentials (`my-upload-key.jks`, `STORE_PASSWORD`, `KEY_PASSWORD`) are intentionally excluded from source control.

1. Generate an upload keystore (keep it outside git and backed up securely):

```bash
keytool -genkeypair -v \
  -keystore my-upload-key.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias upload
```

2. Export signing environment variables matching `app/build.gradle.kts`:

```bash
export KEYSTORE_PATH="/absolute/path/to/my-upload-key.jks"
export STORE_PASSWORD="your-keystore-password"
export KEY_PASSWORD="your-key-password"
```

3. Build the release Android App Bundle (`.aab`) for Google Play or signed release APK:

```bash
gradle :app:bundleRelease
# or for direct APK sideloading:
gradle :app:assembleRelease
```

4. Outputs:
   - `app/build/outputs/bundle/release/app-release.aab`
   - `app/build/outputs/apk/release/app-release.apk`

## 4. Play Policy & Permissions Checklist

- `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` is **not** declared and never requested at launch.
- Broad storage permissions (`READ_EXTERNAL_STORAGE`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`) are **not** used; file selection uses Android's zero-permission system document/media pickers (`OpenMultipleDocuments` / `PickMultipleVisualMedia`), and downloads commit via `MediaStore.Downloads` (`API 29+`) or app-private Downloads fallback (`API 24–28`).
- Runtime dangerous permissions (`CAMERA` for QR scanning, `POST_NOTIFICATIONS` on Android 13+ for transfer foreground service) are requested lazily only when needed.
- Network security: `usesCleartextTraffic="true"` is required solely for peer-to-peer HTTP on RFC 1918 local Wi-Fi (`http://192.168.x.x:53318`), while `LocalNetworkMonitor.isPrivateLanIpv4` and `LocalTransferServer` refuse non-LAN peers and non-LAN bindings.
