# DropLink Local Transfer Protocol (v1.0)

**Status:** Active (`protocolVersion = "1.0"`)  
**Transport:** Direct peer-to-peer HTTP/1.1 over local Wi-Fi / LAN / Phone Hotspot only  
**Cloud / Internet Relay:** Strictly prohibited

---

## 1. Architectural Roles & Platform Reality

DropLink strictly transfers files over the **same local network** (RFC 1918 IPv4: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, or `169.254.0.0/16` link-local).

| Sender | Receiver | Supported? | Mechanism |
|---|---|---|---|
| **Android App** | **Android App** | Yes | Android Sender runs `LocalTransferServer` bound to LAN IPv4 + NSD `_droplink._tcp.`. Android Receiver discovers via NSD, scans QR, or enters IP + 6-digit code and streams via `LocalTransferClient`. |
| **Android App** | **Independent Web App / iPhone Safari / Desktop Browser** | Yes (local HTTP / LAN context) | Android Sender hosts `LocalTransferServer` (`mode = "send"`) on local Wi-Fi (`http://<lan-ip>:<port>`). Browser connects directly with 6-digit code + sender approval and streams files via Fetch / File System Access API / Blob fallback. |
| **Independent Web App / Browser** | **Android App** | Yes (local HTTP / LAN context) | Android Receiver hosts `LocalTransferServer` (`mode = "receive"` via Receive Files → Show Receive Code & QR). Browser connects with 6-digit code + receiver approval and uploads 256 KB verified chunks to `/api/v1/upload/*`. |
| **Browser** | **Browser** | Yes (WebRTC DataChannel) | Browser Sender (`WebRtcSendSessionHost`, `dlo1:`) and Browser Receiver (`WebRtcReceiveSessionHost`, `dlr1:` + **GET FILE**) exchange SDP, trickle ICE candidates, and 6-digit codes via QR, same-browser `BroadcastChannel`, or an optional ephemeral WebSocket (`/api/signal/ws`) + HTTP (`/api/signal/*`) server (metadata-only, `<= 32 KB`, zero file storage). WebRTC uses configurable public STUN (`stun.l.google.com:19302`) and optional user/deployer TURN relays; files transfer directly P2P over ordered binary DataChannels with SHA-256 verification. |
| **Different Wi-Fi / Cellular / Remote IP (Android HTTP)** | Any | **Rejected** | Non-LAN HTTP addresses are rejected on both Android client/server and the web UI validator. |

### Direct LAN Navigation Note for Public HTTPS Web Hosting
When the independent web app is loaded from an `https://` origin (such as `https://itsabuzzzz.github.io/Drop-link-/`), browsers block background `fetch()` calls from `https://` to a plain `http://192.168.x.x` LAN Android host.  
**Behavior:**
1. Browser-to-browser transfers work directly over `https://` via WebRTC DataChannels (no mixed-content issue; same-Wi-Fi/standard NATs connect via STUN, while symmetric NATs require configuring an explicit TURN relay in Settings).
2. When explicitly connecting from the HTTPS web app to an Android LAN IP (`192.168.x.x:53318`), the Web UI navigates directly to the Android host's `http://<lan-ip>:<port>/?v=1&code=...` (or `&mode=receive`) URL so 100% of LAN traffic runs natively on local Wi-Fi.

---

## 2. Discovery & Pairing

### 2.1 Android NSD (mDNS)
- Service Type: `_droplink._tcp.`
- TXT Attributes:
  - `v`: `"1.0"`
  - `name`: UTF-8 device name (max 28 bytes)
  - `type`: `"Android"`
  - `sid`: Short session identifier prefix (12 chars)
  - `mode`: `"send"` or `"receive"`

### 2.2 QR Code & Session URL Format
```text
http://<lan-ipv4>:<port>/?v=1&sid=<sessionId>&code=<6-digit-code>[&mode=receive]
```
- `code` is generated via `SecureRandom` (`000000`–`999999`), valid for **10 minutes** (`600,000 ms`), and valid only for the active single session.
- **Least-Privilege Rule:** Knowing `code` alone NEVER grants file access or upload access. It only allows requesting pairing; the hosting Android user must explicitly tap **Approve** before any file list, download stream, or upload endpoint is unlocked.
- On the Web client, query parameters (`code`, `sid`, `mode`) are immediately scrubbed from the browser address bar via `history.replaceState` after parsing into in-memory state.

---

## 3. HTTP Endpoints (`/api/v1/*` + `/` compatibility)

Per-endpoint request body limits: **16,384 bytes** for standard JSON control endpoints, **32,768 bytes** for `/api/v1/upload/init`, and **1,048,576 bytes (1 MB)** per `/api/v1/upload/chunk/{index}` slice. Requests combining `Transfer-Encoding` and `Content-Length` are rejected with `400 Bad Request`. Non-local `Host` headers or untrusted `Origin` headers are rejected with `403 Forbidden`.

### 3.1 `GET /api/v1/info` (and `GET /api/info`)
Public session status check (unauthenticated, exposes **no** filenames, sizes, or tokens).
- **Response `200 OK`**:
```json
{
  "protocolVersion": "1.0",
  "deviceName": "Pixel 8",
  "platform": "Android",
  "mode": "send",
  "active": true,
  "remainingSec": 542
}
```

### 3.2 `POST /api/v1/auth` (and `POST /api/auth`)
Verifies the 6-digit pairing code and registers a pending peer awaiting host approval.
- **Request**:
```json
{
  "protocolVersion": "1.0",
  "code": "482910",
  "peerName": "iPhone Safari",
  "peerPlatform": "iOS Safari"
}
```
- **Security Controls**:
  - Constant-time comparison (`MessageDigest.isEqual`).
  - Per-IP rate limit: max **5** failed attempts within 60 seconds -> **60-second lockout** (`429 Too Many Requests`).
  - Max 8 peer entries per session to prevent state exhaustion.
  - Expired session -> `410 Gone`.
- **Response `200 OK`**:
```json
{
  "protocolVersion": "1.0",
  "token": "<24-byte-base64url-token>",
  "peerId": "<9-byte-base64url-id>",
  "expiresAtMs": 1795803000000
}
```

### 3.3 `GET /api/v1/session` (and `GET /api/session`)
- **Headers**: `Authorization: Bearer <token>`
- **Response `200 OK`**:
  - Before host approval: `"approved": false`, `"status": "pending"`, `"files": []`.
  - After host approval: `"approved": true`, `"status": "approved" | "paused" | "cancelled"`, and `"files"` (populated when `mode = "send"`):
```json
{
  "protocolVersion": "1.0",
  "status": "approved",
  "approved": true,
  "mode": "send",
  "remainingSec": 542,
  "deviceName": "Pixel 8",
  "files": [
    {
      "index": 0,
      "name": "vacation.mp4",
      "sizeBytes": 48291840,
      "mimeType": "video/mp4",
      "extension": "mp4",
      "sha256": "e3b0c44298fc1c149afbf4c8996fb924..."
    }
  ]
}
```

### 3.4 `GET /api/v1/file/{index}` (and `GET /api/file/{index}`)
Streams file bytes in bounded chunks directly from `ContentResolver` (never buffered fully in RAM).
- **Headers**: `Authorization: Bearer <token>`, optional `Range: bytes=<start>-<end?>`
- **Access Gates**: Valid token + session active & not expired + `peer.approved == true` + not rejected/cancelled (`410 Gone`) + not paused (`423 Locked`).
- **Range Validation**:
  - Invalid syntax, `start < 0`, `start >= fileSize`, or `end < start` -> `416 Range Not Satisfiable`.
  - Valid partial range -> `206 Partial Content` with `Content-Range: bytes <start>-<end>/<total>`.
- **Integrity Headers**:
  - `X-File-SHA256: <hex>`
  - `Content-Disposition: attachment; filename="..."` (sanitized)
  - `X-Content-Type-Options: nosniff`

### 3.5 `POST /api/v1/receiver-action` (and `POST /api/receiver-action`)
- **Headers**: `Authorization: Bearer <token>`
- **Body**: `{ "action": "accept" | "reject" | "pause" | "resume" | "complete" | "cancel" }`
- `reject` / `cancel` are allowed even before transfer begins so receiver can cleanly decline.

### 3.6 Browser/Peer -> Android Receiver Upload Endpoints (`mode = "receive"`)
All upload endpoints require `serverMode == "receive"`, valid Bearer token, and `peer.approved == true` (`403 Forbidden` before receiver approval).

1. **`POST /api/v1/upload/init` (and `POST /api/upload/init`)**
   - **Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json` (max 32 KB)
   - **Body**: `{ "protocolVersion": "1.0", "files": [{ "name": "...", "sizeBytes": 1234, "mimeType": "...", "sha256": "<64-hex>" }] }` (1–64 files)
   - **Checks**: Verifies declared total + 32 MB headroom against `availableStorageProvider()` (`507 Insufficient Storage` if low). Initializes isolated `.part` temp files.
   - **Response `200 OK`**: `{ "protocolVersion": "1.0", "ok": true, "fileCount": 1, "maxChunkBytes": 1048576 }`
2. **`POST /api/v1/upload/chunk/{index}` (and `POST /api/upload/chunk/{index}`)**
   - **Headers**: `Authorization: Bearer <token>`, `X-Upload-Offset: <long>`
   - **Body**: Raw binary chunk (`<= 1,048,576` bytes; web client slices 256 KB per request).
   - **Responses**:
     - `200 OK`: `{ "ok": true, "bytesWritten": <long>, "totalBytes": <long> }`
     - `409 Conflict`: `{ "error": "Offset mismatch", "expectedOffset": <long> }` (allows deterministic resync)
     - `413 Payload Too Large`: chunk exceeds declared file size or max chunk limit
     - `423 Locked`: transfer paused on receiver
3. **`POST /api/v1/upload/finish/{index}` (and `POST /api/upload/finish/{index}`)**
   - Verifies exact byte length and full file SHA-256 against the declared digest.
   - On mismatch: deletes `.part` file immediately and returns `422 Unprocessable Entity`.
   - On match: commits atomically to `Downloads/DropLink` (with filename collision disambiguation), deletes `.part`, and returns `200 OK` `{ "ok": true, "verified": true, "sha256": "...", "savedUri": "..." }`.
4. **`POST /api/v1/upload/cancel` (and `POST /api/upload/cancel`)**
   - Cancels the upload session and cleans up any temporary `.part` files.

---

## 4. Integrity & Resume Rules
1. Sender pre-computes streaming SHA-256 over 64 KB (Android) or 256 KB (Browser) buffers before initiating transfer.
2. Receiver streams incoming bytes to a private unique `.part` temporary file (Android) or streaming `FileSystemWritableFileStream` / bounded chunk assembly (Browser), computing SHA-256 incrementally.
3. Completion is signaled **only** when `bytesWritten == expectedSizeBytes` **and** `computedSha256.equals(expectedSha256, ignoreCase = true)`.
4. Any mismatch, incomplete length, cancellation, or expiry immediately deletes temporary `.part` files and reports failure.
5. On Android, duplicate filenames in `Downloads/DropLink` are disambiguated (`name (1).ext`) and committed atomically via `MediaStore.Downloads.IS_PENDING = 0`.
