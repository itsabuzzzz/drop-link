# DropLink

**Direct Local Wi-Fi File Sharing — Android App + Independent Web PWA**

DropLink transfers files directly between devices on the **same local Wi-Fi network or phone hotspot**. No cloud storage, no TURN/internet relays, no accounts, and no external file uploads.

Live Web App (GitHub Pages): https://itsabuzzzz.github.io/Drop-link-/  
Need help with DropLink? Contact `hello.ahmad.digital@gmail.com` for setup, connection, transfer, or bug-report assistance.

---

## 1. Architecture Overview

| Deliverable | Location | Role | Key Stack |
|---|---|---|---|
| **Native Android App** | `app/` | Full **Sender + Receiver** (including Receive-from-Web host mode) over local Wi-Fi/hotspot | Kotlin, Jetpack Compose (Liquid Glass Material 3), NSD (`_droplink._tcp.`), CameraX + ZXing QR, `LocalTransferServer` (RFC 1918 LAN-bound HTTP/1.1), OkHttp `LocalTransferClient`, `TransferForegroundService` (`dataSync`), Room history, DataStore preferences |
| **Independent Web PWA** | `web/` | Browser **Sender + Receiver + History** compatible with Protocol v1.0 | Vite, TypeScript, CSS Liquid Glass (Light/Dark), `jsQR` lazy camera scanner, chunked upload (`/api/v1/upload/*`), File System Access streaming + bounded Blob fallback, pure-TS incremental SHA-256 (`sha256.ts`), Service Worker app-shell cache |
| **Shared Protocol Spec** | `docs/LOCAL_TRANSFER_PROTOCOL.md` | Protocol v1.0 contract (`/api/v1/*`) | Ephemeral 6-digit `SecureRandom` pairing, host Approve gate, `Range` download resume, chunked `X-Upload-Offset` uploads, SHA-256 verification |

---

## 2. Security & Privacy Model

- **Strict Local-Only Enforcement:** `LocalNetworkMonitor.isPrivateLanIpv4` (Android) and `isPrivateLanIpv4` (Web) accept only RFC 1918 (`10/8`, `172.16-31/12`, `192.168/16`), link-local `169.254/16`, and `127.0.0.1` loopback. `LocalTransferServer` binds strictly to the resolved local Wi-Fi IPv4 address (never `0.0.0.0`).
- **Least-Privilege Pairing:** Every session generates a fresh 6-digit code valid for 10 minutes with constant-time comparison, per-IP brute-force cooldown (5 failed attempts -> 60s lockout), and a max peer cap of 8. Knowing the code only opens a pairing request; the hosting Android user must explicitly tap **Approve** before any filenames, downloads, or upload slots are exposed.
- **HTTP Hardening:** Requests combining `Transfer-Encoding` and `Content-Length` are rejected (`400`); JSON bodies are capped (16 KB control / 32 KB upload init / 1 MB upload chunk); invalid `Host` or untrusted `Origin` headers return `403` (never wildcard `*` CORS); responses include `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **Integrity & Cleanup:** Streaming SHA-256 verification runs end-to-end on both Android and Web (including plain LAN `http://` origins where `crypto.subtle` is absent). Incomplete, cancelled, or checksum-mismatched `.part` temporary files are immediately deleted.
- **Zero Persisted Secrets:** Session tokens stay strictly in RAM; URL query parameters (`?code=...&sid=...`) are immediately scrubbed via `history.replaceState`.

---

## 3. Quick Start: Build & Test

### Android App
```bash
# Run JVM unit + LocalTransferServer HTTP security tests
./gradlew :app:testDebugUnitTest --tests "com.example.DropLinkUnitTest"

# Build debug APK (uses AGP auto-generated debug signing; no committed debug.keystore required)
./gradlew :app:assembleDebug
```
*(Note: `ExampleRobolectricTest` uses `@Config(sdk = [36])` and requires online Maven Central access on first run to cache Robolectric's SDK 36 runtime JAR. See `docs/ANDROID_RELEASE.md` for release AAB/APK signing.)*

### Independent Web Client (`web/`)
```bash
cd web
npm ci
npm test        # Vitest suite (SHA-256, LAN checks, QR/URL parse, Range resume, chunked upload, PWA config)
npm run build   # Type-check + production bundle -> web/dist/
```
*(See `docs/WEB_DEPLOYMENT.md` for GitHub Pages and static host deployment.)*

---

## 4. Platform Limitations & Honest Disclosures

- **Browser TCP Listening Limitation:** Browsers cannot bind raw listening TCP/HTTP servers or advertise mDNS/NSD records on local Wi-Fi without cloud relays (prohibited by DropLink). When sending from a browser, the DropLink Android Receiver hosts the local Wi-Fi session (`Receive Files → Show Receive Code & QR`) and the browser uploads verified chunks directly over LAN.
- **HTTPS Mixed Content:** When the independent web client is served over `https://` (`https://itsabuzzzz.github.io/Drop-link-/`), browsers block `fetch()` to `http://192.168.x.x`. The web UI detects this and offers a one-tap link directly to the Android host's local Wi-Fi HTTP page (`http://<ip>:<port>/?v=1&code=<code>`).
- **iPhone Safari:** Locking the phone or switching apps pauses active Safari transfers; browsers without `showSaveFilePicker` cap in-memory fallback downloads at 250 MB.
- **Router AP / Client Isolation:** Guest or public Wi-Fi networks often block peer-to-peer LAN traffic (`Client Isolation`). Use a private home Wi-Fi or personal phone hotspot if devices cannot reach each other.

---

## 5. Additional Documentation

- [`docs/REPOSITORY_AUDIT.md`](docs/REPOSITORY_AUDIT.md) — Initial audit findings and security/reliability fixes
- [`docs/LOCAL_TRANSFER_PROTOCOL.md`](docs/LOCAL_TRANSFER_PROTOCOL.md) — Protocol v1.0 endpoints, headers, and integrity flow
- [`docs/DEVICE_TEST_MATRIX.md`](docs/DEVICE_TEST_MATRIX.md) — Executed automated tests vs. pending physical device QA
- [`docs/ANDROID_RELEASE.md`](docs/ANDROID_RELEASE.md) — Android build, keystore signing, and Play policy checklist
- [`docs/WEB_DEPLOYMENT.md`](docs/WEB_DEPLOYMENT.md) — Web PWA deployment (GitHub Pages, Cloudflare, Netlify, Vercel)
