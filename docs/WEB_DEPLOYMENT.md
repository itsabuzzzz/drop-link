# DropLink Independent Web Client Deployment Guide

The `web/` directory is a standalone Vite + TypeScript Progressive Web App (PWA) compatible with **DropLink Local Transfer Protocol v1.0** (`/api/v1/*`). It contains **zero cloud file storage, signaling servers, or TURN relays**.

## 1. Local Development, Testing & Production Build

Requires **Node.js 20+** (verified on Node `v22.23.4`):

```bash
cd web
npm ci
npm test        # Runs Vitest suite (SHA-256, LAN checks, URL parser, Range resume, client verification)
npm run build   # Runs tsc --noEmit + Vite production build into web/dist/
npm run preview # Previews the built bundle locally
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

## 4. Important Browser & Mixed-Content Limitations

1. **HTTPS -> Local HTTP Mixed Content (GitHub Pages / Cloudflare / Netlify):**
   When users open the public HTTPS site, modern browsers (especially iPhone Safari and Chromium) block background `fetch()` calls from `https://` to a plain `http://192.168.x.x:53318` Android host.
   - **Built-in behavior:** DropLink's web client detects this immediately and provides a one-tap **"Open Sender Local Page"** or **"Open Receiver Local Page"** button (`http://<lan-ip>:<port>/?v=1&code=<code>`), opening the Android host's local Wi-Fi portal directly with 100% local traffic.
2. **Sending & Receiving Architecture:**
   Web browsers cannot open listening TCP/HTTP servers or advertise mDNS/NSD records on local Wi-Fi without cloud relays (prohibited by DropLink). Therefore:
   - **Web Receive:** Connects to an Android Sender (`mode=send`) and streams verified files directly over Wi-Fi.
   - **Web Send:** Connects to an Android Receiver hosting a receive session (`mode=receive` via **Receive Files → Show Receive Code & QR**) and streams 256 KB SHA-256-verified chunks directly over Wi-Fi.
3. **iPhone Safari & Memory Fallback:**
   - Locking the iPhone screen or switching apps pauses active Safari transfers. Keep the tab open until completion appears.
   - Browsers without File System Access streaming (`showSaveFilePicker`) buffer downloaded bytes cleanly up to a **250 MB** limit before saving. Larger multi-GB transfers should use the native Android app or desktop Chrome/Edge.

## 5. Support

Need help with DropLink? Contact `hello.ahmad.digital@gmail.com` for setup, connection, transfer, or bug-report assistance.
