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

Optional cross-device ephemeral signaling server (for 6-digit code pairing between separate browsers without scanning both Reply QRs):
```bash
node signaling/server.mjs   # Listens on PORT || 8787 (/api/signal/*, metadata-only, zero file storage)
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
VITE_BASE_PATH=/ npm run build
```

- **Build command:** `VITE_BASE_PATH=/ npm run build`
- **Publish directory:** `web/dist`
- **Headers recommendation:**
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`

## 4. Browser Pairing & Streaming Architecture

1. **Browser-to-Browser (Two-Way Send & Receive via WebRTC DataChannels):**
   - **Send (`#/send`):** Generates a Send QR (`dlo1:...`), fresh 6-digit code, and live LAN IP metadata (when visible to the browser). Receiver connects via QR scan, same-browser `BroadcastChannel`, or optional HTTP signaling server (`Settings → Cross-Device Signaling`).
   - **Receive (`#/receive`):** Automatically creates a Receive Session (`dlr1:...`, Large QR, unique 6-digit Receive Code, honest Session ID/URL with zero fabricated IP:Port) plus a single prominent **`GET FILE`** action and Sender QR/code connect card.
2. **Browser-to-Android LAN Interoperability (HTTPS -> HTTP):**
   - When connecting from `https://itsabuzzzz.github.io/Drop-link-/` to an Android LAN IP (`http://192.168.x.x:53318`), background `fetch()` is blocked by browser Mixed Content policy, so DropLink navigates directly to the Android host's local HTTP URL without showing warning cards.
3. **iPhone Safari & Memory Fallback:**
   - Locking the iPhone screen or switching apps pauses active Safari transfers. Keep the tab open until completion appears.
   - When `showSaveFilePicker` / `showDirectoryPicker` are available (Desktop Chrome/Edge), received files stream directly to disk (`WebRtcFileSink`) with minimal RAM usage. Browsers without File System Access enforce a clean **250 MB** in-memory fallback limit.

## 5. Support

Need help with DropLink? Contact `hello.ahmad.digital@gmail.com` for setup, connection, transfer, or bug-report assistance.
