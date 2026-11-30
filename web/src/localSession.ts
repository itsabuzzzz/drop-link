import QRCode from 'qrcode';
import { PROTOCOL_VERSION, detectBrowserPlatform, isPrivateLanIpv4, sanitizeFileName } from './protocol';
import { Sha256, sha256Hex } from './sha256';
import type { QueuedFileItem } from './transferState';

export const SESSION_EXPIRY_MS = 10 * 60 * 1000;
export const OFFER_TOKEN_PREFIX = 'dlo1:';
export const ANSWER_TOKEN_PREFIX = 'dla1:';
const P2P_CHUNK_BYTES = 64 * 1024;

export interface LocalNetworkDiscoveryResult {
  primaryIp: string | null;
  allIps: string[];
  mdnsHost: string | null;
  networkLabel: string;
  statusNote: string;
}

export interface CompactOfferPayload {
  v: 1;
  t: 'o';
  sid: string;
  exp: number;
  hostIp?: string;
  senderName: string;
  sdp: string;
}

export interface CompactAnswerPayload {
  v: 1;
  t: 'a';
  sid: string;
  exp: number;
  codeProof: string;
  peerName: string;
  peerPlatform: string;
  sdp: string;
}

export interface GeneratedSendSessionState {
  sessionId: string;
  secretCode: string;
  expiresAtMs: number;
  hostIp: string | null;
  allIps: string[];
  mdnsHost: string | null;
  networkLabel: string;
  networkNote: string;
  offerToken: string;
  shareUrl: string;
  qrDataUrl: string;
  webrtcReady: boolean;
  peerName: string | null;
  peerPlatform: string | null;
  peerPendingApproval: boolean;
  peerApproved: boolean;
  connectedChannelOpen: boolean;
}

export function isBroadcastableLanIpv4(rawHost: string): boolean {
  const clean = rawHost.trim().toLowerCase();
  if (!clean || clean === 'localhost' || clean.startsWith('127.')) return false;
  return isPrivateLanIpv4(clean);
}

export function generateSixDigitCode(previousCode = ''): string {
  const buf = new Uint32Array(1);
  let candidate = '';
  let guard = 0;
  do {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(buf);
      candidate = String(buf[0] % 1_000_000).padStart(6, '0');
    } else {
      candidate = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
    }
    guard += 1;
  } while (candidate === previousCode && guard < 16);
  return candidate;
}

export function generateSessionId(): string {
  const bytes = new Uint8Array(9);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return toBase64Url(bytes);
}

export function pickPreferredNetworkIp(ips: string[]): string | null {
  const unique = Array.from(new Set(ips.map((x) => x.trim()).filter(isBroadcastableLanIpv4)));
  if (unique.length === 0) return null;
  const priority = (ip: string): number => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    if (ip.startsWith('172.')) return 2;
    return 3;
  };
  return unique.sort((a, b) => priority(a) - priority(b))[0];
}

export function parseHostCandidatesFromSdp(sdpOrLines: string): {
  ips: string[];
  mdnsHosts: string[];
} {
  const ips: string[] = [];
  const mdnsHosts: string[] = [];
  const lines = sdpOrLines.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Standard ICE candidate line: a=candidate:<foundation> <component> <protocol> <priority> <address> <port> typ host ...
    // Wait: filter to typ host so server-reflexive/relay never count as local LAN IP
    if (!/\btyp\s+host\b/i.test(line)) continue;
    const match = line.match(
      /candidate:\S+\s+\d+\s+\S+\s+\d+\s+([^\s]+)\s+\d+\s+typ\s+host\b/i
    );
    if (!match) continue;
    const host = match[1].trim();
    if (isBroadcastableLanIpv4(host)) {
      if (!ips.includes(host)) ips.push(host);
    } else if (/\.local$/i.test(host)) {
      if (!mdnsHosts.includes(host)) mdnsHosts.push(host);
    }
  }

  return { ips, mdnsHosts };
}

function readNavigatorConnectionLabel(): string {
  if (typeof navigator === 'undefined') return 'Local Wi-Fi';
  const nav = navigator as Navigator & {
    connection?: { type?: string; effectiveType?: string };
  };
  const connType = nav.connection?.type?.toLowerCase();
  if (connType === 'wifi') return 'Wi-Fi Connected';
  if (connType === 'ethernet') return 'Ethernet / LAN';
  if (connType === 'cellular') return 'Cellular / Hotspot';
  return 'Local Wi-Fi';
}

export async function discoverLocalNetworkInfo(timeoutMs = 1100): Promise<LocalNetworkDiscoveryResult> {
  const networkLabel = readNavigatorConnectionLabel();
  if (typeof RTCPeerConnection === 'undefined') {
    return {
      primaryIp: null,
      allIps: [],
      mdnsHost: null,
      networkLabel,
      statusNote: 'Browser WebRTC discovery unavailable here. Use the generated QR & 6-digit code.'
    };
  }

  return new Promise((resolve) => {
    const discoveredIps: string[] = [];
    const discoveredMdns: string[] = [];
    let settled = false;
    let pc: RTCPeerConnection | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (pc) {
        try {
          pc.onicecandidate = null;
          pc.onicegatheringstatechange = null;
          pc.close();
        } catch {
          // Ignore close errors
        }
        pc = null;
      }
      const primaryIp = pickPreferredNetworkIp(discoveredIps);
      const mdnsHost = discoveredMdns[0] ?? null;
      let statusNote = '';
      if (primaryIp) {
        statusNote = `Detected live LAN IP ${primaryIp} (${networkLabel})`;
      } else if (mdnsHost) {
        statusNote = `Browser masked raw IP via mDNS (${mdnsHost}); ICE candidates remain embedded in QR.`;
      } else {
        statusNote = 'Local network active; direct P2P candidates embedded inside generated QR.';
      }
      resolve({
        primaryIp,
        allIps: discoveredIps,
        mdnsHost,
        networkLabel,
        statusNote
      });
    };

    const timer = setTimeout(finish, timeoutMs);

    try {
      pc = new RTCPeerConnection({ iceServers: [] });
      pc.createDataChannel('droplink-probe');
      pc.onicecandidate = (evt) => {
        if (evt.candidate?.candidate) {
          const parsed = parseHostCandidatesFromSdp(evt.candidate.candidate);
          for (const ip of parsed.ips) {
            if (!discoveredIps.includes(ip)) discoveredIps.push(ip);
          }
          for (const h of parsed.mdnsHosts) {
            if (!discoveredMdns.includes(h)) discoveredMdns.push(h);
          }
          if (pickPreferredNetworkIp(discoveredIps)) {
            clearTimeout(timer);
            finish();
          }
        } else if (evt.candidate === null) {
          clearTimeout(timer);
          if (pc?.localDescription?.sdp) {
            const parsed = parseHostCandidatesFromSdp(pc.localDescription.sdp);
            for (const ip of parsed.ips) {
              if (!discoveredIps.includes(ip)) discoveredIps.push(ip);
            }
            for (const h of parsed.mdnsHosts) {
              if (!discoveredMdns.includes(h)) discoveredMdns.push(h);
            }
          }
          finish();
        }
      };

      void pc
        .createOffer()
        .then((offer) => pc?.setLocalDescription(offer))
        .catch(() => {
          clearTimeout(timer);
          finish();
        });
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function encodeCompactToken(prefix: string, payload: unknown): Promise<string> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      await writer.write(new Uint8Array(jsonBytes));
      await writer.close();
      const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
      return `${prefix}z:${toBase64Url(compressed)}`;
    } catch {
      // Fallback below
    }
  }
  return `${prefix}u:${toBase64Url(jsonBytes)}`;
}

export async function decodeCompactToken<T>(token: string, expectedPrefix: string): Promise<T | null> {
  const trimmed = token.trim();
  if (!trimmed.startsWith(expectedPrefix)) return null;
  const rest = trimmed.slice(expectedPrefix.length);
  try {
    let jsonBytes: Uint8Array;
    if (rest.startsWith('z:')) {
      if (typeof DecompressionStream === 'undefined') return null;
      const raw = fromBase64Url(rest.slice(2));
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      await writer.write(raw);
      await writer.close();
      jsonBytes = new Uint8Array(await new Response(ds.readable).arrayBuffer());
    } else if (rest.startsWith('u:')) {
      jsonBytes = fromBase64Url(rest.slice(2));
    } else {
      return null;
    }
    return JSON.parse(new TextDecoder().decode(jsonBytes)) as T;
  } catch {
    return null;
  }
}

export function extractTokenFromInput(rawInput: string, prefix: string, queryParamName: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(prefix)) return trimmed;

  // Check URL query or hash parameters: ?offer=..., #/receive?o=...
  try {
    const asUrl = /^https?:\/\//i.test(trimmed) ? new URL(trimmed) : null;
    if (asUrl) {
      const fromSearch = asUrl.searchParams.get(queryParamName);
      if (fromSearch && fromSearch.startsWith(prefix)) return fromSearch;
      const hashQueryIdx = asUrl.hash.indexOf('?');
      if (hashQueryIdx >= 0) {
        const hashParams = new URLSearchParams(asUrl.hash.slice(hashQueryIdx + 1));
        const fromHash = hashParams.get(queryParamName);
        if (fromHash && fromHash.startsWith(prefix)) return fromHash;
      }
    }
  } catch {
    // Ignore invalid URL
  }
  return null;
}

export async function generateQrDataUrl(content: string): Promise<string> {
  return QRCode.toDataURL(content, {
    errorCorrectionLevel: 'L',
    margin: 2,
    width: 480,
    color: {
      dark: '#0f172a',
      light: '#ffffff'
    }
  });
}

export function compactSdpForDataChannel(rawSdp: string): string {
  const keepPrefixes = [
    'v=',
    'o=',
    's=',
    't=',
    'a=group:',
    'a=msid-semantic:',
    'm=',
    'c=',
    'a=ice-ufrag:',
    'a=ice-pwd:',
    'a=ice-options:',
    'a=fingerprint:',
    'a=setup:',
    'a=mid:',
    'a=sctp-port:',
    'a=max-message-size:',
    'a=candidate:'
  ];
  const lines = rawSdp
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && keepPrefixes.some((p) => line.startsWith(p)));
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : rawSdp;
}

export function buildWebShareUrl(opts: {
  originAndPath: string;
  offerToken?: string;
  sessionId: string;
  hostIp?: string | null;
  code?: string;
  expiresAtMs: number;
}): string {
  const cleanBase = opts.originAndPath.split('#')[0].split('?')[0];
  const params = new URLSearchParams({
    v: '1',
    sid: opts.sessionId,
    exp: String(Math.floor(opts.expiresAtMs))
  });
  if (opts.hostIp && isBroadcastableLanIpv4(opts.hostIp)) {
    params.set('host', opts.hostIp);
  }
  if (opts.code && /^\d{6}$/.test(opts.code)) {
    params.set('code', opts.code);
  }
  if (opts.offerToken) {
    params.set('o', opts.offerToken);
  }
  return `${cleanBase}#/receive?${params.toString()}`;
}

export function computeCodeProof(sessionId: string, sixDigitCode: string): string {
  return sha256Hex(new TextEncoder().encode(`droplink-v1:${sessionId.trim()}:${sixDigitCode.trim()}`));
}

export interface SendSessionEvents {
  onUpdate: () => void;
  onProgress: (pct: number, label: string, stats: string) => void;
  onCompleted: (fileNames: string[], totalBytes: number, firstSha: string) => void;
  onError: (message: string) => void;
}

export class WebRtcSendSessionHost {
  public state: GeneratedSendSessionState;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private files: QueuedFileItem<File>[] = [];
  private fileShaCache = new Map<string, string>();
  private cancelled = false;
  private paused = false;

  constructor(
    initial: GeneratedSendSessionState,
    files: QueuedFileItem<File>[],
    private readonly events: SendSessionEvents
  ) {
    this.state = initial;
    this.files = files;
  }

  static async create(opts: {
    files: QueuedFileItem<File>[];
    senderName: string;
    previousCode?: string;
    baseHref: string;
    events: SendSessionEvents;
  }): Promise<WebRtcSendSessionHost> {
    const sessionId = generateSessionId();
    const secretCode = generateSixDigitCode(opts.previousCode ?? '');
    const expiresAtMs = Date.now() + SESSION_EXPIRY_MS;

    const net: LocalNetworkDiscoveryResult = {
      primaryIp: null,
      allIps: [],
      mdnsHost: null,
      networkLabel: readNavigatorConnectionLabel(),
      statusNote: 'Local network active; direct P2P candidates embedded inside generated QR.'
    };

    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let gatheredSdp = '';
    let webrtcReady = false;
    let offerToken = '';

    if (typeof RTCPeerConnection !== 'undefined') {
      try {
        pc = new RTCPeerConnection({ iceServers: [] });
        dc = pc.createDataChannel('droplink-files', { ordered: true });
        dc.binaryType = 'arraybuffer';

        await new Promise<void>((resolve) => {
          let done = false;
          const finishGather = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const maxTimer = setTimeout(finishGather, 800);
          let earlyGraceTimer: ReturnType<typeof setTimeout> | null = null;

          pc!.onicecandidate = (ev) => {
            if (ev.candidate?.candidate) {
              const parsed = parseHostCandidatesFromSdp(ev.candidate.candidate);
              for (const ip of parsed.ips) {
                if (!net.allIps.includes(ip)) net.allIps.push(ip);
              }
              for (const h of parsed.mdnsHosts) {
                if (!net.mdnsHost) net.mdnsHost = h;
              }
              if (!net.primaryIp) {
                net.primaryIp = pickPreferredNetworkIp(net.allIps);
              }
              if (net.primaryIp && !earlyGraceTimer) {
                earlyGraceTimer = setTimeout(() => {
                  clearTimeout(maxTimer);
                  finishGather();
                }, 140);
              }
            }
            if (ev.candidate === null) {
              clearTimeout(maxTimer);
              if (earlyGraceTimer) clearTimeout(earlyGraceTimer);
              finishGather();
            }
          };
          void pc!
            .createOffer()
            .then((offer) => pc!.setLocalDescription(offer))
            .catch(() => {
              clearTimeout(maxTimer);
              if (earlyGraceTimer) clearTimeout(earlyGraceTimer);
              finishGather();
            });
        });

        gatheredSdp = pc.localDescription?.sdp ?? '';
        if (gatheredSdp) {
          const fromOffer = parseHostCandidatesFromSdp(gatheredSdp);
          for (const ip of fromOffer.ips) {
            if (!net.allIps.includes(ip)) net.allIps.push(ip);
          }
          if (!net.primaryIp) net.primaryIp = pickPreferredNetworkIp(net.allIps);
          if (!net.mdnsHost && fromOffer.mdnsHosts[0]) net.mdnsHost = fromOffer.mdnsHosts[0];

          const offerPayload: CompactOfferPayload = {
            v: 1,
            t: 'o',
            sid: sessionId,
            exp: expiresAtMs,
            ...(net.primaryIp ? { hostIp: net.primaryIp } : {}),
            senderName: opts.senderName,
            sdp: compactSdpForDataChannel(gatheredSdp)
          };
          offerToken = await encodeCompactToken(OFFER_TOKEN_PREFIX, offerPayload);
          webrtcReady = true;
        }
      } catch {
        pc?.close();
        pc = null;
        dc = null;
      }
    }

    const shareUrl = buildWebShareUrl({
      originAndPath: opts.baseHref,
      offerToken: offerToken || undefined,
      sessionId,
      hostIp: net.primaryIp,
      expiresAtMs
    });

    const compactFallbackUrl = buildWebShareUrl({
      originAndPath: opts.baseHref,
      sessionId,
      hostIp: net.primaryIp,
      code: secretCode,
      expiresAtMs
    });

    let qrDataUrl = '';
    const candidates = [shareUrl, offerToken, compactFallbackUrl].filter(
      (c, idx, arr) => Boolean(c) && arr.indexOf(c) === idx
    );
    for (const candidate of candidates) {
      if (candidate.length > 2700 && candidate !== compactFallbackUrl) continue;
      try {
        qrDataUrl = await generateQrDataUrl(candidate);
        break;
      } catch {
        // Try progressively smaller QR payload
      }
    }
    if (!qrDataUrl) {
      qrDataUrl = await generateQrDataUrl(compactFallbackUrl);
    }

    const statusNote = net.primaryIp
      ? `Detected live LAN IP ${net.primaryIp} (${net.networkLabel})`
      : net.mdnsHost
        ? `Browser masked raw IP via mDNS (${net.mdnsHost}); ICE candidates remain embedded in QR.`
        : net.statusNote;

    const host = new WebRtcSendSessionHost(
      {
        sessionId,
        secretCode,
        expiresAtMs,
        hostIp: net.primaryIp,
        allIps: net.allIps,
        mdnsHost: net.mdnsHost,
        networkLabel: net.networkLabel,
        networkNote: statusNote,
        offerToken,
        shareUrl,
        qrDataUrl,
        webrtcReady,
        peerName: null,
        peerPlatform: null,
        peerPendingApproval: false,
        peerApproved: false,
        connectedChannelOpen: false
      },
      opts.files,
      opts.events
    );
    host.pc = pc;
    host.dc = dc;
    host.wireDataChannel();
    return host;
  }

  private wireDataChannel(): void {
    if (!this.dc) return;
    this.dc.onopen = () => {
      this.state.connectedChannelOpen = true;
      this.events.onUpdate();
    };
    this.dc.onclose = () => {
      this.state.connectedChannelOpen = false;
      this.events.onUpdate();
    };
    this.dc.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string;
          codeProof?: string;
          peerName?: string;
          peerPlatform?: string;
        };
        if (msg.type === 'auth') {
          const expected = computeCodeProof(this.state.sessionId, this.state.secretCode);
          if (msg.codeProof !== expected) {
            this.dc?.send(JSON.stringify({ type: 'auth-error', error: 'Invalid 6-digit pairing code.' }));
            this.events.onError('Receiver entered an incorrect 6-digit code.');
            return;
          }
          this.state.peerName = String(msg.peerName || 'Browser Peer').slice(0, 48);
          this.state.peerPlatform = String(msg.peerPlatform || 'Web Browser').slice(0, 32);
          this.state.peerPendingApproval = true;
          this.dc?.send(JSON.stringify({ type: 'auth-ok', sid: this.state.sessionId }));
          this.events.onUpdate();
        } else if (msg.type === 'accept') {
          void this.streamAllFiles();
        } else if (msg.type === 'reject') {
          this.events.onError(`${this.state.peerName ?? 'Receiver'} declined the files.`);
          this.close();
        } else if (msg.type === 'pause') {
          this.paused = true;
          this.events.onUpdate();
        } else if (msg.type === 'resume') {
          this.paused = false;
          this.events.onUpdate();
        } else if (msg.type === 'cancel') {
          this.cancelled = true;
          this.events.onError('Transfer cancelled by receiver.');
          this.close();
        }
      } catch {
        // Ignore malformed messages
      }
    };
  }

  async refreshNetworkIp(): Promise<LocalNetworkDiscoveryResult> {
    const net = await discoverLocalNetworkInfo();
    this.state.hostIp = net.primaryIp ?? this.state.hostIp;
    this.state.allIps = net.allIps.length > 0 ? net.allIps : this.state.allIps;
    this.state.mdnsHost = net.mdnsHost ?? this.state.mdnsHost;
    this.state.networkLabel = net.networkLabel;
    this.state.networkNote = net.statusNote;
    this.events.onUpdate();
    return net;
  }

  async acceptAnswerToken(rawInput: string): Promise<void> {
    if (!this.pc) {
      throw new Error('WebRTC direct connection is unavailable in this browser.');
    }
    const token = extractTokenFromInput(rawInput, ANSWER_TOKEN_PREFIX, 'a') ?? rawInput.trim();
    const answer = await decodeCompactToken<CompactAnswerPayload>(token, ANSWER_TOKEN_PREFIX);
    if (!answer || answer.t !== 'a') {
      throw new Error('Invalid DropLink Receiver Reply token.');
    }
    if (answer.sid !== this.state.sessionId) {
      throw new Error('This Receiver Reply belongs to a different transfer session.');
    }
    if (Date.now() > answer.exp || Date.now() > this.state.expiresAtMs) {
      throw new Error('Transfer session expired after 10 minutes.');
    }
    const expectedProof = computeCodeProof(this.state.sessionId, this.state.secretCode);
    if (answer.codeProof !== expectedProof) {
      throw new Error('Receiver submitted an incorrect 6-digit code.');
    }

    this.state.peerName = String(answer.peerName || 'Browser Receiver').slice(0, 48);
    this.state.peerPlatform = String(answer.peerPlatform || 'Web Browser').slice(0, 32);
    await this.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    this.state.peerPendingApproval = true;
    this.events.onUpdate();
  }

  async approvePeer(): Promise<void> {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new Error('Waiting for peer local Wi-Fi DataChannel to finish connecting…');
    }
    this.state.peerPendingApproval = false;
    this.state.peerApproved = true;

    const manifests = [];
    for (let i = 0; i < this.files.length; i += 1) {
      const item = this.files[i];
      let sha = this.fileShaCache.get(item.id);
      if (!sha) {
        const hasher = new Sha256();
        let off = 0;
        while (off < item.file.size) {
          const slice = item.file.slice(off, Math.min(item.file.size, off + 256 * 1024));
          hasher.update(new Uint8Array(await slice.arrayBuffer()));
          off += slice.size;
        }
        sha = hasher.digestHex();
        this.fileShaCache.set(item.id, sha);
      }
      manifests.push({
        index: i,
        name: item.safeName,
        sizeBytes: item.file.size,
        mimeType: item.mimeType,
        extension: item.extension,
        sha256: sha
      });
    }

    this.dc.send(JSON.stringify({ type: 'manifest', protocolVersion: PROTOCOL_VERSION, files: manifests }));
    this.events.onUpdate();
  }

  denyPeer(): void {
    try {
      this.dc?.send(JSON.stringify({ type: 'rejected' }));
    } catch {
      // Ignore send error
    }
    this.close();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  private async streamAllFiles(): Promise<void> {
    if (!this.dc || this.dc.readyState !== 'open') return;
    const totalBytes = this.files.reduce((sum, f) => sum + f.file.size, 0);
    let bytesSentTotal = 0;
    const startedAt = Date.now();
    this.dc.bufferedAmountLowThreshold = 256 * 1024;

    try {
      for (let i = 0; i < this.files.length; i += 1) {
        const item = this.files[i];
        const sha = this.fileShaCache.get(item.id) ?? '';
        this.dc.send(
          JSON.stringify({
            type: 'file-start',
            index: i,
            name: item.safeName,
            sizeBytes: item.file.size,
            mimeType: item.mimeType,
            sha256: sha
          })
        );

        let offset = 0;
        while (offset < item.file.size) {
          if (this.cancelled) throw new Error('Transfer cancelled.');
          while (this.paused) {
            await new Promise((r) => setTimeout(r, 200));
            if (this.cancelled) throw new Error('Transfer cancelled.');
          }
          while (this.dc && this.dc.bufferedAmount > 1024 * 1024) {
            await new Promise<void>((resolve) => {
              if (!this.dc) return resolve();
              const onLow = () => {
                this.dc?.removeEventListener('bufferedamountlow', onLow);
                resolve();
              };
              this.dc.addEventListener('bufferedamountlow', onLow, { once: true });
              setTimeout(resolve, 150);
            });
          }

          const end = Math.min(item.file.size, offset + P2P_CHUNK_BYTES);
          const buf = await item.file.slice(offset, end).arrayBuffer();
          this.dc.send(buf);
          offset = end;
          const aggregate = bytesSentTotal + offset;
          const pct = totalBytes > 0 ? Math.min(100, Math.round((aggregate / totalBytes) * 100)) : 100;
          const elapsed = Math.max(0.2, (Date.now() - startedAt) / 1000);
          const speed = Math.round(aggregate / elapsed);
          this.events.onProgress(pct, `Sending ${item.safeName}`, `${aggregate} / ${totalBytes} (${speed} B/s)`);
        }

        this.dc.send(JSON.stringify({ type: 'file-end', index: i, sha256: sha }));
        bytesSentTotal += item.file.size;
      }

      this.dc.send(JSON.stringify({ type: 'batch-complete' }));
      const firstSha = this.fileShaCache.get(this.files[0]?.id ?? '') ?? '';
      this.events.onCompleted(
        this.files.map((f) => f.safeName),
        totalBytes,
        firstSha
      );
    } catch (err) {
      this.events.onError(err instanceof Error ? err.message : 'Local WebRTC transfer failed.');
    }
  }

  close(): void {
    this.cancelled = true;
    try {
      this.dc?.close();
    } catch {
      // Ignore
    }
    try {
      this.pc?.close();
    } catch {
      // Ignore
    }
    this.dc = null;
    this.pc = null;
  }
}

export interface WebRtcReceiveEvents {
  onManifest: (senderName: string, files: Array<{ index: number; name: string; sizeBytes: number; mimeType: string; sha256: string }>) => void;
  onProgress: (pct: number, label: string, bytesDone: number, totalBytes: number, speedBps: number) => void;
  onFileSaved: (name: string, sizeBytes: number, mimeType: string, sha256: string, blob: Blob) => void;
  onCompleted: () => void;
  onError: (msg: string) => void;
}

export class WebRtcReceivePeer {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  public answerToken = '';
  public answerQrDataUrl = '';
  public senderName = 'Web Peer';
  public sessionId = '';
  public senderHostIp: string | null = null;

  private activeFiles: Array<{ index: number; name: string; sizeBytes: number; mimeType: string; sha256: string }> = [];
  private currentFileIndex = -1;
  private currentChunks: Uint8Array[] = [];
  private currentHasher: Sha256 | null = null;
  private currentReceived = 0;
  private totalBatchBytes = 0;
  private batchCompletedBytes = 0;
  private startedAt = 0;

  constructor(private readonly events: WebRtcReceiveEvents) {}

  async acceptOfferAndCreateReply(opts: {
    offerToken: string;
    sixDigitCode: string;
    peerName: string;
  }): Promise<{ answerToken: string; answerQrDataUrl: string; hostIp: string | null; senderName: string }> {
    const cleanCode = opts.sixDigitCode.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      throw new Error('Enter the 6-digit code displayed on the sender device.');
    }
    const token = extractTokenFromInput(opts.offerToken, OFFER_TOKEN_PREFIX, 'o') ?? opts.offerToken.trim();
    const offer = await decodeCompactToken<CompactOfferPayload>(token, OFFER_TOKEN_PREFIX);
    if (!offer || offer.t !== 'o') {
      throw new Error('Invalid DropLink Transfer Offer link or QR.');
    }
    if (Date.now() > offer.exp) {
      throw new Error('This transfer session expired after 10 minutes.');
    }
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('Direct WebRTC pairing requires a modern browser.');
    }

    this.sessionId = offer.sid;
    this.senderName = sanitizeFileName(offer.senderName || 'Web Peer');
    this.senderHostIp = offer.hostIp ?? null;

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.ondatachannel = (evt) => {
      this.dc = evt.channel;
      this.dc.binaryType = 'arraybuffer';
      this.wireChannel(cleanCode, opts.peerName);
    };

    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = setTimeout(finish, 1100);
      pc.onicecandidate = (ev) => {
        if (ev.candidate === null) {
          clearTimeout(timer);
          finish();
        }
      };
    });

    const answerPayload: CompactAnswerPayload = {
      v: 1,
      t: 'a',
      sid: offer.sid,
      exp: offer.exp,
      codeProof: computeCodeProof(offer.sid, cleanCode),
      peerName: opts.peerName,
      peerPlatform: detectBrowserPlatform(),
      sdp: pc.localDescription?.sdp ?? answer.sdp ?? ''
    };
    this.answerToken = await encodeCompactToken(ANSWER_TOKEN_PREFIX, answerPayload);
    this.answerQrDataUrl = await generateQrDataUrl(this.answerToken);
    return {
      answerToken: this.answerToken,
      answerQrDataUrl: this.answerQrDataUrl,
      hostIp: this.senderHostIp,
      senderName: this.senderName
    };
  }

  private wireChannel(code: string, peerName: string): void {
    if (!this.dc) return;
    this.dc.onopen = () => {
      this.dc?.send(
        JSON.stringify({
          type: 'auth',
          codeProof: computeCodeProof(this.sessionId, code),
          peerName,
          peerPlatform: detectBrowserPlatform()
        })
      );
    };
    this.dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            error?: string;
            files?: Array<{ index: number; name: string; sizeBytes: number; mimeType: string; sha256: string }>;
            index?: number;
            sha256?: string;
          };
          if (msg.type === 'auth-error') {
            this.events.onError(msg.error ?? 'Authentication failed.');
            this.close();
          } else if (msg.type === 'rejected') {
            this.events.onError(`${this.senderName} declined your connection.`);
            this.close();
          } else if (msg.type === 'manifest' && Array.isArray(msg.files)) {
            this.activeFiles = msg.files;
            this.totalBatchBytes = msg.files.reduce((s, f) => s + f.sizeBytes, 0);
            this.batchCompletedBytes = 0;
            this.events.onManifest(this.senderName, msg.files);
          } else if (msg.type === 'file-start' && typeof msg.index === 'number') {
            if (this.startedAt === 0) this.startedAt = Date.now();
            this.currentFileIndex = msg.index;
            this.currentChunks = [];
            this.currentHasher = new Sha256();
            this.currentReceived = 0;
          } else if (msg.type === 'file-end' && typeof msg.index === 'number') {
            const meta = this.activeFiles[this.currentFileIndex];
            if (meta && this.currentHasher) {
              const digest = this.currentHasher.digestHex().toLowerCase();
              const target = (meta.sha256 || msg.sha256 || '').toLowerCase();
              if (target && digest !== target) {
                this.events.onError(`SHA-256 checksum mismatch for ${meta.name}`);
                this.close();
                return;
              }
              const blob = new Blob(this.currentChunks as BlobPart[], {
                type: meta.mimeType || 'application/octet-stream'
              });
              this.batchCompletedBytes += meta.sizeBytes;
              this.events.onFileSaved(meta.name, meta.sizeBytes, meta.mimeType, digest, blob);
            }
          } else if (msg.type === 'batch-complete') {
            this.events.onCompleted();
          }
        } catch {
          // Ignore malformed JSON control
        }
        return;
      }

      if (ev.data instanceof ArrayBuffer && this.currentHasher && this.currentFileIndex >= 0) {
        const chunk = new Uint8Array(ev.data);
        this.currentHasher.update(chunk);
        this.currentChunks.push(chunk);
        this.currentReceived += chunk.byteLength;
        const done = this.batchCompletedBytes + this.currentReceived;
        const pct =
          this.totalBatchBytes > 0 ? Math.min(100, Math.round((done / this.totalBatchBytes) * 100)) : 100;
        const elapsed = Math.max(0.2, (Date.now() - this.startedAt) / 1000);
        const speed = Math.round(done / elapsed);
        const meta = this.activeFiles[this.currentFileIndex];
        this.events.onProgress(pct, `Receiving ${meta?.name ?? 'file'}`, done, this.totalBatchBytes, speed);
      }
    };
  }

  acceptFiles(): void {
    this.dc?.send(JSON.stringify({ type: 'accept' }));
  }

  rejectFiles(): void {
    try {
      this.dc?.send(JSON.stringify({ type: 'reject' }));
    } catch {
      // Ignore
    }
    this.close();
  }

  setPaused(paused: boolean): void {
    try {
      this.dc?.send(JSON.stringify({ type: paused ? 'pause' : 'resume' }));
    } catch {
      // Ignore
    }
  }

  cancel(): void {
    try {
      this.dc?.send(JSON.stringify({ type: 'cancel' }));
    } catch {
      // Ignore
    }
    this.close();
  }

  close(): void {
    try {
      this.dc?.close();
    } catch {
      // Ignore
    }
    try {
      this.pc?.close();
    } catch {
      // Ignore
    }
    this.dc = null;
    this.pc = null;
  }
}
