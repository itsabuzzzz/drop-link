# DropLink Repository Audit

**Date:** 2026-11-27  
**Scope:** Full inspection of Android Kotlin/Compose codebase, Gradle build configuration, manifest/permissions, local networking & security layer, persistence, UI screens, and missing cross-platform web deliverable.

---

## 1. Existing Architecture Inventory

| Component | Path | Current Role |
|---|---|---|
| Build & Dependencies | `app/build.gradle.kts`, `gradle/libs.versions.toml`, `settings.gradle.kts`, `gradle.properties` | AGP 9.1.1, Kotlin 2.4.21, Compose BOM 2024.09.00, Room + KSP, DataStore, OkHttp 4.10.0, CameraX 1.5.0, ZXing 3.5.3. `gradle/wrapper/gradle-wrapper.properties` exists, but `gradlew`/`gradlew.bat` scripts are missing. |
| Manifest & Service | `app/src/main/AndroidManifest.xml`, `service/TransferForegroundService.kt` | Declares `INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`, `CHANGE_WIFI_MULTICAST_STATE`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC`, `WAKE_LOCK`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `CAMERA`, `POST_NOTIFICATIONS`. |
| Domain & Persistence | `model/TransferModels.kt`, `data/*` | Room DB (`DropLinkDatabase`) for history metadata; DataStore (`SettingsRepository`) for device name and theme; `LocalFileHelper` for `MediaStore.Downloads` output, `StatFs` storage check, and streaming SHA-256. |
| Security & Network | `network/SecuritySessionManager.kt`, `network/LocalNetworkMonitor.kt`, `network/NsdDiscoveryManager.kt`, `network/LocalTransferServer.kt`, `network/LocalTransferClient.kt`, `network/WebPortalHtml.kt` | Random 6-digit code + 10-min expiry + per-IP rate limit; private LAN IPv4 check; NSD `_droplink._tcp.`; raw `ServerSocket` HTTP/1.1 server & OkHttp client. |
| QR Engine | `qr/QrCodeHelper.kt`, `qr/QrScannerPreview.kt` | ZXing `QRCodeWriter` + CameraX `ImageAnalysis` `MultiFormatReader`. |
| UI & ViewModel | `MainActivity.kt`, `viewmodel/DropLinkViewModel.kt`, `ui/*` | Liquid Glass Compose UI (`HomeScreen`, `SendScreen`, `ReceiveScreen`, `HistoryScreen`, `SettingsScreen`). |
| Tests | `app/src/test/java/com/example/DropLinkUnitTest.kt`, `ExampleRobolectricTest.kt` | Pure-JVM unit tests pass; Robolectric fails in offline sandbox due to `MavenArtifactFetcher` attempting network download of SDK 36 runtime JAR. |

---

## 2. Audit Findings & Severity

| ID | Severity | Affected Files | Finding | Fix Plan |
|---|---|---|---|---|
| **AUD-01** | **Critical** | Repository root (missing `web/`) | No independent, separately buildable/deployable website/PWA exists. Only an inline HTML string (`WebPortalHtml.kt`) served by the Android device is present. | Create standalone `web/` Vite + TypeScript + PWA project implementing Protocol v1, static app-shell Service Worker, Liquid Glass UI, GitHub Pages `/Drop-link-/` config, and automated unit tests. |
| **AUD-02** | **High** | `MainActivity.kt`, `AndroidManifest.xml` | `MainActivity` launches `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` unconditionally at app launch, violating background-permission UX & Google Play policy guidance. | Remove `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` and startup auto-prompt. Provide user-initiated explanation and optional `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS` shortcut only when justified (or in Settings/active-transfer notice). |
| **AUD-03** | **High** | `network/LocalTransferServer.kt` | HTTP parser does not reject HTTP request smuggling combinations (`Transfer-Encoding` + `Content-Length`), lacks explicit `Origin` validation for cross-origin browser calls, does not enforce `416 Range Not Satisfiable` on invalid byte ranges, falls back to wildcard bind (`ServerSocket(0, 32)`) on exception, and lacks protocol version negotiation (`v1`). | Require local LAN interface binding (fail cleanly if no LAN IP instead of binding `0.0.0.0`), reject conflicting smuggling headers, enforce explicit LAN/allowed `Origin` CORS rules (no wildcard `*` on authenticated routes), add `/api/v1/*` endpoints with protocol version `1.0`, and return `416` on invalid ranges. |
| **AUD-04** | **High** | `network/LocalTransferClient.kt`, `data/LocalFileHelper.kt` | If a download fails or is cancelled, partial `.part` files in cache are not always swept immediately; `sha256` comparison is skipped if the sender sent an empty hash; client does not enforce storage headroom buffer. | Require non-empty SHA-256 verification on non-empty files, delete `.part` files immediately on cancel/reject/error/expiry, and reserve 32 MB storage headroom in `StatFs` check. |
| **AUD-05** | **Medium** | `network/SecuritySessionManager.kt` | `tokens` map has no upper bound on active peer registrations; single-IP rate limiting has no global session-flood cap. | Cap concurrent pending/active peers per session (e.g., max 8), purge expired entries, and preserve constant-time comparison with zero secret logging. |
| **AUD-06** | **Medium** | `viewmodel/DropLinkViewModel.kt`, `network/LocalTransferServer.kt` | Unused `browserDrop*` fields and `receive_web` upload slots remain in ViewModel/UIState after Browser Drop tab was removed from `ReceiveScreen`, creating dead code. | Remove dead Browser Drop state/methods from `DropLinkViewModel`, keeping `LocalTransferServer` focused on verified Sender endpoints used by both Android and the independent Web receiver client. |
| **AUD-07** | **Medium** | `qr/QrCodeHelper.kt`, `network/LocalTransferServer.kt` | QR URL embeds `code` directly (`/?code=XXXXXX`). While short-lived (10 min) and gated by explicit sender approval, protocol docs and UI must ensure URLs/history/logs never persist credentials and sessions invalidate immediately after use/cancel. | Add `v=1` and `sid=<shortSessionId>` to QR/link payload, strip query parameters from browser history (`history.replaceState`) on the web client, and never log URLs, codes, or tokens. |
| **AUD-08** | **Medium** | `gradle/wrapper/`, `.gitignore`, `.github/workflows/` | Missing `gradlew`/`gradlew.bat`, missing CI workflows, missing `README.md` and `docs/*` release/protocol/test-matrix documentation. | Generate/verify Gradle wrapper, add GitHub Actions CI for both Android and `web/`, harden `.gitignore`, and author complete documentation. |
| **AUD-09** | **Low** | `app/src/test/java/com/example/ExampleRobolectricTest.kt` | Robolectric SDK 36 attempts Maven network fetch in offline build containers. | Keep pure-JVM unit tests comprehensive and add explicit documentation / offline-safe Robolectric configuration or isolate network-dependent Robolectric SDK fetch. |

---

## 3. Preserved Strengths
- Existing Apple-inspired Liquid Glass Compose design tokens (`Color.kt`, `Type.kt`, `Theme.kt`, `LiquidGlassComponents.kt`).
- `HomeScreen` support email (`hello.ahmad.digital@gmail.com`) and uncluttered Send/Receive layout.
- `ReceiveScreen` live Wi-Fi + IP pill directly beneath the title, CameraX + ZXing offline QR scanner, and NSD `_droplink._tcp.` discovery.
- Room-backed transfer history (`TransferHistoryDao`, `TransferHistoryRepository`) storing metadata only.
- `TransferForegroundService` (`dataSync`) with progress notification, Cancel action, and scoped `WifiLock`/`WakeLock`.
