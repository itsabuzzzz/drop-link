package com.example.network

object WebPortalHtml {

    fun logoSvg(): String = """
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">
          <defs>
            <linearGradient id="dlSquircle" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#FFFFFF" />
              <stop offset="55%" stop-color="#F2F6FE" />
              <stop offset="100%" stop-color="#E3EEFF" />
            </linearGradient>
            <linearGradient id="dlRingA" x1="12" y1="36" x2="40" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#7CB8FF" stop-opacity="0.72" />
              <stop offset="50%" stop-color="#FFFFFF" stop-opacity="0.92" />
              <stop offset="100%" stop-color="#3898FF" stop-opacity="0.58" />
            </linearGradient>
            <linearGradient id="dlRingB" x1="24" y1="10" x2="54" y2="42" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.96" />
              <stop offset="55%" stop-color="#8BC4FF" stop-opacity="0.65" />
              <stop offset="100%" stop-color="#0A84FF" stop-opacity="0.62" />
            </linearGradient>
            <linearGradient id="dlArrows" x1="23" y1="20" x2="41" y2="44" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#3898FF" />
              <stop offset="100%" stop-color="#0A84FF" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#dlSquircle)" />
          <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="15.25" stroke="#C9DDF8" stroke-opacity="0.85" stroke-width="1.5" />
          <ellipse cx="27.5" cy="36.5" rx="14.5" ry="11.5" transform="rotate(-38 27.5 36.5)" fill="#FFFFFF" fill-opacity="0.46" stroke="url(#dlRingA)" stroke-width="2.1" />
          <ellipse cx="36.5" cy="27.5" rx="14.5" ry="11.5" transform="rotate(-38 36.5 27.5)" fill="#FFFFFF" fill-opacity="0.52" stroke="url(#dlRingB)" stroke-width="2.1" />
          <path d="M30.4 20.5L23.5 27.5H27.4V38.5H30.4V20.5Z" fill="url(#dlArrows)" />
          <path d="M33.6 43.5L40.5 36.5H36.6V25.5H33.6V43.5Z" fill="url(#dlArrows)" />
        </svg>
    """.trimIndent()

    fun manifestJson(): String = """
        {
          "name": "DropLink Local Transfer",
          "short_name": "DropLink",
          "start_url": "/",
          "display": "standalone",
          "background_color": "#F7F9FC",
          "theme_color": "#0A84FF",
          "description": "Same Wi-Fi local file sharing companion",
          "icons": [
            {
              "src": "/droplink-logo.svg",
              "sizes": "any",
              "type": "image/svg+xml"
            }
          ]
        }
    """.trimIndent()

    fun buildHtml(deviceName: String, mode: String = "send"): String {
        val escapedName = deviceName
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
        val safeMode = if (mode == "receive") "receive" else "send"
        val roleLabel = if (safeMode == "receive") "Receiver Host" else "Sender Host"
        return """
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />
  <meta name="theme-color" content="#F7F9FC" />
  <link rel="icon" type="image/svg+xml" href="/droplink-logo.svg" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <title>DropLink · Local Wi-Fi Sharing</title>
  <style>
    :root {
      --bg: linear-gradient(155deg, #F7F9FC 0%, #EDF3FB 52%, #E3EEFF 100%);
      --glow: rgba(10, 132, 255, 0.11);
      --surface: rgba(255, 255, 255, 0.78);
      --surface-elevated: rgba(255, 255, 255, 0.90);
      --surface-subtle: rgba(255, 255, 255, 0.92);
      --border: rgba(201, 221, 248, 0.70);
      --border-strong: rgba(10, 132, 255, 0.34);
      --accent: #0A84FF;
      --accent-soft: #EAF4FF;
      --ink: #0F172A;
      --ink-2: #334155;
      --muted: #475569;
      --ok: #10B981;
      --ok-soft: #E7F9F2;
      --err: #EF4444;
      --err-soft: #FEECEC;
    }
    *, *::before, *::after { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0; padding: 0; min-height: 100%; max-width: 100%; overflow-x: clip;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      color: var(--ink);
      background: radial-gradient(circle at 85% 12%, var(--glow), transparent 52%), var(--bg);
      background-attachment: fixed;
      -webkit-font-smoothing: antialiased;
    }
    body {
      display: flex; justify-content: center;
      padding: max(14px, env(safe-area-inset-top)) max(18px, env(safe-area-inset-right)) max(26px, env(safe-area-inset-bottom)) max(18px, env(safe-area-inset-left));
    }
    .shell { width: 100%; max-width: 580px; min-width: 0; display: flex; flex-direction: column; gap: 16px; }
    .header {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 16px; border-radius: 22px;
      background: var(--surface-elevated); border: 1px solid var(--border);
      box-shadow: 0 10px 26px rgba(11, 59, 140, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.95);
      backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
    }
    .brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .brand img { width: 44px; height: 44px; border-radius: 14px; display: block; flex-shrink: 0; box-shadow: 0 6px 16px rgba(10, 132, 255, 0.16); }
    .title { font-size: 20px; font-weight: 700; letter-spacing: -0.35px; line-height: 1.15; }
    .subtitle { font-size: 12px; color: var(--muted); margin-top: 2px; overflow-wrap: anywhere; }
    .pill {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 6px 12px; border-radius: 999px;
      background: var(--surface-elevated); border: 1px solid var(--border);
      font-size: 12px; font-weight: 600; color: var(--ink-2); white-space: nowrap;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); }
    .card {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: 26px; padding: 20px;
      box-shadow: 0 12px 28px rgba(11, 59, 140, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.95);
      backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
      display: flex; flex-direction: column; gap: 12px; min-width: 0;
    }
    h2 { margin: 0; font-size: 17px; font-weight: 650; letter-spacing: -0.25px; }
    p { margin: 0; font-size: 14px; color: var(--muted); line-height: 1.48; overflow-wrap: anywhere; }
    .summary-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; font-weight: 600; color: var(--ink-2); }
    .badge {
      display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 999px;
      font-size: 11.5px; font-weight: 650; background: var(--accent-soft); color: var(--accent);
      white-space: nowrap;
    }
    .badge-ok { background: var(--ok-soft); color: var(--ok); }
    input[type="tel"] {
      width: 100%; min-height: 54px; padding: 12px 14px; border-radius: 16px;
      border: 1px solid var(--border); background: var(--surface-subtle);
      font-size: 22px; font-weight: 700; letter-spacing: 6px; text-align: center;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: var(--ink); outline: none; font-variant-numeric: tabular-nums;
    }
    input[type="tel"]:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
    .dropzone {
      width: 100%; min-height: 128px; padding: 18px 14px; border-radius: 20px;
      border: 1.5px dashed var(--border-strong); background: var(--surface-subtle);
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      text-align: center; gap: 6px; cursor: pointer;
    }
    .dropzone.dragover, .dropzone:hover { border-style: solid; border-color: var(--accent); background: var(--accent-soft); }
    .btn-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .btn {
      flex: 1 1 auto; min-height: 48px; padding: 12px 16px;
      border-radius: 16px; border: 1px solid transparent; font-size: 14.5px; font-weight: 600;
      cursor: pointer; transition: transform .12s ease, background .14s ease;
    }
    .btn:active:not(:disabled) { transform: scale(0.985); }
    .btn:disabled { opacity: 0.48; cursor: not-allowed; }
    .btn-sm { min-height: 40px; padding: 8px 12px; border-radius: 12px; font-size: 13px; flex: 0 1 auto; }
    .btn-primary { background: var(--accent); color: #fff; box-shadow: 0 8px 18px rgba(10,132,255,0.22); }
    .btn-secondary { background: var(--surface-elevated); border-color: var(--border); color: var(--ink); }
    .btn-danger { background: var(--err-soft); border-color: rgba(239,68,68,0.28); color: var(--err); }
    .file-list { display: flex; flex-direction: column; gap: 8px; }
    .file-row {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 11px 12px; border-radius: 16px;
      background: var(--surface-elevated); border: 1px solid var(--border); min-width: 0;
    }
    .file-info { min-width: 0; flex: 1 1 auto; }
    .file-name { font-size: 13.5px; font-weight: 600; overflow-wrap: anywhere; word-break: break-word; line-height: 1.35; }
    .file-meta { font-size: 12px; color: var(--muted); margin-top: 2px; overflow-wrap: anywhere; }
    .remove-btn {
      width: 40px; height: 40px; border-radius: 50%; border: 1px solid var(--border);
      background: var(--surface-subtle); color: var(--muted); font-size: 16px; cursor: pointer; flex-shrink: 0;
    }
    .remove-btn:hover { color: var(--err); border-color: rgba(239,68,68,0.35); }
    .progress-wrap {
      width: 100%; height: 10px; border-radius: 999px;
      background: rgba(10,132,255,0.14); overflow: hidden;
    }
    .progress-bar {
      height: 100%; width: 0%; border-radius: 999px;
      background: var(--accent); transition: width .15s linear;
    }
    .notice {
      font-size: 12.5px; color: var(--ink-2); padding: 12px 14px;
      border-radius: 16px; background: var(--accent-soft); border: 1px solid var(--border);
      line-height: 1.45;
    }
    .err-box {
      padding: 12px 14px; border-radius: 16px; background: var(--err-soft);
      border: 1px solid rgba(239,68,68,0.32); color: var(--err);
      font-size: 13.5px; font-weight: 500; display: none; overflow-wrap: anywhere;
    }
    .ok-box {
      padding: 12px 14px; border-radius: 16px; background: var(--ok-soft);
      border: 1px solid rgba(16,185,129,0.32); color: var(--ok);
      font-size: 13.5px; font-weight: 500; display: none; overflow-wrap: anywhere;
    }
    .hidden { display: none !important; }
    .support { text-align: center; font-size: 12.5px; color: var(--muted); line-height: 1.5; }
    .support a { color: var(--accent); text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="header">
      <div class="brand">
        <img src="/droplink-logo.svg" alt="DropLink logo" width="40" height="40" />
        <div>
          <div class="title">DropLink</div>
          <div class="subtitle">$roleLabel: $escapedName</div>
        </div>
      </div>
      <div class="pill"><span class="dot"></span>Same Wi-Fi Only</div>
    </div>

    <div id="errBox" class="err-box" role="alert"></div>
    <div id="okBox" class="ok-box" aria-live="polite"></div>

    <div id="authCard" class="card">
      <h2>Enter 6-Digit Transfer Code</h2>
      <p>Local Wi-Fi session expires in 10 minutes. The host on $escapedName must approve your request before any file bytes move.</p>
      <input id="codeInput" type="tel" maxlength="6" inputmode="numeric" placeholder="000000" aria-label="6-digit transfer code" />
      <button id="connectBtn" class="btn btn-primary" type="button" onclick="verifyCode()">Connect &amp; Verify</button>
    </div>

    <div id="waitCard" class="card hidden" aria-live="polite">
      <div class="summary-row">
        <h2>Waiting for Approval</h2>
        <span id="waitExpiryBadge" class="badge">Pending</span>
      </div>
      <p>Ask the host on $escapedName to tap Approve.</p>
      <button id="cancelWaitBtn" class="btn btn-danger" type="button" onclick="cancelPairing()">Cancel Request</button>
    </div>

    <div id="receiveCard" class="card hidden">
      <div class="summary-row">
        <h2>Incoming Files</h2>
        <span id="rxExpiryBadge" class="badge">Active</span>
      </div>
      <p id="sessionMeta">Review files before saving to your device.</p>
      <div id="fileList" class="file-list"></div>
      <div id="decisionRow" class="btn-row">
        <button id="rejectBtn" class="btn btn-danger" type="button" onclick="rejectTransfer()">Reject</button>
        <button id="acceptBtn" class="btn btn-primary" type="button" onclick="acceptAndDownload()">Accept &amp; Save</button>
      </div>
      <div id="dlProgressBox" class="hidden" aria-live="polite" style="display:flex;flex-direction:column;gap:8px;">
        <div class="summary-row">
          <span id="dlStatus">Preparing...</span>
          <span id="dlPercent">0%</span>
        </div>
        <div class="progress-wrap"><div id="dlBar" class="progress-bar"></div></div>
        <div id="dlStats" class="file-meta"></div>
        <div class="btn-row">
          <button id="dlCancelBtn" class="btn btn-danger btn-sm" type="button" onclick="cancelDownload()">Cancel Download</button>
          <button id="dlRetryBtn" class="btn btn-secondary btn-sm hidden" type="button" onclick="acceptAndDownload()">Retry Download</button>
        </div>
      </div>
    </div>

    <div id="uploadCard" class="card hidden">
      <div class="summary-row">
        <h2>Send Files to $escapedName</h2>
        <span id="ulExpiryBadge" class="badge">Approved</span>
      </div>
      <p>Select one or more files to upload directly to $escapedName with SHA-256 verification.</p>
      <input id="uploadInput" type="file" multiple class="hidden" aria-label="Choose files to upload" />
      <div id="uploadDropzone" class="dropzone" tabindex="0" role="button" aria-label="Tap to choose or drag and drop files">
        <strong>Tap to Select Files or Drag &amp; Drop</strong>
        <span class="file-meta">Photos, videos, PDFs, ZIP archives, documents · up to 64 files</span>
      </div>
      <div id="uploadQueueBox" class="hidden" style="display:flex;flex-direction:column;gap:10px;">
        <div class="summary-row">
          <span id="uploadSummary">0 files</span>
          <div class="btn-row">
            <button id="addMoreBtn" class="btn btn-secondary btn-sm" type="button" onclick="document.getElementById('uploadInput').click()">Add More</button>
            <button id="clearQueueBtn" class="btn btn-secondary btn-sm" type="button" onclick="clearUploadQueue()">Clear All</button>
          </div>
        </div>
        <div id="uploadFileList" class="file-list"></div>
      </div>
      <button id="uploadStartBtn" class="btn btn-primary" type="button" onclick="startUpload()" disabled>Select Files to Upload</button>
      <div id="ulProgressBox" class="hidden" aria-live="polite" style="display:flex;flex-direction:column;gap:8px;">
        <div class="summary-row">
          <span id="ulStatus">Preparing...</span>
          <span id="ulPercent">0%</span>
        </div>
        <div class="progress-wrap"><div id="ulBar" class="progress-bar"></div></div>
        <div id="ulStats" class="file-meta"></div>
        <div class="btn-row">
          <button id="ulCancelBtn" class="btn btn-danger btn-sm" type="button" onclick="cancelActiveUpload()">Cancel Upload</button>
          <button id="ulMoreBtn" class="btn btn-secondary btn-sm hidden" type="button" onclick="resetUploadAfterDone()">Send More Files</button>
        </div>
      </div>
    </div>

    <div class="notice">
      <strong>Local Wi-Fi Notice:</strong> Keep this browser tab open during transfer. On iPhone Safari, switching apps or locking the screen pauses browser transfers.
    </div>
    <div class="support">
      Need help? <a href="mailto:hello.ahmad.digital@gmail.com">hello.ahmad.digital@gmail.com</a>
    </div>
  </div>

<script>
let authToken = null;
let sessionFiles = [];
let uploadQueue = [];
let uploadAbort = null;
let downloadAbort = null;
let remainingSec = null;
let expiryTicker = null;
let pollTimer = null;
const hostMode = '$safeMode';
const MAX_BATCH = 64;

function showError(msg) {
  const b = document.getElementById('errBox');
  if (!msg) { b.style.display = 'none'; b.textContent = ''; return; }
  b.textContent = msg;
  b.style.display = 'block';
}
function showOk(msg) {
  const b = document.getElementById('okBox');
  if (!msg) { b.style.display = 'none'; b.textContent = ''; return; }
  b.textContent = msg;
  b.style.display = 'block';
}
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n/1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n/1048576).toFixed(2) + ' MB';
  return (n/1073741824).toFixed(2) + ' GB';
}
function fmtDur(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? m + 'm ' + r + 's' : r + 's';
}
function detectPlatform() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iPhone Safari';
  if (/Mac/i.test(ua)) return 'Mac Browser';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Android/i.test(ua)) return 'Android Browser';
  return 'Web Browser';
}
function sanitizeName(name) {
  return (name || 'file.bin').replace(/[\\\/]/g, '_').replace(/[:*?"<>|]/g, '_').slice(0, 120) || 'file.bin';
}
function dedupNames(names) {
  const used = new Set();
  return names.map((raw) => {
    const clean = sanitizeName(raw);
    const key = clean.toLowerCase();
    if (!used.has(key)) { used.add(key); return clean; }
    const dot = clean.lastIndexOf('.');
    const stem = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';
    let i = 1;
    let cand = stem + ' (' + i + ')' + ext;
    while (used.has(cand.toLowerCase())) { i += 1; cand = stem + ' (' + i + ')' + ext; }
    used.add(cand.toLowerCase());
    return cand;
  });
}
function updateExpiry(sec) {
  if (typeof sec === 'number') remainingSec = sec;
  const label = remainingSec !== null ? 'Expires in ' + fmtDur(remainingSec) : 'Active';
  ['waitExpiryBadge', 'rxExpiryBadge', 'ulExpiryBadge'].forEach((id) => {
    const node = document.getElementById(id);
    if (node && remainingSec !== null) node.textContent = label;
  });
  if (remainingSec !== null && !expiryTicker) {
    expiryTicker = setInterval(() => {
      if (remainingSec === null) return;
      remainingSec = Math.max(0, remainingSec - 1);
      ['waitExpiryBadge', 'rxExpiryBadge', 'ulExpiryBadge'].forEach((id) => {
        const node = document.getElementById(id);
        if (node) node.textContent = 'Expires in ' + fmtDur(remainingSec);
      });
      if (remainingSec <= 0) {
        clearInterval(expiryTicker); expiryTicker = null;
      }
    }, 1000);
  }
}

// Compact incremental SHA-256 for plain HTTP LAN contexts where crypto.subtle is unavailable
const SHA_K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
class Sha256Inc {
  constructor() {
    this.h = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
    this.blk = new Uint8Array(64);
    this.w = new Uint32Array(64);
    this.off = 0; this.len = 0;
  }
  update(chunk) {
    let i = 0; this.len += chunk.length;
    while (i < chunk.length) {
      const take = Math.min(64 - this.off, chunk.length - i);
      this.blk.set(chunk.subarray(i, i + take), this.off);
      this.off += take; i += take;
      if (this.off === 64) { this.compress(); this.off = 0; }
    }
    return this;
  }
  compress() {
    const dv = new DataView(this.blk.buffer, this.blk.byteOffset, 64);
    for (let i = 0; i < 16; i++) this.w[i] = dv.getUint32(i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(this.w[i-15],7)^rotr(this.w[i-15],18)^(this.w[i-15]>>>3);
      const s1 = rotr(this.w[i-2],17)^rotr(this.w[i-2],19)^(this.w[i-2]>>>10);
      this.w[i] = (this.w[i-16]+s0+this.w[i-7]+s1)>>>0;
    }
    let [a,b,c,d,e,f,g,h] = this.h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e,6)^rotr(e,11)^rotr(e,25);
      const ch = (e&f)^(~e&g);
      const t1 = (h+S1+ch+SHA_K[i]+this.w[i])>>>0;
      const S0 = rotr(a,2)^rotr(a,13)^rotr(a,22);
      const maj = (a&b)^(a&c)^(b&c);
      const t2 = (S0+maj)>>>0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    this.h[0]=(this.h[0]+a)>>>0; this.h[1]=(this.h[1]+b)>>>0; this.h[2]=(this.h[2]+c)>>>0; this.h[3]=(this.h[3]+d)>>>0;
    this.h[4]=(this.h[4]+e)>>>0; this.h[5]=(this.h[5]+f)>>>0; this.h[6]=(this.h[6]+g)>>>0; this.h[7]=(this.h[7]+h)>>>0;
  }
  hex() {
    const bits = this.len * 8;
    this.blk[this.off++] = 0x80;
    if (this.off > 56) { this.blk.fill(0, this.off, 64); this.compress(); this.off = 0; }
    this.blk.fill(0, this.off, 56);
    const dv = new DataView(this.blk.buffer, this.blk.byteOffset, 64);
    dv.setUint32(56, Math.floor(bits / 0x100000000), false);
    dv.setUint32(60, bits >>> 0, false);
    this.compress();
    return Array.from(this.h).map(v => v.toString(16).padStart(8, '0')).join('');
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const input = document.getElementById('uploadInput');
  const dz = document.getElementById('uploadDropzone');
  input.addEventListener('change', () => { addUploadFiles(input.files); input.value = ''; });
  dz.addEventListener('click', () => input.click());
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('dragover'); addUploadFiles(e.dataTransfer && e.dataTransfer.files); });

  const params = new URLSearchParams(window.location.search);
  const c = params.get('code');
  if (window.history && window.history.replaceState && window.location.search) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
  if (c && /^\d{6}$/.test(c)) {
    document.getElementById('codeInput').value = c;
    verifyCode();
  }
});

function addUploadFiles(fileList) {
  if (!fileList || !fileList.length) return;
  showError('');
  showOk('');
  for (const f of Array.from(fileList)) {
    if (uploadQueue.length >= MAX_BATCH) {
      showError('Maximum ' + MAX_BATCH + ' files per transfer batch.');
      break;
    }
    const exists = uploadQueue.some((x) => x.file.name === f.name && x.file.size === f.size && x.file.lastModified === f.lastModified);
    if (!exists) {
      uploadQueue.push({ id: Math.random().toString(36).slice(2, 9), file: f, safeName: sanitizeName(f.name) });
    }
  }
  const names = dedupNames(uploadQueue.map((x) => x.file.name));
  uploadQueue.forEach((x, idx) => { x.safeName = names[idx]; });
  renderUploadQueue();
}

function removeUploadFile(id) {
  uploadQueue = uploadQueue.filter((x) => x.id !== id);
  const names = dedupNames(uploadQueue.map((x) => x.file.name));
  uploadQueue.forEach((x, idx) => { x.safeName = names[idx]; });
  renderUploadQueue();
}

function clearUploadQueue() {
  uploadQueue = [];
  renderUploadQueue();
}

function renderUploadQueue() {
  const box = document.getElementById('uploadQueueBox');
  const list = document.getElementById('uploadFileList');
  const btn = document.getElementById('uploadStartBtn');
  list.innerHTML = '';
  if (!uploadQueue.length) {
    box.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Select Files to Upload';
    return;
  }
  box.classList.remove('hidden');
  let total = 0;
  uploadQueue.forEach((item) => {
    total += item.file.size;
    const row = document.createElement('div'); row.className = 'file-row';
    const info = document.createElement('div'); info.className = 'file-info';
    const nm = document.createElement('div'); nm.className = 'file-name'; nm.textContent = item.safeName;
    const ext = item.safeName.includes('.') ? item.safeName.split('.').pop().toUpperCase() : 'FILE';
    const mt = document.createElement('div'); mt.className = 'file-meta'; mt.textContent = fmtBytes(item.file.size) + ' · ' + ext;
    info.append(nm, mt);
    const rm = document.createElement('button'); rm.className = 'remove-btn'; rm.type = 'button';
    rm.setAttribute('aria-label', 'Remove ' + item.safeName); rm.textContent = '×';
    rm.onclick = () => removeUploadFile(item.id);
    row.append(info, rm);
    list.appendChild(row);
  });
  document.getElementById('uploadSummary').textContent = uploadQueue.length + ' file(s) · ' + fmtBytes(total) + ' total';
  btn.disabled = false;
  btn.textContent = 'Send ' + uploadQueue.length + ' File(s)';
}

async function verifyCode() {
  showError(''); showOk('');
  const code = document.getElementById('codeInput').value.trim();
  if (!/^\d{6}$/.test(code)) { showError('Please enter a valid 6-digit code.'); return; }
  const btn = document.getElementById('connectBtn');
  btn.disabled = true; btn.textContent = 'Verifying...';
  try {
    const res = await fetch('/api/v1/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolVersion: '1.0', code, peerName: detectPlatform(), peerPlatform: detectPlatform() })
    });
    const data = await res.json();
    if (!res.ok) {
      showError(data.error || 'Verification failed.');
      btn.disabled = false; btn.textContent = 'Connect & Verify';
      return;
    }
    authToken = data.token;
    document.getElementById('authCard').classList.add('hidden');
    document.getElementById('waitCard').classList.remove('hidden');
    pollSession();
  } catch (e) {
    showError('Could not reach DropLink host on local Wi-Fi.');
    btn.disabled = false; btn.textContent = 'Connect & Verify';
  }
}

async function cancelPairing() {
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  if (authToken) {
    try {
      const endpoint = hostMode === 'receive' ? '/api/v1/upload/cancel' : '/api/v1/receiver-action';
      await fetch(endpoint, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel' })
      });
    } catch (_) {}
  }
  authToken = null;
  document.getElementById('waitCard').classList.add('hidden');
  document.getElementById('authCard').classList.remove('hidden');
  const btn = document.getElementById('connectBtn');
  btn.disabled = false; btn.textContent = 'Connect & Verify';
}

async function pollSession() {
  if (!authToken) return;
  try {
    const res = await fetch('/api/v1/session', { headers: { 'Authorization': 'Bearer ' + authToken } });
    const data = await res.json();
    if (!res.ok) {
      document.getElementById('waitCard').classList.add('hidden');
      document.getElementById('authCard').classList.remove('hidden');
      document.getElementById('connectBtn').disabled = false;
      document.getElementById('connectBtn').textContent = 'Connect & Verify';
      showError(data.error || 'Session closed.');
      return;
    }
    if (typeof data.remainingSec === 'number') updateExpiry(data.remainingSec);
    if (data.status === 'rejected' || data.status === 'cancelled' || data.status === 'expired') {
      document.getElementById('waitCard').classList.add('hidden');
      document.getElementById('authCard').classList.remove('hidden');
      document.getElementById('connectBtn').disabled = false;
      document.getElementById('connectBtn').textContent = 'Connect & Verify';
      showError('Transfer was ' + data.status + ' by host.');
      return;
    }
    if (!data.approved) { pollTimer = setTimeout(pollSession, 900); return; }
    document.getElementById('waitCard').classList.add('hidden');
    if (hostMode === 'receive') {
      document.getElementById('uploadCard').classList.remove('hidden');
    } else {
      sessionFiles = data.files || [];
      renderIncomingFiles();
      document.getElementById('receiveCard').classList.remove('hidden');
    }
  } catch (e) {
    pollTimer = setTimeout(pollSession, 1400);
  }
}

function renderIncomingFiles() {
  const list = document.getElementById('fileList');
  list.innerHTML = '';
  let total = 0;
  sessionFiles.forEach(f => {
    total += f.sizeBytes;
    const row = document.createElement('div'); row.className = 'file-row';
    const wrap = document.createElement('div'); wrap.className = 'file-info';
    const nameEl = document.createElement('div'); nameEl.className = 'file-name'; nameEl.textContent = f.name;
    const metaEl = document.createElement('div'); metaEl.className = 'file-meta'; metaEl.textContent = fmtBytes(f.sizeBytes) + ' · ' + (f.mimeType || 'file');
    wrap.append(nameEl, metaEl);
    row.appendChild(wrap);
    list.appendChild(row);
  });
  document.getElementById('sessionMeta').textContent = sessionFiles.length + ' file(s) · ' + fmtBytes(total) + ' total';
}

async function rejectTransfer() {
  await fetch('/api/v1/receiver-action', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'reject' })
  }).catch(() => {});
  document.getElementById('decisionRow').classList.add('hidden');
  showError('Transfer rejected.');
}

async function cancelDownload() {
  if (downloadAbort) downloadAbort.abort();
  await fetch('/api/v1/receiver-action', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'cancel' })
  }).catch(() => {});
  document.getElementById('dlStatus').textContent = 'Download Cancelled';
  document.getElementById('dlRetryBtn').classList.remove('hidden');
}

async function acceptAndDownload() {
  showError(''); showOk('');
  document.getElementById('decisionRow').classList.add('hidden');
  document.getElementById('dlProgressBox').classList.remove('hidden');
  document.getElementById('dlRetryBtn').classList.add('hidden');
  document.getElementById('dlCancelBtn').classList.remove('hidden');
  downloadAbort = new AbortController();

  try {
    await fetch('/api/v1/receiver-action', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'accept' }),
      signal: downloadAbort.signal
    });

    const totalBytes = sessionFiles.reduce((a, f) => a + f.sizeBytes, 0);
    let downloadedTotal = 0;
    const startTime = Date.now();
    const cleanNames = dedupNames(sessionFiles.map((x) => x.name));

    for (let i = 0; i < sessionFiles.length; i++) {
      const f = sessionFiles[i];
      const saveName = cleanNames[i] || f.name;
      document.getElementById('dlStatus').textContent = 'Downloading ' + saveName;
      const res = await fetch('/api/v1/file/' + i, {
        headers: { 'Authorization': 'Bearer ' + authToken },
        signal: downloadAbort.signal
      });
      if (!res.ok) throw new Error('Download failed for ' + saveName);

      const reader = res.body ? res.body.getReader() : null;
      const chunks = [];
      const hasher = new Sha256Inc();
      let fileBytes = 0;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          hasher.update(value);
          fileBytes += value.byteLength;
          const pct = totalBytes > 0 ? Math.min(100, Math.round(((downloadedTotal + fileBytes) / totalBytes) * 100)) : 100;
          const elapsed = Math.max(0.2, (Date.now() - startTime) / 1000);
          const speed = Math.round((downloadedTotal + fileBytes) / elapsed);
          document.getElementById('dlBar').style.width = pct + '%';
          document.getElementById('dlPercent').textContent = pct + '%';
          document.getElementById('dlStats').textContent = fmtBytes(downloadedTotal + fileBytes) + ' / ' + fmtBytes(totalBytes) + ' · ' + fmtBytes(speed) + '/s';
        }
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        chunks.push(buf); hasher.update(buf); fileBytes = buf.byteLength;
      }
      if (fileBytes !== f.sizeBytes) throw new Error('Incomplete file size for ' + saveName);
      if (f.sha256 && hasher.hex().toLowerCase() !== f.sha256.toLowerCase()) {
        throw new Error('SHA-256 integrity mismatch for ' + saveName);
      }
      const blob = new Blob(chunks, { type: f.mimeType || 'application/octet-stream' });
      downloadedTotal += fileBytes;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = saveName;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
    await fetch('/api/v1/receiver-action', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'complete' })
    });
    document.getElementById('dlBar').style.width = '100%';
    document.getElementById('dlPercent').textContent = '100%';
    document.getElementById('dlStatus').textContent = 'Transfer Complete';
    document.getElementById('dlCancelBtn').classList.add('hidden');
    showOk('All ' + sessionFiles.length + ' file(s) passed SHA-256 verification and were saved.');
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    showError(err && err.message ? err.message : 'Download failed.');
    document.getElementById('dlRetryBtn').classList.remove('hidden');
  }
}

async function computeFileSha(file) {
  const h = new Sha256Inc();
  const chunk = 262144;
  for (let off = 0; off < file.size; off += chunk) {
    const ab = await file.slice(off, Math.min(file.size, off + chunk)).arrayBuffer();
    h.update(new Uint8Array(ab));
  }
  return h.hex();
}

async function cancelActiveUpload() {
  if (uploadAbort) uploadAbort.abort();
  await fetch('/api/v1/upload/cancel', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
    body: '{}'
  }).catch(() => {});
  document.getElementById('ulStatus').textContent = 'Upload Cancelled';
  document.getElementById('ulCancelBtn').classList.add('hidden');
  const btn = document.getElementById('uploadStartBtn');
  btn.disabled = false; btn.textContent = 'Retry Upload (' + uploadQueue.length + ' File(s))';
}

function resetUploadAfterDone() {
  uploadQueue = [];
  renderUploadQueue();
  document.getElementById('ulProgressBox').classList.add('hidden');
  document.getElementById('ulMoreBtn').classList.add('hidden');
  document.getElementById('ulCancelBtn').classList.remove('hidden');
  showError(''); showOk('');
}

async function startUpload() {
  showError(''); showOk('');
  if (!uploadQueue.length) { showError('Select at least one file first.'); return; }
  const btn = document.getElementById('uploadStartBtn');
  btn.disabled = true;
  document.getElementById('ulProgressBox').classList.remove('hidden');
  document.getElementById('ulMoreBtn').classList.add('hidden');
  document.getElementById('ulCancelBtn').classList.remove('hidden');
  document.getElementById('ulBar').style.width = '0%';
  document.getElementById('ulPercent').textContent = '0%';
  document.getElementById('ulStatus').textContent = 'Computing SHA-256 checksums...';
  uploadAbort = new AbortController();

  try {
    const manifest = [];
    for (let i = 0; i < uploadQueue.length; i++) {
      const item = uploadQueue[i];
      document.getElementById('ulStats').textContent = 'Hashing ' + (i + 1) + ' / ' + uploadQueue.length + ': ' + item.safeName;
      const sha = await computeFileSha(item.file);
      manifest.push({ name: item.safeName, sizeBytes: item.file.size, mimeType: item.file.type || 'application/octet-stream', sha256: sha });
    }
    const initRes = await fetch('/api/v1/upload/init', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolVersion: '1.0', files: manifest }),
      signal: uploadAbort.signal
    });
    const initJson = await initRes.json().catch(() => ({}));
    if (!initRes.ok) throw new Error(initJson.error || 'Upload init rejected.');

    const totalBytes = uploadQueue.reduce((a, x) => a + x.file.size, 0);
    let uploadedTotal = 0;
    const startTime = Date.now();
    const chunkBytes = Math.min(262144, initJson.maxChunkBytes || 262144);

    for (let i = 0; i < uploadQueue.length; i++) {
      const f = uploadQueue[i].file;
      const safeName = uploadQueue[i].safeName;
      document.getElementById('ulStatus').textContent = 'Sending ' + safeName;
      let off = 0;
      let resyncAttempts = 0;
      while (off < f.size) {
        const slice = new Uint8Array(await f.slice(off, Math.min(f.size, off + chunkBytes)).arrayBuffer());
        const chunkRes = await fetch('/api/v1/upload/chunk/' + i, {
          method: 'POST',
          headers: {
            'Authorization': 'Bearer ' + authToken,
            'Content-Type': 'application/octet-stream',
            'X-Upload-Offset': String(off)
          },
          body: slice,
          signal: uploadAbort.signal
        });
        if (chunkRes.status === 409) {
          const cj = await chunkRes.json().catch(() => ({}));
          if (typeof cj.expectedOffset === 'number' && cj.expectedOffset >= 0 && cj.expectedOffset <= f.size && resyncAttempts < 3) {
            const delta = cj.expectedOffset - off;
            off = cj.expectedOffset;
            uploadedTotal = Math.max(0, uploadedTotal + delta);
            resyncAttempts += 1;
            continue;
          }
          throw new Error(cj.error || 'Chunk offset conflict.');
        }
        if (!chunkRes.ok) {
          const cj = await chunkRes.json().catch(() => ({}));
          throw new Error(cj.error || 'Chunk upload failed.');
        }
        resyncAttempts = 0;
        off += slice.byteLength;
        uploadedTotal += slice.byteLength;
        const pct = totalBytes > 0 ? Math.min(100, Math.round((uploadedTotal / totalBytes) * 100)) : 100;
        const elapsed = Math.max(0.2, (Date.now() - startTime) / 1000);
        const speed = Math.round(uploadedTotal / elapsed);
        document.getElementById('ulBar').style.width = pct + '%';
        document.getElementById('ulPercent').textContent = pct + '%';
        document.getElementById('ulStats').textContent = fmtBytes(uploadedTotal) + ' / ' + fmtBytes(totalBytes) + ' · ' + fmtBytes(speed) + '/s';
      }
      const finRes = await fetch('/api/v1/upload/finish/' + i, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha256: manifest[i].sha256 }),
        signal: uploadAbort.signal
      });
      const finJson = await finRes.json().catch(() => ({}));
      if (!finRes.ok || !finJson.verified) {
        throw new Error(finJson.error || 'Receiver SHA-256 verification failed.');
      }
    }
    document.getElementById('ulBar').style.width = '100%';
    document.getElementById('ulPercent').textContent = '100%';
    document.getElementById('ulStatus').textContent = 'All Files Verified & Saved';
    document.getElementById('ulCancelBtn').classList.add('hidden');
    document.getElementById('ulMoreBtn').classList.remove('hidden');
    btn.textContent = 'Uploaded ' + uploadQueue.length + ' File(s)';
    showOk('All ' + uploadQueue.length + ' file(s) passed SHA-256 verification and were saved on ' + '$escapedName' + '.');
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    showError(err && err.message ? err.message : 'Upload failed.');
    btn.disabled = false;
    btn.textContent = 'Retry Upload (' + uploadQueue.length + ' File(s))';
    document.getElementById('ulCancelBtn').classList.add('hidden');
  }
}
</script>
</body>
</html>
""".trimIndent()
    }
}
