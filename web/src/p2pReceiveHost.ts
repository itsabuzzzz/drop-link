import {
  ANSWER_TOKEN_PREFIX,
  CompactAnswerPayload,
  CompactReceiveOfferPayload,
  RECEIVE_TOKEN_PREFIX,
  SESSION_EXPIRY_MS,
  buildWebReceiveShareUrl,
  compactSdpForDataChannel,
  computeCodeProof,
  decodeCompactToken,
  encodeCompactToken,
  extractTokenFromInput,
  generateQrDataUrl,
  generateSessionId,
  generateSixDigitCode,
  parseHostCandidatesFromSdp,
  pickPreferredNetworkIp,
  readNavigatorConnectionLabel
} from './localSession';
import {
  DATA_CHANNEL_LABEL,
  FileSystemWritableLike,
  OpenWritableForFileFn,
  P2PFileSavedPayload,
  ReceivedManifestFile,
  WebRtcFileSink,
  buildQueuedFileManifest,
  streamQueuedFilesOverDataChannel
} from './p2pTransfer';
import { deduplicateBatchFileNames } from './permissions';
import { PROTOCOL_VERSION, detectBrowserPlatform, sanitizeFileName } from './protocol';
import { getRtcConfiguration } from './rtcConfig';
import type { BroadcastChannelSignaling, HttpSignalingClient, WebSocketSignalingClient } from './signaling';
import type { QueuedFileItem } from './transferState';

export interface GeneratedReceiveSessionState {
  sessionId: string;
  secretCode: string;
  expiresAtMs: number;
  hostIp: string | null;
  networkLabel: string;
  receiveOfferToken: string;
  shareUrl: string;
  qrDataUrl: string;
  webrtcReady: boolean;
  signalingMode: 'ws+http' | 'http+local' | 'local-tabs' | 'qr-manual';
  signalingStatus: string;
  senderName: string | null;
  senderPlatform: string | null;
  incomingPendingApproval: boolean;
  incomingApproved: boolean;
  incomingFiles: ReceivedManifestFile[];
  connectedChannelOpen: boolean;
}

export interface ReceiveSessionHostEvents {
  onUpdate: () => void;
  onIncomingManifest: (senderName: string, files: ReceivedManifestFile[]) => void;
  onProgress: (
    pct: number,
    label: string,
    bytesDone: number,
    totalBytes: number,
    speedBps: number
  ) => void;
  onFileSaved: (saved: P2PFileSavedPayload) => void;
  onCompleted: () => void;
  onError: (message: string) => void;
}

export class WebRtcReceiveSessionHost {
  public state: GeneratedReceiveSessionState;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private sink: WebRtcFileSink;
  private senderVerified = false;
  private acceptedRemoteSdp = false;
  private closed = false;
  private signalingClient: HttpSignalingClient | null = null;
  private wsSignalingClient: WebSocketSignalingClient | null = null;
  private signalingHostToken = '';
  private signalingPollTimer: ReturnType<typeof setTimeout> | null = null;
  private unregisterBroadcast: (() => void) | null = null;
  private wsCleanups: Array<() => void> = [];
  private pendingRemoteCandidates: string[] = [];
  private localCandidatesSent = new Set<string>();

  constructor(
    initial: GeneratedReceiveSessionState,
    private readonly events: ReceiveSessionHostEvents,
    openWriter?: OpenWritableForFileFn
  ) {
    this.state = initial;
    this.sink = new WebRtcFileSink(
      {
        onProgress: events.onProgress,
        onFileSaved: events.onFileSaved,
        onCompleted: events.onCompleted,
        onError: (msg) => {
          events.onError(msg);
          this.close();
        }
      },
      openWriter
    );
  }

  static async create(opts: {
    receiverName: string;
    previousCode?: string;
    baseHref: string;
    signalingClient?: HttpSignalingClient | null;
    wsSignalingClient?: WebSocketSignalingClient | null;
    broadcastSignaling?: BroadcastChannelSignaling | null;
    peerFactory?: () => RTCPeerConnection;
    rtcConfig?: RTCConfiguration;
    openWriter?: OpenWritableForFileFn;
    events: ReceiveSessionHostEvents;
  }): Promise<WebRtcReceiveSessionHost> {
    let sessionId = generateSessionId();
    let secretCode = generateSixDigitCode(opts.previousCode ?? '');
    let expiresAtMs = Date.now() + SESSION_EXPIRY_MS;
    const networkLabel = readNavigatorConnectionLabel();
    const discoveredIps: string[] = [];

    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let gatheredSdp = '';
    let webrtcReady = false;
    let receiveOfferToken = '';
    const gatheredHostCandidates: string[] = [];
    let trickleHostRef: WebRtcReceiveSessionHost | null = null;

    if (opts.peerFactory || typeof RTCPeerConnection !== 'undefined') {
      try {
        pc = opts.peerFactory ? opts.peerFactory() : new RTCPeerConnection(opts.rtcConfig ?? getRtcConfiguration());
        dc = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
        dc.binaryType = 'arraybuffer';

        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const maxTimer = setTimeout(finish, 900);
          let earlyTimer: ReturnType<typeof setTimeout> | null = null;

          pc!.onicecandidate = (ev) => {
            if (ev.candidate?.candidate) {
              const candLine = ev.candidate.candidate.trim();
              if (candLine && !gatheredHostCandidates.includes(candLine)) {
                gatheredHostCandidates.push(candLine);
              }
              if (trickleHostRef) {
                trickleHostRef.forwardLocalIceCandidate(candLine);
              }
              const parsed = parseHostCandidatesFromSdp(candLine);
              for (const ip of parsed.ips) {
                if (!discoveredIps.includes(ip)) discoveredIps.push(ip);
              }
              if (pickPreferredNetworkIp(discoveredIps) && !earlyTimer && done === false) {
                earlyTimer = setTimeout(() => {
                  clearTimeout(maxTimer);
                  finish();
                }, 160);
              }
            }
            if (ev.candidate === null) {
              clearTimeout(maxTimer);
              if (earlyTimer) clearTimeout(earlyTimer);
              finish();
            }
          };

          void pc!
            .createOffer()
            .then((offer) => pc!.setLocalDescription(offer))
            .catch(() => {
              clearTimeout(maxTimer);
              if (earlyTimer) clearTimeout(earlyTimer);
              finish();
            });
        });

        gatheredSdp = pc.localDescription?.sdp ?? '';
        if (gatheredSdp) {
          const fromOffer = parseHostCandidatesFromSdp(gatheredSdp);
          for (const ip of fromOffer.ips) {
            if (!discoveredIps.includes(ip)) discoveredIps.push(ip);
          }
          const payload: CompactReceiveOfferPayload = {
            v: 1,
            t: 'r',
            sid: sessionId,
            exp: expiresAtMs,
            receiverName: opts.receiverName,
            code: secretCode,
            sdp: compactSdpForDataChannel(gatheredSdp)
          };
          receiveOfferToken = await encodeCompactToken(RECEIVE_TOKEN_PREFIX, payload);
          webrtcReady = true;
        }
      } catch {
        pc?.close();
        pc = null;
        dc = null;
      }
    }

    let signalingHostToken = '';
    let activeWsClient: WebSocketSignalingClient | null = opts.wsSignalingClient ?? null;
    let ownsWsClient = false;
    let signalingMode: GeneratedReceiveSessionState['signalingMode'] = opts.broadcastSignaling?.isAvailable()
      ? 'local-tabs'
      : 'qr-manual';
    let signalingStatus =
      signalingMode === 'local-tabs'
        ? 'Waiting for Sender · Same-Browser & QR Ready'
        : 'Waiting for Sender · Scan Receive QR to Pair';

    if (gatheredSdp && (activeWsClient || opts.signalingClient)) {
      const compacted = compactSdpForDataChannel(gatheredSdp);
      if (!activeWsClient && opts.signalingClient) {
        activeWsClient = opts.signalingClient.createWebSocketClient();
        ownsWsClient = Boolean(activeWsClient);
      }
      if (activeWsClient) {
        try {
          await activeWsClient.connect(2200);
          const reg = await activeWsClient.createSession({
            sessionId,
            code: secretCode,
            role: 'receive',
            hostName: opts.receiverName,
            sdp: compacted,
            candidates: gatheredHostCandidates
          });
          sessionId = reg.sessionId;
          secretCode = reg.code;
          expiresAtMs = reg.expiresAtMs;
          signalingHostToken = reg.hostToken;
          signalingMode = 'ws+http';
          signalingStatus = 'Waiting for Sender · WebSocket & QR Ready';
        } catch {
          if (ownsWsClient) activeWsClient.close();
          activeWsClient = null;
        }
      }
      if (!signalingHostToken && opts.signalingClient) {
        try {
          const reg = await opts.signalingClient.createSession({
            sessionId,
            code: secretCode,
            role: 'receive',
            hostName: opts.receiverName,
            sdp: compacted,
            candidates: gatheredHostCandidates
          });
          sessionId = reg.sessionId;
          secretCode = reg.code;
          expiresAtMs = reg.expiresAtMs;
          signalingHostToken = reg.hostToken;
          signalingMode = 'http+local';
          signalingStatus = 'Waiting for Sender · Live Signaling & QR Ready';
        } catch {
          signalingStatus =
            signalingMode === 'local-tabs'
              ? 'Waiting for Sender · Same-Browser & QR Ready'
              : 'Waiting for Sender · QR Code Ready';
        }
      }
    }

    const shareUrl = buildWebReceiveShareUrl({
      originAndPath: opts.baseHref,
      receiveToken: receiveOfferToken || undefined,
      sessionId,
      code: secretCode,
      expiresAtMs
    });

    const compactFallbackUrl = buildWebReceiveShareUrl({
      originAndPath: opts.baseHref,
      sessionId,
      code: secretCode,
      expiresAtMs
    });

    let qrDataUrl = '';
    const qrCandidates = [shareUrl, receiveOfferToken, compactFallbackUrl].filter(
      (c, idx, arr) => Boolean(c) && arr.indexOf(c) === idx
    );
    for (const candidate of qrCandidates) {
      if (candidate.length > 2700 && candidate !== compactFallbackUrl) continue;
      try {
        qrDataUrl = await generateQrDataUrl(candidate);
        break;
      } catch {
        // Try smaller payload
      }
    }
    if (!qrDataUrl) {
      qrDataUrl = await generateQrDataUrl(compactFallbackUrl);
    }

    const host = new WebRtcReceiveSessionHost(
      {
        sessionId,
        secretCode,
        expiresAtMs,
        hostIp: pickPreferredNetworkIp(discoveredIps),
        networkLabel,
        receiveOfferToken,
        shareUrl,
        qrDataUrl,
        webrtcReady,
        signalingMode,
        signalingStatus,
        senderName: null,
        senderPlatform: null,
        incomingPendingApproval: false,
        incomingApproved: false,
        incomingFiles: [],
        connectedChannelOpen: false
      },
      opts.events,
      opts.openWriter
    );
    host.pc = pc;
    host.dc = dc;
    host.signalingClient = opts.signalingClient ?? null;
    host.wsSignalingClient = activeWsClient;
    host.signalingHostToken = signalingHostToken;
    for (const c of gatheredHostCandidates) host.localCandidatesSent.add(c);
    trickleHostRef = host;
    host.wireDataChannel();

    if (opts.broadcastSignaling && gatheredSdp) {
      host.unregisterBroadcast = opts.broadcastSignaling.registerHost({
        sessionId,
        code: secretCode,
        role: 'receive',
        hostName: opts.receiverName,
        hostSdp: compactSdpForDataChannel(gatheredSdp),
        hostCandidates: [],
        expiresAtMs,
        onPeerJoin: async (peer) => {
          host.state.senderName = peer.peerName;
          host.state.senderPlatform = peer.peerPlatform;
          if (peer.sdp && !host.acceptedRemoteSdp) {
            await host.applySenderAnswerSdp(peer.sdp, peer.peerName, peer.peerPlatform, peer.candidates);
          }
          return { status: 'paired' };
        }
      });
    }

    if (host.wsSignalingClient && host.signalingHostToken) {
      host.attachWebSocketListeners();
    } else if (host.signalingClient && host.signalingHostToken) {
      host.startSignalingPoll();
    }

    return host;
  }

  setPreopenedWriter(fileIndex: number, writer: FileSystemWritableLike): void {
    this.sink.setPreopenedWriter(fileIndex, writer);
  }

  private forwardLocalIceCandidate(candidateLine: string): void {
    const clean = candidateLine.trim();
    if (!clean || this.localCandidatesSent.has(clean) || !this.signalingHostToken || this.closed) return;
    this.localCandidatesSent.add(clean);
    if (this.wsSignalingClient?.isConnected()) {
      void this.wsSignalingClient.sendIceCandidates(this.state.sessionId, this.signalingHostToken, [clean]);
    } else if (this.signalingClient) {
      void this.signalingClient.submitCandidates(this.state.sessionId, this.signalingHostToken, { candidates: [clean] }).catch(() => undefined);
    }
  }

  private async addRemoteIceCandidates(candidates?: string[]): Promise<void> {
    if (!candidates || candidates.length === 0) return;
    for (const raw of candidates) {
      const clean = String(raw || '').trim();
      if (!clean) continue;
      if (!this.pc || !this.acceptedRemoteSdp) {
        if (!this.pendingRemoteCandidates.includes(clean)) {
          this.pendingRemoteCandidates.push(clean);
        }
        continue;
      }
      if (typeof (this.pc as unknown as { addIceCandidate?: unknown }).addIceCandidate === 'function') {
        try {
          await this.pc.addIceCandidate({ candidate: clean, sdpMid: '0', sdpMLineIndex: 0 });
        } catch {
          // Ignore incompatible candidate
        }
      }
    }
  }

  private attachWebSocketListeners(): void {
    const ws = this.wsSignalingClient;
    if (!ws) return;

    const handleSenderPayload = (peer: { peerName: string; peerPlatform: string; sdp?: string; candidates?: string[] }) => {
      if (this.closed) return;
      this.state.senderName = peer.peerName;
      this.state.senderPlatform = peer.peerPlatform;
      if (peer.sdp && !this.acceptedRemoteSdp) {
        void this.applySenderAnswerSdp(peer.sdp, peer.peerName, peer.peerPlatform, peer.candidates);
      } else {
        if (peer.candidates?.length) {
          void this.addRemoteIceCandidates(peer.candidates);
        }
        this.events.onUpdate();
      }
    };

    this.wsCleanups.push(
      ws.onPeerJoined(handleSenderPayload),
      ws.onPeerSignal(handleSenderPayload),
      ws.onIceCandidate((ev) => {
        if (ev.sessionId === this.state.sessionId && ev.from === 'peer') {
          void this.addRemoteIceCandidates(ev.candidates);
        }
      }),
      ws.onPeerDisconnected((ev) => {
        if (ev.sessionId === this.state.sessionId && !this.closed && !this.state.connectedChannelOpen) {
          this.state.signalingStatus = 'Waiting for Sender · Previous sender disconnected';
          this.events.onUpdate();
        }
      }),
      ws.onSessionExpired((ev) => {
        if (ev.sessionId === this.state.sessionId && !this.closed) {
          this.events.onError(ev.error || 'Receive session expired after 10 minutes.');
          this.close();
        }
      })
    );
  }

  private startSignalingPoll(): void {
    const tick = async () => {
      if (this.closed || !this.signalingClient || !this.signalingHostToken) return;
      if (Date.now() > this.state.expiresAtMs) return;
      try {
        const poll = await this.signalingClient.pollHostState(
          this.state.sessionId,
          this.signalingHostToken
        );
        if (poll.peer) {
          this.state.senderName = poll.peer.peerName;
          this.state.senderPlatform = poll.peer.peerPlatform;
          if (poll.peer.sdp && !this.acceptedRemoteSdp) {
            await this.applySenderAnswerSdp(
              poll.peer.sdp,
              poll.peer.peerName,
              poll.peer.peerPlatform,
              poll.peer.candidates
            );
            return;
          }
          if (poll.peer.candidates?.length) {
            await this.addRemoteIceCandidates(poll.peer.candidates);
          }
          this.events.onUpdate();
        }
      } catch {
        // Continue polling quietly while session is active
      }
      if (!this.closed && !this.acceptedRemoteSdp) {
        this.signalingPollTimer = setTimeout(tick, 900);
      }
    };
    this.signalingPollTimer = setTimeout(tick, 650);
  }

  private async applySenderAnswerSdp(
    sdp: string,
    peerName: string,
    peerPlatform: string,
    candidates?: string[]
  ): Promise<void> {
    if (!this.pc || this.acceptedRemoteSdp) return;
    this.acceptedRemoteSdp = true;
    this.state.senderName = String(peerName || 'Web Sender').slice(0, 48);
    this.state.senderPlatform = String(peerPlatform || 'Web Browser').slice(0, 32);
    this.state.signalingStatus = `Connecting to ${this.state.senderName}…`;
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
    const queued = [...this.pendingRemoteCandidates, ...(candidates ?? [])];
    this.pendingRemoteCandidates = [];
    await this.addRemoteIceCandidates(queued);
    this.events.onUpdate();
  }

  async acceptSenderReplyToken(rawInput: string): Promise<void> {
    if (!this.pc) {
      throw new Error('WebRTC direct connection is unavailable in this browser.');
    }
    const token = extractTokenFromInput(rawInput, ANSWER_TOKEN_PREFIX, 'a') ?? rawInput.trim();
    const answer = await decodeCompactToken<CompactAnswerPayload>(token, ANSWER_TOKEN_PREFIX);
    if (!answer || answer.t !== 'a') {
      throw new Error('Invalid DropLink Sender Reply token.');
    }
    if (answer.sid !== this.state.sessionId) {
      throw new Error('This Sender Reply belongs to a different transfer session.');
    }
    if (Date.now() > answer.exp || Date.now() > this.state.expiresAtMs) {
      throw new Error('Receive session expired after 10 minutes.');
    }
    const expectedProof = computeCodeProof(this.state.sessionId, this.state.secretCode);
    if (answer.codeProof !== expectedProof) {
      throw new Error('Sender submitted an incorrect 6-digit Receive Code.');
    }

    await this.applySenderAnswerSdp(answer.sdp, answer.peerName, answer.peerPlatform);
  }

  private wireDataChannel(): void {
    if (!this.dc) return;
    this.dc.onopen = () => {
      this.state.connectedChannelOpen = true;
      this.state.signalingStatus = 'Connected · Awaiting Sender Info';
      this.events.onUpdate();
    };
    this.dc.onclose = () => {
      this.state.connectedChannelOpen = false;
      this.events.onUpdate();
    };
    this.dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            codeProof?: string;
            peerName?: string;
            peerPlatform?: string;
            files?: ReceivedManifestFile[];
            index?: number;
            name?: string;
            sizeBytes?: number;
            mimeType?: string;
            sha256?: string;
          };

          if (msg.type === 'auth') {
            if (Date.now() > this.state.expiresAtMs) {
              this.dc?.send(
                JSON.stringify({ type: 'auth-error', error: 'Receive session expired after 10 minutes.' })
              );
              this.events.onError('Receive session expired.');
              this.close();
              return;
            }
            const expected = computeCodeProof(this.state.sessionId, this.state.secretCode);
            if (msg.codeProof !== expected) {
              this.dc?.send(
                JSON.stringify({ type: 'auth-error', error: 'Invalid 6-digit Receive Code.' })
              );
              this.events.onError('Sender entered an incorrect 6-digit Receive Code.');
              this.close();
              return;
            }
            this.senderVerified = true;
            this.state.senderName = sanitizeFileName(String(msg.peerName || 'Web Sender')).slice(0, 48);
            this.state.senderPlatform = String(msg.peerPlatform || 'Web Browser').slice(0, 32);
            this.state.signalingStatus = `Connected to ${this.state.senderName}`;
            this.dc?.send(JSON.stringify({ type: 'auth-ok', sid: this.state.sessionId }));
            this.events.onUpdate();
            return;
          }

          if (!this.senderVerified) {
            this.dc?.send(JSON.stringify({ type: 'auth-error', error: 'Authenticate with 6-digit code first.' }));
            return;
          }

          if (msg.type === 'manifest' && Array.isArray(msg.files)) {
            const uniqueNames = deduplicateBatchFileNames(msg.files.map((f) => String(f.name || 'file')));
            const normalized = msg.files.map((f, idx) => ({
              index: typeof f.index === 'number' ? f.index : idx,
              name: uniqueNames[idx],
              sizeBytes: Math.max(0, Number(f.sizeBytes) || 0),
              mimeType: String(f.mimeType || 'application/octet-stream'),
              sha256: String(f.sha256 || '').toLowerCase()
            }));
            this.sink.setManifest(normalized);
            this.state.incomingFiles = normalized;
            this.state.incomingPendingApproval = true;
            this.events.onIncomingManifest(this.state.senderName || 'Web Sender', normalized);
          } else if (msg.type === 'file-start' && typeof msg.index === 'number') {
            if (!this.state.incomingApproved) return;
            this.sink.enqueueStart(msg.index, {
              index: msg.index,
              name: msg.name,
              sizeBytes: msg.sizeBytes,
              mimeType: msg.mimeType,
              sha256: msg.sha256
            });
          } else if (msg.type === 'file-end' && typeof msg.index === 'number') {
            if (!this.state.incomingApproved) return;
            this.sink.enqueueEnd(msg.index, msg.sha256);
          } else if (msg.type === 'batch-complete') {
            if (!this.state.incomingApproved) return;
            this.sink.enqueueBatchComplete();
          } else if (msg.type === 'cancel') {
            this.events.onError('Sender cancelled the transfer.');
            this.close();
          }
        } catch {
          // Ignore malformed control payload
        }
        return;
      }

      if (this.senderVerified && this.state.incomingApproved && (ev.data instanceof ArrayBuffer || ev.data instanceof Uint8Array)) {
        this.sink.enqueueChunk(ev.data);
      }
    };
  }

  approveIncoming(): void {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new Error('Sender connection is not open.');
    }
    if (this.state.incomingApproved) return;
    this.state.incomingPendingApproval = false;
    this.state.incomingApproved = true;
    this.dc.send(JSON.stringify({ type: 'accept' }));
    this.events.onUpdate();
  }

  rejectIncoming(): void {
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
    this.closed = true;
    void this.sink.abortCurrentWriters();
    if (this.signalingPollTimer !== null) {
      clearTimeout(this.signalingPollTimer);
      this.signalingPollTimer = null;
    }
    for (const unsub of this.wsCleanups) unsub();
    this.wsCleanups = [];
    this.unregisterBroadcast?.();
    this.unregisterBroadcast = null;
    if (this.wsSignalingClient) {
      if (this.signalingHostToken) {
        void this.wsSignalingClient.leaveSession(this.state.sessionId, this.signalingHostToken);
      }
      this.wsSignalingClient.close();
      this.wsSignalingClient = null;
      this.signalingHostToken = '';
    } else if (this.signalingClient && this.signalingHostToken) {
      void this.signalingClient.deleteSession(this.state.sessionId, this.signalingHostToken);
      this.signalingHostToken = '';
    }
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

export interface SendToReceiverEvents {
  onReceiverConnected: (receiverName: string) => void;
  onWaitingReceiverAccept: (receiverName: string) => void;
  onProgress: (pct: number, label: string, stats: string) => void;
  onCompleted: (fileNames: string[], totalBytes: number, firstSha: string) => void;
  onError: (msg: string) => void;
}

/**
 * Used on the Send screen when transferring files from a Website Sender to a Website Receiver
 * paired via Receive QR (dlr1:...) or 6-digit Receive Code (Signaling / BroadcastChannel).
 */
export class WebRtcSendToReceiverPeer {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private fileShaCache = new Map<string, string>();
  private wsSignalingClient: WebSocketSignalingClient | null = null;
  private wsCleanups: Array<() => void> = [];
  private peerToken = '';
  private cancelled = false;
  private paused = false;
  private streamingStarted = false;
  private transferCompleted = false;
  public sessionId = '';
  public receiverName = 'Browser Receiver';
  public answerToken = '';
  public answerQrDataUrl = '';

  constructor(
    private readonly files: QueuedFileItem<File>[],
    private readonly events: SendToReceiverEvents
  ) {}

  async connect(opts: {
    sixDigitCode: string;
    senderName: string;
    receiveTokenInput?: string;
    signalingClient?: HttpSignalingClient | null;
    wsSignalingClient?: WebSocketSignalingClient | null;
    broadcastSignaling?: BroadcastChannelSignaling | null;
    peerFactory?: () => RTCPeerConnection;
    rtcConfig?: RTCConfiguration;
  }): Promise<{ via: 'websocket' | 'http' | 'broadcast' | 'manual-reply'; answerToken?: string; answerQrDataUrl?: string }> {
    const cleanCode = opts.sixDigitCode.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      throw new Error('Enter the 6-digit Receive Code shown on the receiver.');
    }

    let targetSid = '';
    let targetExp = Date.now() + SESSION_EXPIRY_MS;
    let targetSdp = '';
    let targetCandidates: string[] = [];
    let joinedVia: 'websocket' | 'http' | 'broadcast' | 'manual-reply' = 'manual-reply';
    let peerId = '';
    let peerToken = '';

    const rawTok = opts.receiveTokenInput?.trim() ?? '';
    const extracted = rawTok ? extractTokenFromInput(rawTok, RECEIVE_TOKEN_PREFIX, 'r') ?? rawTok : '';

    if (extracted.startsWith(RECEIVE_TOKEN_PREFIX)) {
      const offer = await decodeCompactToken<CompactReceiveOfferPayload>(extracted, RECEIVE_TOKEN_PREFIX);
      if (!offer || offer.t !== 'r') {
        throw new Error('Invalid DropLink Receiver QR token.');
      }
      if (Date.now() > offer.exp) {
        throw new Error('This Receiver session expired after 10 minutes.');
      }
      targetSid = offer.sid;
      targetExp = offer.exp;
      targetSdp = offer.sdp;
      this.receiverName = sanitizeFileName(offer.receiverName || 'Browser Receiver');
    }

    let activeWs = opts.wsSignalingClient ?? null;
    let ownsWs = false;
    if (!activeWs && opts.signalingClient) {
      activeWs = opts.signalingClient.createWebSocketClient();
      ownsWs = Boolean(activeWs);
    }

    if (activeWs) {
      try {
        await activeWs.connect(2200);
        const joined = await activeWs.joinSession({
          code: cleanCode,
          sessionId: targetSid || undefined,
          peerName: opts.senderName,
          peerPlatform: detectBrowserPlatform()
        });
        if (joined.role !== 'receive') {
          if (ownsWs) activeWs.close();
          throw new Error('That 6-digit code belongs to a Send session, not Receive mode.');
        }
        targetSid = joined.sessionId;
        targetExp = joined.expiresAtMs;
        targetSdp = joined.hostSdp || targetSdp;
        targetCandidates = joined.hostCandidates;
        this.receiverName = sanitizeFileName(joined.hostName || this.receiverName);
        peerId = joined.peerId;
        peerToken = joined.peerToken;
        joinedVia = 'websocket';
      } catch (err) {
        if (ownsWs) activeWs.close();
        activeWs = null;
        if (!opts.signalingClient && !opts.broadcastSignaling?.isAvailable() && !targetSdp) {
          throw err;
        }
      }
    }

    // Fallback to HTTP Signaling or BroadcastChannel when WebSocket unavailable
    if (joinedVia === 'manual-reply' && opts.signalingClient) {
      const joined = await opts.signalingClient.joinSession({
        code: cleanCode,
        sessionId: targetSid || undefined,
        peerName: opts.senderName,
        peerPlatform: detectBrowserPlatform()
      });
      if (joined.role !== 'receive') {
        throw new Error('That 6-digit code belongs to a Send session, not Receive mode.');
      }
      targetSid = joined.sessionId;
      targetExp = joined.expiresAtMs;
      targetSdp = joined.hostSdp || targetSdp;
      targetCandidates = joined.hostCandidates;
      this.receiverName = sanitizeFileName(joined.hostName || this.receiverName);
      peerId = joined.peerId;
      peerToken = joined.peerToken;
      joinedVia = 'http';
    } else if (joinedVia === 'manual-reply' && opts.broadcastSignaling?.isAvailable()) {
      try {
        const joined = await opts.broadcastSignaling.joinByCode({
          code: cleanCode,
          sessionId: targetSid || undefined,
          peerName: opts.senderName,
          peerPlatform: detectBrowserPlatform()
        });
        targetSid = joined.sessionId;
        targetExp = joined.expiresAtMs;
        targetSdp = joined.hostSdp || targetSdp;
        this.receiverName = sanitizeFileName(joined.hostName || this.receiverName);
        peerId = joined.peerId;
        joinedVia = 'broadcast';
      } catch (err) {
        if (!targetSdp) throw err;
      }
    } else if (joinedVia === 'manual-reply' && !targetSdp) {
      throw new Error(
        'No active signaling server configured for code-only lookup. Scan the Receiver QR or configure a signaling server in Settings.'
      );
    }

    if (!opts.peerFactory && typeof RTCPeerConnection === 'undefined') {
      throw new Error('Direct WebRTC pairing requires a modern browser.');
    }

    this.sessionId = targetSid;
    this.peerToken = peerToken;
    this.wsSignalingClient = activeWs;
    const pc = opts.peerFactory ? opts.peerFactory() : new RTCPeerConnection(opts.rtcConfig ?? getRtcConfiguration());
    this.pc = pc;
    pc.ondatachannel = (evt) => {
      this.dc = evt.channel;
      this.dc.binaryType = 'arraybuffer';
      this.wireChannel(cleanCode, opts.senderName);
    };

    const collectedCandidates: string[] = [];
    const sentCandidates = new Set<string>();

    await pc.setRemoteDescription({ type: 'offer', sdp: targetSdp });
    if (targetCandidates.length > 0 && typeof (pc as unknown as { addIceCandidate?: unknown }).addIceCandidate === 'function') {
      for (const cand of targetCandidates) {
        try {
          await pc.addIceCandidate({ candidate: cand, sdpMid: '0', sdpMLineIndex: 0 });
        } catch {
          // Ignore incompatible candidate
        }
      }
    }

    if (activeWs) {
      this.wsCleanups.push(
        activeWs.onIceCandidate((ev) => {
          if (ev.sessionId === targetSid && ev.from === 'host' && typeof (pc as unknown as { addIceCandidate?: unknown }).addIceCandidate === 'function') {
            for (const cand of ev.candidates) {
              void pc.addIceCandidate({ candidate: cand, sdpMid: '0', sdpMLineIndex: 0 }).catch(() => undefined);
            }
          }
        }),
        activeWs.onPeerDisconnected((ev) => {
          if (ev.sessionId === targetSid && (!this.dc || this.dc.readyState !== 'open')) {
            this.events.onError(ev.reason || 'Receiver disconnected.');
          }
        }),
        activeWs.onSessionExpired((ev) => {
          if (ev.sessionId === targetSid) {
            this.events.onError(ev.error || 'Receive session expired after 10 minutes.');
            this.close();
          }
        })
      );
    }

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = setTimeout(finish, 900);
      pc.onicecandidate = (ev) => {
        if (ev.candidate?.candidate) {
          const line = ev.candidate.candidate.trim();
          if (line && !collectedCandidates.includes(line)) {
            collectedCandidates.push(line);
          }
          if (done && activeWs?.isConnected() && !sentCandidates.has(line)) {
            sentCandidates.add(line);
            void activeWs.sendIceCandidates(targetSid, peerToken, [line]);
          }
        }
        if (ev.candidate === null) {
          clearTimeout(timer);
          finish();
        }
      };
    });

    const answerSdp = compactSdpForDataChannel(pc.localDescription?.sdp ?? answer.sdp ?? '');

    if (joinedVia === 'websocket' && activeWs) {
      for (const c of collectedCandidates) sentCandidates.add(c);
      try {
        await activeWs.sendPeerAnswer(targetSid, peerToken, {
          sdp: answerSdp,
          candidates: collectedCandidates
        });
      } catch (err) {
        if (!this.transferCompleted) throw err;
      }
      return { via: 'websocket' };
    }
    if (joinedVia === 'http' && opts.signalingClient) {
      await opts.signalingClient.submitCandidates(targetSid, peerToken, {
        sdp: answerSdp,
        candidates: collectedCandidates
      });
      return { via: 'http' };
    }
    if (joinedVia === 'broadcast' && opts.broadcastSignaling) {
      opts.broadcastSignaling.submitPeerSdp(targetSid, answerSdp, peerId);
      return { via: 'broadcast' };
    }

    const answerPayload: CompactAnswerPayload = {
      v: 1,
      t: 'a',
      sid: targetSid,
      exp: targetExp,
      codeProof: computeCodeProof(targetSid, cleanCode),
      peerName: opts.senderName,
      peerPlatform: detectBrowserPlatform(),
      sdp: answerSdp
    };
    this.answerToken = await encodeCompactToken(ANSWER_TOKEN_PREFIX, answerPayload);
    this.answerQrDataUrl = await generateQrDataUrl(this.answerToken);
    return {
      via: 'manual-reply',
      answerToken: this.answerToken,
      answerQrDataUrl: this.answerQrDataUrl
    };
  }

  private wireChannel(code: string, senderName: string): void {
    if (!this.dc) return;
    this.dc.onopen = () => {
      this.dc?.send(
        JSON.stringify({
          type: 'auth',
          codeProof: computeCodeProof(this.sessionId, code),
          peerName: senderName,
          peerPlatform: detectBrowserPlatform()
        })
      );
    };
    this.dc.onmessage = async (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data) as { type?: string; error?: string };
        if (msg.type === 'auth-error') {
          this.events.onError(msg.error ?? 'Invalid 6-digit Receive Code.');
          this.close();
        } else if (msg.type === 'auth-ok') {
          this.events.onReceiverConnected(this.receiverName);
          const manifest = await buildQueuedFileManifest(this.files, this.fileShaCache);
          this.dc?.send(JSON.stringify({ type: 'manifest', protocolVersion: PROTOCOL_VERSION, files: manifest }));
          this.events.onWaitingReceiverAccept(this.receiverName);
        } else if (msg.type === 'accept') {
          await this.streamAll();
        } else if (msg.type === 'reject') {
          this.events.onError(`${this.receiverName} declined the incoming files.`);
          this.close();
        } else if (msg.type === 'pause') {
          this.paused = true;
        } else if (msg.type === 'resume') {
          this.paused = false;
        } else if (msg.type === 'cancel') {
          this.cancelled = true;
          this.events.onError('Transfer cancelled by receiver.');
          this.close();
        }
      } catch {
        // Ignore malformed control payload
      }
    };
  }

  private async streamAll(): Promise<void> {
    if (this.streamingStarted || !this.dc || this.dc.readyState !== 'open') return;
    this.streamingStarted = true;
    await streamQueuedFilesOverDataChannel({
      dc: this.dc,
      files: this.files,
      fileShaCache: this.fileShaCache,
      isCancelled: () => this.cancelled,
      isPaused: () => this.paused,
      onProgress: this.events.onProgress,
      onCompleted: (fileNames, totalBytes, firstSha) => {
        this.transferCompleted = true;
        this.events.onCompleted(fileNames, totalBytes, firstSha);
      },
      onError: this.events.onError
    });
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  cancel(): void {
    this.cancelled = true;
    try {
      this.dc?.send(JSON.stringify({ type: 'cancel' }));
    } catch {
      // Ignore
    }
    this.close();
  }

  close(): void {
    this.cancelled = true;
    for (const unsub of this.wsCleanups) unsub();
    this.wsCleanups = [];
    if (this.wsSignalingClient) {
      if (this.sessionId && this.peerToken) {
        void this.wsSignalingClient.leaveSession(this.sessionId, this.peerToken);
      }
      this.wsSignalingClient.close();
      this.wsSignalingClient = null;
    }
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
