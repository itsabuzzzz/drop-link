# DropLink Device & Network Test Matrix

**Honesty & Verification Policy:**  
This matrix strictly separates **automated checks executed in this environment** from **physical-device / live-network tests that have not yet been executed** because no physical Android, iPhone, or Wi-Fi router hardware is attached to this container.

---

## 1. Automated Verification Already Executed

| Check | Command | Scope Covered | Status |
|---|---|---|---|
| **Android JVM & Robolectric Tests** | `./gradlew :app:testDebugUnitTest --no-daemon` | `SecuritySessionManager` (6-digit CSPRNG code, 10-min expiry, 5-attempt lockout, peer approval/rejection); `LocalNetworkMonitor.isPrivateLanIpv4` (LAN vs remote rejection); ZXing QR encoding; `LocalFileHelper` sanitization, collision resolution, SHA-256; `WebPortalHtml` escaping & upload UI; real `LocalTransferServer` socket tests for both download mode (`Origin` `403`, smuggling `400`, pre-approval `403`, `Range` `206`/`416`, `X-File-SHA256`) and upload-host mode (`403` pre-approval gate, chunked `X-Upload-Offset`, `409` offset mismatch, `200 verified=true`, `422` SHA-256 mismatch `.part` deletion); `ExampleUnitTest`; `ExampleRobolectricTest` (`@Config(sdk = [36])` Android resource verification) | Executed & Passed (9 tests: 7 `DropLinkUnitTest` + 1 `ExampleUnitTest` + 1 `ExampleRobolectricTest`) |
| **Android Clean Debug APK Build** | `./gradlew clean --no-daemon && ./gradlew :app:assembleDebug --no-daemon` | Full clean build using AGP auto-generated `debug` signing config (`signingConfigs.getByName("debug")`, no committed `debug.keystore` required); produces `app/build/outputs/apk/debug/app-debug.apk` | Executed & Passed (exit 0; ~22 MB APK) |
| **Web Client & Signaling Tests** | `npm --prefix web test` | `protocol.test.ts` (30 tests: SHA-256, RFC1918 checks, QR/URL parsing, Range resume, chunked upload `409`/`422`/`403`/`507`, 250 MB cap, 0-byte integrity, `429` lockout); `localSession.test.ts` (10 tests: Auto/Light/Dark theme, CSPRNG codes, SDP candidate extraction/compaction, QR generation, `Send Files`, `Copy Pairing Link`, `GET FILE`, `Download File`, removal of orange warning UI, STUN/TURN `rtcConfig.ts` memory-only credential boundary); `signalingAndTwoWay.test.ts` (20 tests: live `signaling/server.mjs` HTTP + RFC 6455 WebSocket `/api/signal/ws`, `ping`/health, trickle ICE relay, `peer-disconnected` & `session-expired` pushes, Website Send ↔ Receive bidirectional P2P DataChannel transfers over WS+HTTP, `WebRtcReceiveSessionHost` incoming Accept/Reject, FileSystemWritable streaming vs 250 MB fallback, 0-byte & batch dedup, SHA-256 corruption abort, 10m expiry, HTTP & WS `429` brute-force lockout, 32 KB/zero-file-storage enforcement, WS `Origin` `403`, Android Protocol v1.0 check) | Executed & Passed (60 tests across 3 files) |
| **Web Production Build** | `VITE_BASE_PATH=/Drop-link-/ npm --prefix web run build` | `tsc --noEmit` + Vite production PWA bundle (`web/dist/` with base `/Drop-link-/`, `.nojekyll`, `404.html`, `sw.js`, `manifest.webmanifest`, official DropLink logo assets) | Executed & Passed (exit 0) |

---

## 2. Physical Device & Live Wi-Fi Tests Required Before Public Release

| ID | Scenario | Devices / Network | Expected Behavior | Status |
|---|---|---|---|---|
| **DT-01** | Android -> Android via NSD Auto-Discovery | 2 Android phones on same home/office Wi-Fi | Receiver lists `_droplink._tcp.` peer automatically; 6-digit code + Sender Approve required before file list appears | **Pending Physical QA** |
| **DT-02** | Android -> Android via QR Code Scan | 2 Android phones (CameraX scanner) | Scanning `http://<lan-ip>:<port>/?v=1&sid=...&code=...` fills IP + code, verifies `/api/v1/auth`, requires Sender Approve | **Pending Physical QA** |
| **DT-03** | Android -> Android via Manual IP + 6-Digit Code | 2 Android phones on same Wi-Fi | Manual IP + code pairs cleanly without NSD (e.g., if mDNS multicast is filtered) | **Pending Physical QA** |
| **DT-04** | Phone Hotspot Mode (No Router) | Android A hotspot -> Android B or iPhone | Works when Android A or B runs hotspot (`192.168.43.x` / `172.20.10.x` RFC 1918) | **Pending Physical QA** |
| **DT-05** | Android -> iPhone Safari (`http://<ip>:<port>/`) | Android sender + iPhone Safari on same Wi-Fi | Opens local sender portal, authenticates, previews files, downloads with pure-TS SHA-256 verification | **Pending Physical QA** |
| **DT-06** | Independent Web App (GitHub Pages HTTPS) -> Android LAN | HTTPS site -> Android sender/receiver on LAN | Direct navigation to the Android host's HTTP LAN URL without orange warning cards; Website ↔ Website runs P2P over WebRTC directly on HTTPS | **Pending Physical QA** |
| **DT-07** | Android -> Desktop Chrome / Edge (Web Client over HTTP) | Android sender + Mac/Windows Chrome/Edge | `showSaveFilePicker()` streams directly to disk without buffering multi-hundred-MB files in RAM | **Pending Physical QA** |
| **DT-08** | Multi-File Mixed Batch + Duplicate Filenames | Android -> Android | Photos, PDFs, ZIPs save to `Downloads/DropLink`; duplicate names become `file (1).ext` without overwrite | **Pending Physical QA** |
| **DT-09** | Large File Transfer (> 500 MB) + Pause/Resume | Android -> Android & Desktop Chrome | Streamed chunk-by-chunk with low heap usage; Pause (`423`) and Resume (`Range`) recover cleanly | **Pending Physical QA** |
| **DT-10** | iPhone Safari Memory Limit & Screen Lock | Android sender + iPhone Safari | Files > 250 MB show honest memory-fallback warning; locking screen pauses tab transfer without corrupting storage | **Pending Physical QA** |
| **DT-11** | Receiver Reject / Mid-Transfer Cancel | Android <-> Android / Web | `.part` temp files deleted immediately; sender session terminates cleanly; no partial file committed to `Downloads` | **Pending Physical QA** |
| **DT-12** | Wrong Code Brute-Force Lockout | Any sender + peer | 5 wrong codes from same IP trigger 60-second `429 Too Many Requests` cooldown | **Pending Physical QA** |
| **DT-13** | Different Subnets / Cellular / VPN / AP Isolation | Sender on Wi-Fi A, Receiver on Cellular/Guest Wi-Fi | Public IPs blocked locally; router AP/Client Isolation triggers helpful isolation troubleshooting hint | **Pending Physical QA** |
| **DT-14** | Android Background Transfer & Low Storage | Android foreground service (`dataSync`) | Notification stays visible while app is backgrounded; < 32 MB headroom blocks start cleanly | **Pending Physical QA** |
