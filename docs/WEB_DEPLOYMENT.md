# DropLink Independent Web Client Deployment Guide

The `web/` directory is a standalone Vite + TypeScript Progressive Web App (PWA) supporting both **Browser-to-Browser WebRTC DataChannel transfers** and **Browser-to-Android Protocol v1.0 (`/api/v1/*`) transfers** with **zero cloud file storage**.

## 1. Local Development, Testing & Production Build

Requires **Node.js 20+** (verified on Node `v22.23.4`):

```bash
cd web
npm ci
npm test        # Runs Vitest suite (protocol, localSession, signalingAndTwoWay E2E tests)
npm run build   # Runs tsc --noEmit + Vite production build into web/dist/
npm run preview # Previews the built bundle locally
```

Optional cross-device ephemeral signaling server (for real-time 6-digit code & trickle ICE pairing between separate browsers):
```bash
cp signaling/.env.example signaling/.env   # Optional; configure PORT, HOST, SESSION_TTL_MS, ALLOWED_ORIGINS
npm --prefix signaling start               # Listens on PORT || 8787 (WS: /api/signal/ws, HTTP: /api/signal/*, zero file storage)
```

## 2. GitHub Pages Deployment (Default Configured Base `/Drop-link-/`)

`web/vite.config.ts` defaults to:

```ts
base: process.env.VITE_BASE_PATH ?? '/Drop-link-/'
```

1. Push the repository to GitHub (e.g., `Drop-link-`).
2. In GitHub repository settings: **Settings -> Pages -> Build and deployment -> Source: GitHub Actions**.
   > **Important:** If **Source** remains set to **Deploy from a branch** (`main` / `/ (root)`), GitHub's built-in `pages build and deployment` (`jekyll-build-pages`) will continue rendering `README.md` as the homepage and overwrite the `Deploy Web Client to GitHub Pages` workflow output. Switching **Source** to **GitHub Actions** and re-running **Deploy Web Client to GitHub Pages** immediately publishes `web/dist/index.html` as the live homepage.
3. The workflow `.github/workflows/deploy-web-pages.yml` automatically tests, builds `web/dist/` (including `.nojekyll`, `404.html`, `sw.js`, and `manifest.webmanifest`), and deploys it as the live homepage at `https://itsabuzzzz.github.io/Drop-link-/` — never the root `README.md`.

## 3. Deploying to Cloudflare Pages, Netlify, Vercel, or Root Custom Domain

When serving from domain root `/` instead of `/Drop-link-/`, set `VITE_BASE_PATH=/`:

```bash
cd web
cp .env.example .env.local   # Optional: set VITE_SIGNALING_URL, VITE_STUN_URLS, VITE_TURN_URL
VITE_BASE_PATH=/ npm run build
```

- **Build command:** `VITE_BASE_PATH=/ npm run build`
- **Publish directory:** `web/dist`
- **Headers recommendation:**
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`

## 4. Deploying the Ephemeral Signaling Server (`signaling/`) for Cross-Device Web Pairing

GitHub Pages is static-only (`https://itsabuzzzz.github.io/Drop-link-/`), so cross-device 6-digit code pairing between two separate browsers (e.g., phone + laptop on different origins or devices) uses the lightweight Node 20+ server in `signaling/server.mjs` (`signaling/package.json` requires zero `npm install` packages).

- **Endpoints exposed:**
  - WebSocket: `wss://your-signaling-host/api/signal/ws` (real-time `create-session`, `join-session`, `peer-joined`, `host-reply`, `answer`, `ice-candidate`, `peer-disconnected`, `session-expired`)
  - HTTP fallback & health: `GET /api/signal/health`, `POST /api/signal/sessions`, `POST /api/signal/sessions/join`, `GET /api/signal/sessions/:id/host`, `GET /api/signal/sessions/:id/peer`, `POST /api/signal/sessions/:id/reply`, `DELETE /api/signal/sessions/:id`
- **Deploy options (pick any Node 20+ host with TLS `wss://` termination):**
  - **Render / Railway / Fly.io:** Set root directory to `signaling/`, start command `npm start`, health check `/api/signal/health`, and environment variables from `signaling/.env.example` (set `ALLOWED_ORIGINS=https://itsabuzzzz.github.io` if you deploy from a custom origin too).
  - **VPS + Nginx / Caddy reverse proxy:** Run `node signaling/server.mjs` behind TLS with WebSocket `Upgrade` / `Connection` headers forwarded to `127.0.0.1:8787`.
- **Connect the Web App:** Set `VITE_SIGNALING_URL=https://your-signaling-host` at build time (see `web/.env.example`) or enter `https://your-signaling-host` in **Settings → Cross-Device Signaling** and tap **Save & Test** (tests both WebSocket `/api/signal/ws` and HTTP `/api/signal/health`).

## 5. Browser Pairing, STUN/TURN & Streaming Architecture

1. **Browser-to-Browser (Two-Way Send & Receive via WebRTC DataChannels):**
   - **Send (`#/send`):** Generates a Send QR (`dlo1:...`), fresh 6-digit code, and live LAN IP metadata (when visible to the browser). Receiver connects via QR scan, same-browser `BroadcastChannel`, or WebSocket/HTTP signaling server (`Settings → Cross-Device Signaling`).
   - **Receive (`#/receive`):** Automatically creates a Receive Session (`dlr1:...`, Large QR, unique 6-digit Receive Code, honest Session ID/URL with zero fabricated IP:Port), displays a single prominent **`GET FILE`** action and Sender QR/code connect card, and provides explicit **`Download File`** buttons for received files on completion.
2. **STUN / Optional TURN ICE Traversal (`web/src/rtcConfig.ts`):**
   - Uses public STUN (`stun:stun.l.google.com:19302`, `stun:stun1.l.google.com:19302`) by default so same-Wi-Fi and standard NAT peers connect directly.
   - Symmetric NATs or strict corporate firewalls require configuring an explicit TURN relay in **Settings → WebRTC ICE / STUN & Optional TURN** (TURN credentials stay strictly in runtime memory and are never saved to `localStorage`).
3. **Browser-to-Android LAN Interoperability (HTTPS -> HTTP):**
   - When connecting from `https://itsabuzzzz.github.io/Drop-link-/` to an Android LAN IP (`http://192.168.x.x:53318`), background `fetch()` is blocked by browser Mixed Content policy, so DropLink navigates directly to the Android host's local HTTP URL without showing warning cards.
4. **iPhone Safari & Memory Fallback:**
   - Locking the iPhone screen or switching apps pauses active Safari transfers. Keep the tab open until completion appears.
   - When `showSaveFilePicker` / `showDirectoryPicker` are available (Desktop Chrome/Edge), received files stream directly to disk (`WebRtcFileSink`) with minimal RAM usage. Browsers without File System Access enforce a clean **250 MB** in-memory fallback limit.

## 6. Support

Need help with DropLink? Contact `hello.ahmad.digital@gmail.com` for setup, connection, transfer, or bug-report assistance.
