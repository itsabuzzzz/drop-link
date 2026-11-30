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
| **Independent Web PWA** | `web/` | Two-way browser **Send + Receive** (`WebRTC DataChannel` with STUN/optional TURN + Protocol v1.0 `/api/v1/*` with Android APK) + History + Settings | Vite, TypeScript, CSS Liquid Glass (Auto/Light/Dark), `jsQR` lazy camera scanner, `qrcode` QR generator, `WebRtcSendSessionHost`, `WebRtcReceiveSessionHost`, File System Access streaming + 250 MB Blob fallback, pure-TS incremental SHA-256 (`sha256.ts`), Service Worker app-shell cache |
| **Ephemeral Signaling Server (Optional)** | `signaling/` | Optional WebSocket (`ws://`/`wss://`) + HTTP SDP, trickle ICE & 6-digit pairing metadata server (`0` file storage, `32 KB` cap, 10m TTL, brute-force `429`) | Zero-dependency Node 20+ ESM (`node:http`, `node:crypto`, RFC 6455 WS), `/api/signal/ws` & `/api/signal/*` endpoints |
| **Shared Protocol Spec** | `docs/LOCAL_TRANSFER_PROTOCOL.md` | Protocol v1.0 contract (`/api/v1/*`) + WebRTC P2P pairing | Ephemeral 6-digit CSPRNG pairing, host Approve/Accept gate, `Range` download resume, chunked `X-Upload-Offset` uploads, SHA-256 verification |

---

## 2. Security & Privacy Model

- **Strict Local-Only HTTP Enforcement:** `LocalNetworkMonitor.isPrivateLanIpv4` (Android) and `isPrivateLanIpv4` (Web) accept only RFC 1918 (`10/8`, `172.16-31/12`, `192.168/16`), link-local `169.254/16`, and `127.0.0.1` loopback for LAN HTTP transfers. `LocalTransferServer` binds strictly to the resolved local Wi-Fi IPv4 address (never `0.0.0.0`).
- **Least-Privilege Pairing:** Every session generates a fresh 6-digit code valid for 10 minutes with constant-time comparison, per-IP brute-force cooldown (5 failed attempts -> 60s lockout), and a max peer cap of 8. Knowing the code only opens a pairing request; the hosting user must explicitly tap **Approve** before any filenames, downloads, or upload slots are exposed.
- **Signaling & Credential Hygiene:** `signaling/server.mjs` rejects untrusted `Origin` headers (`403`), caps HTTP & WebSocket payloads at 32 KB, rejects any `fileData`/`blob`/`chunk` keys, and stores zero file bytes. Browser ICE preferences save STUN URLs, optional TURN URL, and optional TURN username in `localStorage`, while any TURN credential stays strictly in session memory (or build-time deployer env) and is never persisted to `localStorage`.
- **Integrity & Cleanup:** Streaming SHA-256 verification runs end-to-end on both Android and Web (including plain LAN `http://` origins where `crypto.subtle` is absent). Incomplete, cancelled, or checksum-mismatched `.part` temporary files are immediately deleted.
- **Zero Persisted Session Tokens:** Session tokens stay strictly in RAM; URL query parameters (`?code=...&sid=...`) are immediately scrubbed via `history.replaceState`.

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
npm test        # Vitest suite (60 tests: protocol, localSession + rtcConfig, WebSocket + HTTP signaling & two-way P2P E2E)
npm run build   # Type-check + production bundle -> web/dist/
```
*(See `docs/WEB_DEPLOYMENT.md` for GitHub Pages, static hosting, and WebSocket signaling deployment.)*

---

## 4. Platform Limitations & Honest Disclosures

- **Browser-to-Browser & Browser-to-Android Architecture:** Browsers cannot bind raw listening TCP/HTTP servers or advertise mDNS/NSD records. Between two browsers, DropLink uses **WebRTC DataChannels** paired via QR (`dlo1:` / `dlr1:`), same-browser `BroadcastChannel`, or the optional ephemeral `/api/signal/ws` WebSocket + `/api/signal/*` HTTP server that handles metadata only and rejects all file/chunk fields (`0` cloud file storage). Between a browser and the Android APK, DropLink uses Protocol v1.0 HTTP over local Wi-Fi.
- **STUN & Symmetric NAT / Strict Firewalls:** Browser-to-Browser WebRTC uses configurable public STUN (`stun:stun.l.google.com:19302`, `stun:stun1.l.google.com:19302`) for direct P2P traversal. Same-Wi-Fi and standard NATs connect directly; symmetric NATs or strict corporate firewalls require configuring an explicit TURN relay in **Settings → WebRTC ICE / STUN & Optional TURN** (or `VITE_TURN_URL` at build time).
- **HTTPS -> Local HTTP Direct Link:** When running on `https://` (`https://itsabuzzzz.github.io/Drop-link-/`), browsers block background `fetch()` calls to a plain `http://192.168.x.x` Android LAN host. When targeting an Android LAN IP, the Web UI navigates directly to the Android host's local HTTP endpoint (`http://<ip>:<port>/?v=1&code=<code>`) without orange warning cards.
- **iPhone Safari:** Locking the phone or switching apps pauses active Safari transfers; browsers without `showSaveFilePicker` cap in-memory fallback downloads at 250 MB.
- **Router AP / Client Isolation:** Guest or public Wi-Fi networks often block peer-to-peer LAN traffic (`Client Isolation`). Use a private home Wi-Fi or personal phone hotspot if devices cannot reach each other.

---

## 5. Additional Documentation

- [`docs/REPOSITORY_AUDIT.md`](docs/REPOSITORY_AUDIT.md) — Initial audit findings and security/reliability fixes
- [`docs/LOCAL_TRANSFER_PROTOCOL.md`](docs/LOCAL_TRANSFER_PROTOCOL.md) — Protocol v1.0 endpoints, headers, and integrity flow
- [`docs/DEVICE_TEST_MATRIX.md`](docs/DEVICE_TEST_MATRIX.md) — Executed automated tests vs. pending physical device QA
- [`docs/ANDROID_RELEASE.md`](docs/ANDROID_RELEASE.md) — Android build, keystore signing, and Play policy checklist
- [`docs/WEB_DEPLOYMENT.md`](docs/WEB_DEPLOYMENT.md) — Web PWA deployment (GitHub Pages, Cloudflare, Netlify, Vercel)
