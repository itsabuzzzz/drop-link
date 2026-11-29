import { Sha256 } from './sha256';

export const PROTOCOL_VERSION = '1.0';
export const DEFAULT_PORT = 53318;
export const MAX_MEMORY_FALLBACK_BYTES = 250 * 1024 * 1024; // 250 MB safe browser memory cap when File System Access streaming is absent

export interface SenderInfo {
  protocolVersion: string;
  deviceName: string;
  platform: string;
  mode: string;
  active: boolean;
  remainingSec: number;
  sessionId?: string;
  expiresAtMs?: number;
  capabilities?: string[];
}

export interface AuthResponse {
  protocolVersion: string;
  token: string;
  peerId: string;
  expiresAtMs: number;
}

export interface RemoteFileMeta {
  index: number;
  name: string;
  sizeBytes: number;
  mimeType: string;
  extension: string;
  sha256: string;
}

export interface SessionPollResponse {
  protocolVersion: string;
  status: 'pending' | 'approved' | 'paused' | 'cancelled' | 'rejected' | 'expired';
  approved: boolean;
  deviceName: string;
  mode?: 'send' | 'receive' | string;
  remainingSec?: number;
  sessionId?: string;
  expiresAtMs?: number;
  capabilities?: string[];
  files: RemoteFileMeta[];
}

export interface ParsedConnectionTarget {
  host: string;
  port: number;
  baseUrl: string;
  code?: string;
  sessionId?: string;
  mode?: 'send' | 'receive';
  expiresAtMs?: number;
  capabilities?: string[];
}

export type DropLinkUrlInspection =
  | {
      target: ParsedConnectionTarget;
      expired: false;
      error?: undefined;
    }
  | {
      target: null;
      expired: boolean;
      error: string;
    };

export interface UploadFileMetadata {
  name: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
}

export interface UploadProgress {
  fileIndex: number;
  fileName: string;
  bytesDone: number;
  totalBytes: number;
  speedBps: number;
  etaSeconds: number;
}

export interface DownloadProgress {
  fileIndex: number;
  fileName: string;
  bytesDone: number;
  totalBytes: number;
  speedBps: number;
  etaSeconds: number;
}

export interface CompletedFileResult {
  file: RemoteFileMeta;
  sha256Verified: boolean;
  computedSha256: string;
  savedViaStream: boolean;
  blob?: Blob;
}

/**
 * Strictly allows RFC 1918 private LAN, link-local 169.254/16, and loopback 127.0.0.1.
 * Rejects public IPs, external domains, and cloud hosts.
 */
export function isPrivateLanIpv4(rawHost: string): boolean {
  const host = rawHost.trim();
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    nums.push(n);
  }
  const [a, b] = nums;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 127 && nums[1] === 0 && nums[2] === 0 && nums[3] === 1) return true;
  return false;
}

export function sanitizeFileName(name: string): string {
  const leaf = name.split('/').pop()?.split('\\').pop() ?? 'droplink_file';
  const cleaned = leaf.replace(/[^a-zA-Z0-9._\- ()]/g, '_').replace(/^\.+/, '');
  if (cleaned.length === 0) return 'droplink_file';
  if (cleaned.length <= 120) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  if (dot > 0 && cleaned.length - dot <= 16) {
    const ext = cleaned.slice(dot);
    return `${cleaned.slice(0, 120 - ext.length)}${ext}`;
  }
  return cleaned.slice(0, 120);
}

export function parseHostPort(rawInput: string): { host: string; port: number; baseUrl: string } | null {
  const trimmed = rawInput.trim().replace(/^https?:\/\//i, '').split('/')[0];
  if (!trimmed) return null;
  const colonIdx = trimmed.indexOf(':');
  const host = (colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed).trim();
  const portStr = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : String(DEFAULT_PORT);
  if (!isPrivateLanIpv4(host)) return null;
  if (!/^\d+$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {
    host,
    port,
    baseUrl: `http://${host}:${port}`
  };
}

export function inspectDropLinkUrl(
  rawUrl: string,
  nowMs: number = Date.now()
): DropLinkUrlInspection {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { target: null, expired: false, error: 'Empty QR URL.' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { target: null, expired: false, error: 'Unsupported URL scheme.' };
    }
    if (!isPrivateLanIpv4(parsed.hostname)) {
      return {
        target: null,
        expired: false,
        error:
          'Only private local Wi-Fi URLs (192.168.x.x, 10.x.x.x, 172.16-31.x.x, 127.0.0.1) are permitted. Public remote addresses are rejected.'
      };
    }
    const port = parsed.port ? Number(parsed.port) : DEFAULT_PORT;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { target: null, expired: false, error: 'Port must be between 1 and 65535.' };
    }
    const versionRaw = parsed.searchParams.get('v')?.trim();
    if (versionRaw && versionRaw !== '1' && versionRaw !== '1.0') {
      return { target: null, expired: false, error: `Unsupported DropLink protocol version: ${versionRaw}.` };
    }
    const expRaw = parsed.searchParams.get('exp')?.trim();
    let expiresAtMs: number | undefined;
    if (expRaw) {
      if (!/^\d+$/.test(expRaw)) {
        return { target: null, expired: false, error: 'Invalid session expiration timestamp in QR URL.' };
      }
      expiresAtMs = Number(expRaw);
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
        return {
          target: null,
          expired: true,
          error: 'This DropLink QR session has expired. Ask the other device for a fresh QR code.'
        };
      }
    }

    const codeRaw = parsed.searchParams.get('code')?.trim() ?? '';
    const sidRaw = parsed.searchParams.get('sid')?.trim() || undefined;
    const modeRaw = parsed.searchParams.get('mode')?.trim();
    const capsRaw = parsed.searchParams.get('caps')?.trim();
    const capabilities = capsRaw
      ? capsRaw
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean)
      : undefined;
    const code = /^\d{6}$/.test(codeRaw) ? codeRaw : undefined;

    const target: ParsedConnectionTarget = {
      host: parsed.hostname,
      port,
      baseUrl: `http://${parsed.hostname}:${port}`,
      code,
      sessionId: sidRaw,
      mode: modeRaw === 'receive' ? 'receive' : modeRaw === 'send' ? 'send' : undefined
    };
    if (expiresAtMs !== undefined) {
      target.expiresAtMs = expiresAtMs;
    }
    if (capabilities && capabilities.length > 0) {
      target.capabilities = capabilities;
    }
    return { target, expired: false };
  } catch {
    return { target: null, expired: false, error: 'QR code is not a valid local Wi-Fi DropLink session.' };
  }
}

export function parseDropLinkUrl(
  rawUrl: string,
  nowMs: number = Date.now()
): ParsedConnectionTarget | null {
  return inspectDropLinkUrl(rawUrl, nowMs).target;
}

export function buildDropLinkQrUrl(opts: {
  host: string;
  port?: number;
  code: string;
  sessionId?: string;
  mode?: 'send' | 'receive';
  expiresAtMs?: number;
  capabilities?: string[];
}): string | null {
  const host = opts.host.trim();
  if (!isPrivateLanIpv4(host)) return null;
  const port = opts.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const code = opts.code.trim();
  if (!/^\d{6}$/.test(code)) return null;
  const sid = opts.sessionId?.trim().slice(0, 12) ?? '';
  const modePart = opts.mode === 'receive' ? '&mode=receive' : '';
  const sidPart = sid ? `&sid=${encodeURIComponent(sid)}` : '';
  const expPart =
    typeof opts.expiresAtMs === 'number' && Number.isFinite(opts.expiresAtMs) && opts.expiresAtMs > 0
      ? `&exp=${Math.floor(opts.expiresAtMs)}`
      : '';
  const caps = opts.capabilities?.map((c) => c.trim()).filter(Boolean) ?? [];
  const capsPart = caps.length > 0 ? `&caps=${encodeURIComponent(caps.join(','))}` : '';
  return `http://${host}:${port}/?v=1${modePart}${sidPart}&code=${code}${expPart}${capsPart}`;
}

export function detectMixedContentRestriction(
  pageProtocol: string,
  targetBaseUrl: string
): { blocked: boolean; reason?: string } {
  if (pageProtocol === 'https:' && targetBaseUrl.startsWith('http://')) {
    return {
      blocked: true,
      reason:
        'Browsers block direct HTTP LAN requests from an HTTPS page (Mixed Content policy). Open the sender’s direct local Wi-Fi link below instead.'
    };
  }
  return { blocked: false };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function detectBrowserPlatform(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iPhone Safari';
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/Mac/i.test(ua)) return 'Mac Browser';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  return 'Web Browser';
}

export type FetchLike = typeof fetch;

interface FileSystemWritableLike {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

interface FileSystemFileHandleLike {
  createWritable(): Promise<FileSystemWritableLike>;
}

export function supportsFileSystemAccess(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function'
  );
}

export class DropLinkWebClient {
  private token: string | null = null; // Kept strictly in memory, never localStorage/sessionStorage
  private baseUrl: string | null = null;
  private activeAbort: AbortController | null = null;
  private paused = false;

  constructor(private readonly fetchImpl: FetchLike = (...args) => fetch(...args)) {}

  setConnection(baseUrl: string): void {
    const parsed = parseHostPort(baseUrl);
    if (!parsed) {
      throw new Error('Only private local Wi-Fi IPv4 addresses are allowed.');
    }
    this.baseUrl = parsed.baseUrl;
  }

  getToken(): string | null {
    return this.token;
  }

  clearSession(): void {
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.paused = false;
    this.token = null;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  cancelActive(): void {
    this.paused = false;
    this.activeAbort?.abort();
  }

  private requireBaseUrl(): string {
    if (!this.baseUrl) throw new Error('No local sender host configured.');
    return this.baseUrl;
  }

  async getInfo(): Promise<SenderInfo> {
    const url = `${this.requireBaseUrl()}/api/v1/info`;
    const res = await this.fetchImpl(url, { method: 'GET', cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Sender returned HTTP ${res.status}`);
    }
    const data = (await res.json()) as Partial<SenderInfo>;
    if (!data.deviceName || typeof data.active !== 'boolean') {
      throw new Error('Invalid DropLink /api/v1/info payload.');
    }
    return {
      protocolVersion: data.protocolVersion ?? PROTOCOL_VERSION,
      deviceName: data.deviceName,
      platform: data.platform ?? 'Android',
      mode: data.mode ?? 'send',
      active: data.active,
      remainingSec: Number(data.remainingSec ?? 0),
      sessionId: typeof data.sessionId === 'string' ? data.sessionId : undefined,
      expiresAtMs: typeof data.expiresAtMs === 'number' ? data.expiresAtMs : undefined,
      capabilities: Array.isArray(data.capabilities)
        ? data.capabilities.map((c) => String(c))
        : undefined
    };
  }

  async authenticate(
    code: string,
    peerName: string,
    peerPlatform: string,
    sessionId?: string
  ): Promise<AuthResponse> {
    if (!/^\d{6}$/.test(code.trim())) {
      throw new Error('Please enter a valid 6-digit pairing code.');
    }
    const url = `${this.requireBaseUrl()}/api/v1/auth`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        code: code.trim(),
        peerName: peerName.trim().slice(0, 48) || detectBrowserPlatform(),
        peerPlatform,
        ...(sessionId ? { sessionId: sessionId.trim() } : {})
      })
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string } & Partial<AuthResponse>;
    if (!res.ok) {
      throw new Error(body.error ?? `Pairing failed (HTTP ${res.status})`);
    }
    if (!body.token || !body.peerId) {
      throw new Error('Malformed auth response from sender.');
    }
    this.token = body.token;
    return {
      protocolVersion: body.protocolVersion ?? PROTOCOL_VERSION,
      token: body.token,
      peerId: body.peerId,
      expiresAtMs: Number(body.expiresAtMs ?? 0)
    };
  }

  async pollSession(): Promise<SessionPollResponse> {
    if (!this.token) throw new Error('Not authenticated.');
    const url = `${this.requireBaseUrl()}/api/v1/session`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${this.token}` }
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string } & Partial<SessionPollResponse>;
    if (!res.ok) {
      throw new Error(body.error ?? `Session error (HTTP ${res.status})`);
    }
    return {
      protocolVersion: body.protocolVersion ?? PROTOCOL_VERSION,
      status: body.status ?? 'pending',
      approved: Boolean(body.approved),
      deviceName: body.deviceName ?? 'DropLink Sender',
      mode: typeof body.mode === 'string' ? body.mode : undefined,
      remainingSec: typeof body.remainingSec === 'number' ? body.remainingSec : undefined,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
      expiresAtMs: typeof body.expiresAtMs === 'number' ? body.expiresAtMs : undefined,
      capabilities: Array.isArray(body.capabilities)
        ? body.capabilities.map((c) => String(c))
        : undefined,
      files: Array.isArray(body.files)
        ? body.files.map((f, idx) => ({
            index: typeof f.index === 'number' ? f.index : idx,
            name: sanitizeFileName(String(f.name ?? `file_${idx}`)),
            sizeBytes: Number(f.sizeBytes ?? 0),
            mimeType: String(f.mimeType ?? 'application/octet-stream'),
            extension: String(f.extension ?? ''),
            sha256: String(f.sha256 ?? '')
          }))
        : []
    };
  }

  async sendReceiverAction(
    action: 'accept' | 'reject' | 'pause' | 'resume' | 'complete' | 'cancel'
  ): Promise<void> {
    if (!this.token) return;
    const url = `${this.requireBaseUrl()}/api/v1/receiver-action`;
    await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action })
    }).catch(() => undefined);
  }

  /**
   * Downloads a single file from the LAN sender with:
   * - Streamed SHA-256 verification (works over plain HTTP & HTTPS)
   * - Optional Range resume when a connection drops mid-stream
   * - File System Access streaming when supported, or bounded Blob fallback
   */
  async downloadFile(
    file: RemoteFileMeta,
    totalSessionBytes: number,
    bytesAlreadyDone: number,
    startedAtMs: number,
    onProgress: (p: DownloadProgress) => void
  ): Promise<CompletedFileResult> {
    if (!this.token) throw new Error('Missing session authorization token.');
    const baseUrl = this.requireBaseUrl();

    let writable: FileSystemWritableLike | null = null;
    let savedViaStream = false;

    if (supportsFileSystemAccess()) {
      try {
        const picker = (
          window as unknown as {
            showSaveFilePicker: (opts: { suggestedName: string }) => Promise<FileSystemFileHandleLike>;
          }
        ).showSaveFilePicker;
        const handle = await picker({ suggestedName: file.name });
        writable = await handle.createWritable();
        savedViaStream = true;
      } catch (err) {
        // User cancelled file picker -> abort cleanly
        if (err instanceof Error && err.name === 'AbortError') {
          throw new Error('Save dialog cancelled.');
        }
        writable = null;
        savedViaStream = false;
      }
    }

    if (!writable && file.sizeBytes > MAX_MEMORY_FALLBACK_BYTES) {
      throw new Error(
        `File "${file.name}" (${formatBytes(file.sizeBytes)}) exceeds browser in-memory limit (${formatBytes(MAX_MEMORY_FALLBACK_BYTES)}) without File System Access streaming. Please use the native DropLink Android app or desktop Chrome/Edge.`
      );
    }

    const chunks: Uint8Array[] = [];
    const hasher = new Sha256();
    let receivedForFile = 0;

    try {
      while (receivedForFile < file.sizeBytes || (file.sizeBytes === 0 && receivedForFile === 0)) {
        while (this.paused) {
          await new Promise((r) => setTimeout(r, 250));
          if (this.activeAbort?.signal.aborted) {
            throw new Error('Transfer cancelled.');
          }
        }

        this.activeAbort = new AbortController();
        const headers: Record<string, string> = {
          Authorization: `Bearer ${this.token}`
        };
        if (receivedForFile > 0) {
          headers.Range = `bytes=${receivedForFile}-`;
        }

        const res = await this.fetchImpl(`${baseUrl}/api/v1/file/${file.index}`, {
          method: 'GET',
          headers,
          signal: this.activeAbort.signal
        });

        if (res.status === 423) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        if (!res.ok) {
          throw new Error(`File transfer failed with HTTP ${res.status}`);
        }
        if (receivedForFile > 0 && res.status !== 206) {
          throw new Error('Sender rejected range resume; please retry transfer.');
        }

        const expectedHeaderHash = res.headers.get('X-File-SHA256')?.trim() ?? '';
        const targetSha = (file.sha256 || expectedHeaderHash).toLowerCase();

        if (file.sizeBytes === 0) {
          const emptyHash = new Sha256().digestHex();
          if (targetSha && emptyHash !== targetSha) {
            throw new Error(`SHA-256 mismatch on ${file.name}`);
          }
          if (writable) {
            await writable.close();
          }
          return {
            file,
            sha256Verified: true,
            computedSha256: emptyHash,
            savedViaStream,
            blob: writable ? undefined : new Blob([], { type: file.mimeType || 'application/octet-stream' })
          };
        }

        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            if (receivedForFile + value.byteLength > file.sizeBytes) {
              throw new Error(`Sender sent more bytes than declared for ${file.name}`);
            }

            hasher.update(value);
            if (writable) {
              await writable.write(value);
            } else {
              chunks.push(value);
            }
            receivedForFile += value.byteLength;

            const aggregate = bytesAlreadyDone + receivedForFile;
            const elapsedSec = Math.max(0.2, (Date.now() - startedAtMs) / 1000);
            const speedBps = Math.round(aggregate / elapsedSec);
            const remainingBytes = Math.max(0, totalSessionBytes - aggregate);
            const etaSeconds = speedBps > 0 ? Math.ceil(remainingBytes / speedBps) : 0;

            onProgress({
              fileIndex: file.index,
              fileName: file.name,
              bytesDone: aggregate,
              totalBytes: totalSessionBytes,
              speedBps,
              etaSeconds
            });
          }
        } else {
          const buf = new Uint8Array(await res.arrayBuffer());
          if (receivedForFile + buf.byteLength > file.sizeBytes) {
            throw new Error(`Sender sent more bytes than declared for ${file.name}`);
          }
          hasher.update(buf);
          if (writable) {
            await writable.write(buf);
          } else {
            chunks.push(buf);
          }
          receivedForFile += buf.byteLength;
        }

        if (receivedForFile === file.sizeBytes) {
          const computed = hasher.digestHex().toLowerCase();
          if (targetSha && computed !== targetSha) {
            throw new Error(`SHA-256 verification failed for ${file.name}`);
          }
          if (writable) {
            await writable.close();
          }
          const blob = writable
            ? undefined
            : new Blob(chunks as BlobPart[], { type: file.mimeType || 'application/octet-stream' });
          return {
            file,
            sha256Verified: Boolean(targetSha),
            computedSha256: computed,
            savedViaStream,
            blob
          };
        }

        // Loop continues for Range resume if stream ended early without abort
        if (this.activeAbort.signal.aborted) {
          throw new Error('Transfer cancelled.');
        }
      }

      throw new Error(`Incomplete transfer for ${file.name}`);
    } catch (err) {
      if (writable?.abort) {
        await writable.abort().catch(() => undefined);
      }
      throw err;
    }
  }

  async initUpload(files: UploadFileMetadata[]): Promise<UploadInitResponse> {
    if (!this.token) throw new Error('Missing session authorization token.');
    const url = `${this.requireBaseUrl()}/api/v1/upload/init`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        files: files.map((f) => ({
          name: sanitizeFileName(f.name),
          sizeBytes: f.sizeBytes,
          mimeType: f.mimeType || 'application/octet-stream',
          sha256: f.sha256
        }))
      })
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string } & Partial<UploadInitResponse>;
    if (!res.ok) {
      throw new Error(body.error ?? `Upload initialization failed (HTTP ${res.status})`);
    }
    return {
      protocolVersion: body.protocolVersion ?? PROTOCOL_VERSION,
      ok: Boolean(body.ok ?? true),
      fileCount: Number(body.fileCount ?? files.length),
      maxChunkBytes: Number(body.maxChunkBytes ?? UPLOAD_CHUNK_BYTES)
    };
  }

  async uploadFileChunked(
    index: number,
    blob: Blob,
    declaredMeta: UploadFileMetadata,
    totalSessionBytes: number,
    bytesAlreadyDone: number,
    startedAtMs: number,
    onProgress: (p: UploadProgress) => void,
    chunkBytes: number = UPLOAD_CHUNK_BYTES
  ): Promise<UploadCompletedResult> {
    if (!this.token) throw new Error('Missing session authorization token.');
    const baseUrl = this.requireBaseUrl();
    const totalFileBytes = blob.size;
    const effectiveChunkBytes = Math.max(16 * 1024, Math.min(chunkBytes, 1024 * 1024));

    let offset = 0;
    let resyncAttempts = 0;
    this.activeAbort = new AbortController();

    while (offset < totalFileBytes) {
      while (this.paused) {
        await new Promise((r) => setTimeout(r, 250));
        if (this.activeAbort?.signal.aborted) {
          throw new Error('Upload cancelled.');
        }
      }
      if (this.activeAbort.signal.aborted) {
        throw new Error('Upload cancelled.');
      }

      const end = Math.min(totalFileBytes, offset + effectiveChunkBytes);
      const sliceBuf = new Uint8Array(await blob.slice(offset, end).arrayBuffer());

      const res = await this.fetchImpl(`${baseUrl}/api/v1/upload/chunk/${index}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'X-Upload-Offset': String(offset),
          'Content-Type': 'application/octet-stream'
        },
        body: sliceBuf,
        signal: this.activeAbort.signal
      });

      if (res.status === 423) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }

      if (res.status === 409) {
        const conflict = (await res.json().catch(() => ({}))) as { expectedOffset?: number; error?: string };
        if (
          typeof conflict.expectedOffset === 'number' &&
          conflict.expectedOffset >= 0 &&
          conflict.expectedOffset <= totalFileBytes &&
          resyncAttempts < 8
        ) {
          resyncAttempts += 1;
          offset = conflict.expectedOffset;
          continue;
        }
        throw new Error(conflict.error ?? 'Upload offset mismatch on receiver.');
      }

      const chunkBody = (await res.json().catch(() => ({}))) as {
        error?: string;
        bytesWritten?: number;
      };
      if (!res.ok) {
        throw new Error(chunkBody.error ?? `Upload chunk failed (HTTP ${res.status})`);
      }

      resyncAttempts = 0;
      offset = typeof chunkBody.bytesWritten === 'number' ? chunkBody.bytesWritten : end;

      const aggregate = bytesAlreadyDone + offset;
      const elapsedSec = Math.max(0.2, (Date.now() - startedAtMs) / 1000);
      const speedBps = Math.round(aggregate / elapsedSec);
      const remainingBytes = Math.max(0, totalSessionBytes - aggregate);
      const etaSeconds = speedBps > 0 ? Math.ceil(remainingBytes / speedBps) : 0;

      onProgress({
        fileIndex: index,
        fileName: declaredMeta.name,
        bytesDone: aggregate,
        totalBytes: totalSessionBytes,
        speedBps,
        etaSeconds
      });
    }

    const finishRes = await this.fetchImpl(`${baseUrl}/api/v1/upload/finish/${index}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      },
      body: '{}',
      signal: this.activeAbort.signal
    });
    const finishBody = (await finishRes.json().catch(() => ({}))) as {
      error?: string;
      ok?: boolean;
      verified?: boolean;
      sha256?: string;
      savedUri?: string;
    };
    if (!finishRes.ok || !finishBody.verified) {
      throw new Error(
        finishBody.error ?? `Receiver could not verify ${declaredMeta.name} (HTTP ${finishRes.status})`
      );
    }

    return {
      index,
      name: declaredMeta.name,
      sizeBytes: declaredMeta.sizeBytes,
      mimeType: declaredMeta.mimeType,
      sha256: finishBody.sha256 || declaredMeta.sha256,
      verified: true,
      savedUri: finishBody.savedUri
    };
  }

  async cancelUpload(): Promise<void> {
    if (!this.token) return;
    const url = `${this.requireBaseUrl()}/api/v1/upload/cancel`;
    await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      },
      body: '{}'
    }).catch(() => undefined);
  }
}

export const UPLOAD_CHUNK_BYTES = 256 * 1024;

export interface UploadInitResponse {
  protocolVersion: string;
  ok: boolean;
  fileCount: number;
  maxChunkBytes: number;
}

export interface UploadCompletedResult {
  index: number;
  name: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
  verified: boolean;
  savedUri?: string;
}

export async function computeBlobSha256(
  blob: Blob,
  onProgress?: (bytesHashed: number, totalBytes: number) => void
): Promise<string> {
  const hasher = new Sha256();
  const total = blob.size;
  if (total === 0) {
    onProgress?.(0, 0);
    return hasher.digestHex();
  }

  const sliceSize = 256 * 1024;
  let offset = 0;
  while (offset < total) {
    const end = Math.min(total, offset + sliceSize);
    const buf = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
    hasher.update(buf);
    offset = end;
    onProgress?.(offset, total);
  }
  return hasher.digestHex();
}

