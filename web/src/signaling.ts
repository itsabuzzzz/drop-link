import { isPrivateLanIpv4 } from './protocol';

export const SIGNALING_URL_STORAGE_KEY = 'droplink_signaling_url';
export const DEFAULT_BROADCAST_CHANNEL = 'droplink-signaling-v1';

export type SignalingRole = 'send' | 'receive';

export interface SignalingPeerJoin {
  peerId: string;
  peerName: string;
  peerPlatform: string;
  sdp?: string;
  candidates?: string[];
}

export interface SignalingRegistration {
  sessionId: string;
  code: string;
  role: SignalingRole;
  hostToken: string;
  expiresAtMs: number;
  source: 'websocket' | 'http' | 'broadcast';
}

export interface SignalingJoinedSession {
  sessionId: string;
  code: string;
  role: SignalingRole;
  hostName: string;
  peerId: string;
  peerToken: string;
  hostSdp: string;
  hostCandidates: string[];
  expiresAtMs: number;
  remainingSec: number;
  source: 'websocket' | 'http' | 'broadcast';
}

export interface SignalingPeerPoll {
  status: 'waiting' | 'paired' | 'approved' | 'rejected' | 'cancelled';
  hostName: string;
  hostSdp: string;
  hostReplySdp: string;
  hostCandidates: string[];
  remainingSec: number;
}

export function validateSignalingBaseUrl(rawUrl: string): { ok: true; baseUrl: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'Empty signaling URL.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid signaling server URL.' };
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'https:' && proto !== 'http:' && proto !== 'wss:' && proto !== 'ws:') {
    return { ok: false, error: 'Signaling server must use https://, wss://, or local http:// / ws://.' };
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || isPrivateLanIpv4(host);
  if ((proto === 'http:' || proto === 'ws:') && !isLocal) {
    return {
      ok: false,
      error: 'Remote signaling servers must use HTTPS / WSS. Plain HTTP/WS is allowed only on localhost or local Wi-Fi IPs.'
    };
  }
  const httpProto = proto === 'wss:' ? 'https:' : proto === 'ws:' ? 'http:' : proto;
  let cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/api/signal/ws')) {
    cleanPath = cleanPath.slice(0, -'/api/signal/ws'.length);
  }
  return { ok: true, baseUrl: `${httpProto}//${parsed.host}${cleanPath}` };
}

export function deriveWebSocketSignalingUrl(rawBaseUrl: string): string {
  const check = validateSignalingBaseUrl(rawBaseUrl);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const parsed = new URL(check.baseUrl);
  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${wsProto}//${parsed.host}${cleanPath}/api/signal/ws`;
}

export function readConfiguredSignalingUrl(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(SIGNALING_URL_STORAGE_KEY)?.trim() ?? '';
      if (saved) {
        const check = validateSignalingBaseUrl(saved);
        if (check.ok) return check.baseUrl;
      }
    }
  } catch {
    // Ignore storage access failures
  }
  const envUrl =
    typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_SIGNALING_URL
      ? String((import.meta as unknown as { env: Record<string, string | undefined> }).env.VITE_SIGNALING_URL).trim()
      : '';
  if (envUrl) {
    const check = validateSignalingBaseUrl(envUrl);
    if (check.ok) return check.baseUrl;
  }
  return '';
}

export class WebSocketSignalingClient {
  public readonly baseUrl: string;
  public readonly wsUrl: string;
  private ws: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private closedByCaller = false;
  private reqSeq = 0;
  private pending = new Map<
    string,
    {
      resolve: (payload: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private peerJoinedListeners = new Set<(peer: SignalingPeerJoin) => void>();
  private peerSignalListeners = new Set<(peer: SignalingPeerJoin) => void>();
  private hostReplyListeners = new Set<(reply: { sessionId: string; sdp?: string; status?: string; candidates?: string[] }) => void>();
  private iceCandidateListeners = new Set<(ev: { sessionId: string; from: 'host' | 'peer'; candidates: string[] }) => void>();
  private disconnectListeners = new Set<(ev: { sessionId: string; role: string; reason: string }) => void>();
  private expiredListeners = new Set<(ev: { sessionId: string; error: string }) => void>();

  constructor(rawBaseUrl: string) {
    const valid = validateSignalingBaseUrl(rawBaseUrl);
    if (!valid.ok) {
      throw new Error(valid.error);
    }
    this.baseUrl = valid.baseUrl;
    this.wsUrl = deriveWebSocketSignalingUrl(valid.baseUrl);
  }

  static isSupported(): boolean {
    return typeof WebSocket !== 'undefined';
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  async connect(timeoutMs = 3500): Promise<void> {
    if (this.isConnected()) return;
    if (this.connectPromise) return this.connectPromise;
    if (!WebSocketSignalingClient.isSupported()) {
      throw new Error('WebSocket is unavailable in this runtime.');
    }

    this.closedByCaller = false;
    this.connectPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.connectPromise = null;
        try {
          ws.close();
        } catch {
          // Ignore
        }
        reject(new Error('WebSocket signaling connection timed out.'));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.ws = ws;
        this.connectPromise = null;
        resolve();
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.connectPromise = null;
          reject(new Error('WebSocket signaling handshake failed.'));
        }
      });

      ws.addEventListener('close', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.connectPromise = null;
          reject(new Error('WebSocket signaling closed before opening.'));
          return;
        }
        if (this.ws === ws) {
          this.ws = null;
        }
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('WebSocket signaling connection closed.'));
          this.pending.delete(id);
        }
      });

      ws.addEventListener('message', (ev) => {
        const raw = typeof ev.data === 'string' ? ev.data : '';
        if (!raw) return;
        try {
          const msg = JSON.parse(raw) as Record<string, unknown>;
          this.dispatchIncoming(msg);
        } catch {
          // Ignore malformed frame
        }
      });
    });

    return this.connectPromise;
  }

  private dispatchIncoming(msg: Record<string, unknown>): void {
    const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
    if (reqId && this.pending.has(reqId)) {
      const entry = this.pending.get(reqId)!;
      clearTimeout(entry.timer);
      this.pending.delete(reqId);
      if (msg.type === 'error') {
        entry.reject(new Error(String(msg.error ?? 'Signaling error.')));
      } else {
        entry.resolve(msg);
      }
      return;
    }

    const type = String(msg.type ?? '');
    if (type === 'peer-joined' && msg.peer && typeof msg.peer === 'object') {
      const peer = msg.peer as SignalingPeerJoin;
      for (const cb of this.peerJoinedListeners) cb(peer);
    } else if (type === 'peer-signal' && msg.peer && typeof msg.peer === 'object') {
      const peer = msg.peer as SignalingPeerJoin;
      for (const cb of this.peerSignalListeners) cb(peer);
    } else if (type === 'host-reply') {
      const payload = {
        sessionId: String(msg.sessionId ?? ''),
        sdp: typeof msg.sdp === 'string' ? msg.sdp : undefined,
        status: typeof msg.status === 'string' ? msg.status : undefined,
        candidates: Array.isArray(msg.candidates) ? (msg.candidates as string[]) : undefined
      };
      for (const cb of this.hostReplyListeners) cb(payload);
    } else if (type === 'ice-candidate') {
      const payload = {
        sessionId: String(msg.sessionId ?? ''),
        from: (msg.from === 'host' ? 'host' : 'peer') as 'host' | 'peer',
        candidates: Array.isArray(msg.candidates) ? (msg.candidates as string[]) : []
      };
      for (const cb of this.iceCandidateListeners) cb(payload);
    } else if (type === 'peer-disconnected') {
      const payload = {
        sessionId: String(msg.sessionId ?? ''),
        role: String(msg.role ?? ''),
        reason: String(msg.reason ?? 'Peer disconnected.')
      };
      for (const cb of this.disconnectListeners) cb(payload);
    } else if (type === 'session-expired') {
      const payload = {
        sessionId: String(msg.sessionId ?? ''),
        error: String(msg.error ?? 'Transfer session expired after 10 minutes.')
      };
      for (const cb of this.expiredListeners) cb(payload);
    }
  }

  private async request(payload: Record<string, unknown>, timeoutMs = 4500): Promise<Record<string, unknown>> {
    await this.connect();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket signaling is not connected.');
    }
    this.reqSeq += 1;
    const reqId = `ws-${Date.now()}-${this.reqSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('Signaling request timed out.'));
      }, timeoutMs);
      this.pending.set(reqId, { resolve, reject, timer });
      try {
        this.ws!.send(JSON.stringify({ ...payload, reqId }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err instanceof Error ? err : new Error('Failed to send WebSocket signaling payload.'));
      }
    });
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.request({ type: 'ping' }, 2500);
      return res.type === 'pong';
    } catch {
      return false;
    }
  }

  async createSession(opts: {
    sessionId: string;
    code: string;
    role: SignalingRole;
    hostName: string;
    sdp?: string;
    candidates?: string[];
    ttlMs?: number;
  }): Promise<SignalingRegistration> {
    const res = await this.request({
      type: 'create-session',
      ...opts
    });
    if (!res.sessionId || !res.hostToken || !res.code) {
      throw new Error('Invalid WebSocket session registration response.');
    }
    return {
      sessionId: String(res.sessionId),
      code: String(res.code),
      role: res.role === 'receive' ? 'receive' : 'send',
      hostToken: String(res.hostToken),
      expiresAtMs: Number(res.expiresAtMs ?? Date.now() + 600_000),
      source: 'websocket'
    };
  }

  async joinSession(opts: {
    code: string;
    sessionId?: string;
    peerName: string;
    peerPlatform: string;
    sdp?: string;
    candidates?: string[];
  }): Promise<SignalingJoinedSession> {
    const res = await this.request({
      type: 'join-session',
      code: opts.code.trim(),
      ...(opts.sessionId ? { sessionId: opts.sessionId.trim() } : {}),
      peerName: opts.peerName,
      peerPlatform: opts.peerPlatform,
      ...(opts.sdp ? { sdp: opts.sdp } : {}),
      ...(opts.candidates ? { candidates: opts.candidates } : {})
    });
    if (!res.sessionId || !res.peerToken || !res.peerId) {
      throw new Error('Could not join transfer session over WebSocket.');
    }
    return {
      sessionId: String(res.sessionId),
      code: opts.code.trim(),
      role: res.role === 'receive' ? 'receive' : 'send',
      hostName: String(res.hostName ?? 'DropLink Peer'),
      peerId: String(res.peerId),
      peerToken: String(res.peerToken),
      hostSdp: String(res.hostSdp ?? ''),
      hostCandidates: Array.isArray(res.hostCandidates) ? (res.hostCandidates as string[]) : [],
      expiresAtMs: Number(res.expiresAtMs ?? Date.now() + 600_000),
      remainingSec: Number(res.remainingSec ?? 0),
      source: 'websocket'
    };
  }

  async sendHostReply(
    sessionId: string,
    token: string,
    payload: { sdp?: string; status?: string; candidates?: string[] }
  ): Promise<void> {
    await this.request({
      type: 'host-reply',
      sessionId,
      token,
      ...payload
    });
  }

  async sendPeerAnswer(
    sessionId: string,
    token: string,
    payload: { sdp?: string; candidates?: string[] }
  ): Promise<void> {
    await this.request({
      type: 'answer',
      sessionId,
      token,
      ...payload
    });
  }

  async sendIceCandidates(sessionId: string, token: string, candidates: string[]): Promise<void> {
    if (candidates.length === 0 || !this.isConnected()) return;
    await this.request({
      type: 'ice-candidate',
      sessionId,
      token,
      candidates
    }).catch(() => undefined);
  }

  async leaveSession(sessionId: string, token?: string): Promise<void> {
    if (!this.isConnected() || this.closedByCaller) return;
    await this.request({
      type: 'leave',
      sessionId,
      ...(token ? { token } : {})
    }).catch(() => undefined);
  }

  onPeerJoined(cb: (peer: SignalingPeerJoin) => void): () => void {
    this.peerJoinedListeners.add(cb);
    return () => this.peerJoinedListeners.delete(cb);
  }

  onPeerSignal(cb: (peer: SignalingPeerJoin) => void): () => void {
    this.peerSignalListeners.add(cb);
    return () => this.peerSignalListeners.delete(cb);
  }

  onHostReply(cb: (reply: { sessionId: string; sdp?: string; status?: string; candidates?: string[] }) => void): () => void {
    this.hostReplyListeners.add(cb);
    return () => this.hostReplyListeners.delete(cb);
  }

  onIceCandidate(cb: (ev: { sessionId: string; from: 'host' | 'peer'; candidates: string[] }) => void): () => void {
    this.iceCandidateListeners.add(cb);
    return () => this.iceCandidateListeners.delete(cb);
  }

  onPeerDisconnected(cb: (ev: { sessionId: string; role: string; reason: string }) => void): () => void {
    this.disconnectListeners.add(cb);
    return () => this.disconnectListeners.delete(cb);
  }

  onSessionExpired(cb: (ev: { sessionId: string; error: string }) => void): () => void {
    this.expiredListeners.add(cb);
    return () => this.expiredListeners.delete(cb);
  }

  close(): void {
    this.closedByCaller = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('WebSocket signaling closed.'));
      this.pending.delete(id);
    }
    this.peerJoinedListeners.clear();
    this.peerSignalListeners.clear();
    this.hostReplyListeners.clear();
    this.iceCandidateListeners.clear();
    this.disconnectListeners.clear();
    this.expiredListeners.clear();
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client closed');
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.connectPromise = null;
  }
}

export class HttpSignalingClient {
  public readonly baseUrl: string;

  constructor(
    rawBaseUrl: string,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)
  ) {
    const valid = validateSignalingBaseUrl(rawBaseUrl);
    if (!valid.ok) {
      throw new Error(valid.error);
    }
    this.baseUrl = valid.baseUrl;
  }

  createWebSocketClient(): WebSocketSignalingClient | null {
    if (!WebSocketSignalingClient.isSupported()) return null;
    try {
      return new WebSocketSignalingClient(this.baseUrl);
    } catch {
      return null;
    }
  }

  async checkHealth(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/signal/health`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (!res.ok) return false;
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean };
      return Boolean(body.ok);
    } catch {
      return false;
    }
  }

  async checkWebSocketHealth(): Promise<boolean> {
    const wsClient = this.createWebSocketClient();
    if (!wsClient) return false;
    try {
      await wsClient.connect(2500);
      return await wsClient.ping();
    } catch {
      return false;
    } finally {
      wsClient.close();
    }
  }

  async createSession(opts: {
    sessionId: string;
    code: string;
    role: SignalingRole;
    hostName: string;
    sdp?: string;
    candidates?: string[];
    ttlMs?: number;
  }): Promise<SignalingRegistration> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/signal/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts)
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      sessionId?: string;
      code?: string;
      role?: SignalingRole;
      hostToken?: string;
      expiresAtMs?: number;
    };
    if (!res.ok || !body.sessionId || !body.hostToken || !body.code) {
      throw new Error(body.error ?? `Signaling registration failed (HTTP ${res.status})`);
    }
    return {
      sessionId: body.sessionId,
      code: body.code,
      role: body.role ?? opts.role,
      hostToken: body.hostToken,
      expiresAtMs: Number(body.expiresAtMs ?? Date.now() + 600_000),
      source: 'http'
    };
  }

  async joinSession(opts: {
    code: string;
    sessionId?: string;
    peerName: string;
    peerPlatform: string;
    sdp?: string;
    candidates?: string[];
  }): Promise<SignalingJoinedSession> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/signal/sessions/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: opts.code.trim(),
        ...(opts.sessionId ? { sessionId: opts.sessionId.trim() } : {}),
        peerName: opts.peerName,
        peerPlatform: opts.peerPlatform,
        ...(opts.sdp ? { sdp: opts.sdp } : {}),
        ...(opts.candidates ? { candidates: opts.candidates } : {})
      })
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      sessionId?: string;
      role?: SignalingRole;
      hostName?: string;
      peerId?: string;
      peerToken?: string;
      hostSdp?: string;
      hostCandidates?: string[];
      expiresAtMs?: number;
      remainingSec?: number;
    };
    if (!res.ok || !body.sessionId || !body.peerToken || !body.peerId) {
      throw new Error(body.error ?? `Could not join transfer session (HTTP ${res.status})`);
    }
    return {
      sessionId: body.sessionId,
      code: opts.code.trim(),
      role: body.role ?? 'send',
      hostName: body.hostName ?? 'DropLink Peer',
      peerId: body.peerId,
      peerToken: body.peerToken,
      hostSdp: body.hostSdp ?? '',
      hostCandidates: Array.isArray(body.hostCandidates) ? body.hostCandidates : [],
      expiresAtMs: Number(body.expiresAtMs ?? Date.now() + 600_000),
      remainingSec: Number(body.remainingSec ?? 0),
      source: 'http'
    };
  }

  async pollHostState(
    sessionId: string,
    hostToken: string
  ): Promise<{
    status: string;
    remainingSec: number;
    peer: SignalingPeerJoin | null;
  }> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/signal/sessions/${encodeURIComponent(sessionId)}/host`, {
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${hostToken}` }
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      status?: string;
      remainingSec?: number;
      peer?: SignalingPeerJoin | null;
    };
    if (!res.ok) {
      throw new Error(body.error ?? `Signaling host poll failed (HTTP ${res.status})`);
    }
    return {
      status: body.status ?? 'waiting',
      remainingSec: Number(body.remainingSec ?? 0),
      peer: body.peer ?? null
    };
  }

  async sendHostReply(
    sessionId: string,
    hostToken: string,
    payload: { sdp?: string; status?: string; candidates?: string[] }
  ): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/signal/sessions/${encodeURIComponent(sessionId)}/reply`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hostToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Signaling reply failed (HTTP ${res.status})`);
    }
  }

  async pollPeerState(sessionId: string, peerToken: string): Promise<SignalingPeerPoll> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/signal/sessions/${encodeURIComponent(sessionId)}/peer`, {
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${peerToken}` }
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string } & Partial<SignalingPeerPoll>;
    if (!res.ok) {
      throw new Error(body.error ?? `Signaling peer poll failed (HTTP ${res.status})`);
    }
    return {
      status: body.status ?? 'waiting',
      hostName: body.hostName ?? 'DropLink Peer',
      hostSdp: body.hostSdp ?? '',
      hostReplySdp: body.hostReplySdp ?? '',
      hostCandidates: Array.isArray(body.hostCandidates) ? body.hostCandidates : [],
      remainingSec: Number(body.remainingSec ?? 0)
    };
  }

  async submitCandidates(
    sessionId: string,
    bearerToken: string,
    payload: { sdp?: string; candidates?: string[] }
  ): Promise<void> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/signal/sessions/${encodeURIComponent(sessionId)}/candidates`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      }
    );
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Failed to update signaling candidates (HTTP ${res.status})`);
    }
  }

  async deleteSession(sessionId: string, hostToken: string): Promise<void> {
    await this.fetchImpl(`${this.baseUrl}/api/signal/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${hostToken}` }
    }).catch(() => undefined);
  }
}

export interface BroadcastHostedSession {
  sessionId: string;
  code: string;
  role: SignalingRole;
  hostName: string;
  hostSdp: string;
  hostCandidates: string[];
  expiresAtMs: number;
  onPeerJoin: (peer: SignalingPeerJoin) => Promise<{ sdp?: string; status?: string }> | { sdp?: string; status?: string } | void;
}

export class BroadcastChannelSignaling {
  private channel: BroadcastChannel | null = null;
  private hosted = new Map<string, BroadcastHostedSession>();
  private pendingJoins = new Map<
    string,
    {
      resolve: (joined: SignalingJoinedSession) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      code: string;
    }
  >();
  private replyListeners = new Map<string, (reply: { sdp?: string; status?: string; hostName?: string }) => void>();

  constructor(private readonly channelName = DEFAULT_BROADCAST_CHANNEL) {
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.channel = new BroadcastChannel(channelName);
        this.channel.onmessage = (ev) => {
          void this.handleMessage(ev.data);
        };
      } catch {
        this.channel = null;
      }
    }
  }

  isAvailable(): boolean {
    return this.channel !== null;
  }

  registerHost(session: BroadcastHostedSession): () => void {
    this.hosted.set(session.sessionId, session);
    return () => {
      this.hosted.delete(session.sessionId);
    };
  }

  onHostReply(
    sessionId: string,
    listener: (reply: { sdp?: string; status?: string; hostName?: string }) => void
  ): () => void {
    this.replyListeners.set(sessionId, listener);
    return () => {
      this.replyListeners.delete(sessionId);
    };
  }

  notifyHostReply(sessionId: string, payload: { sdp?: string; status?: string; hostName?: string }): void {
    this.channel?.postMessage({
      kind: 'host-reply',
      sessionId,
      ...payload
    });
  }

  submitPeerSdp(sessionId: string, sdp: string, peerId: string): void {
    this.channel?.postMessage({
      kind: 'peer-sdp',
      sessionId,
      peerId,
      sdp
    });
  }

  async joinByCode(opts: {
    code: string;
    sessionId?: string;
    peerName: string;
    peerPlatform: string;
    sdp?: string;
    timeoutMs?: number;
  }): Promise<SignalingJoinedSession> {
    if (!this.channel) {
      throw new Error('BroadcastChannel unavailable in this environment.');
    }
    const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const code = opts.code.trim();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingJoins.delete(reqId);
        reject(new Error('No same-browser DropLink tab matched that 6-digit code.'));
      }, opts.timeoutMs ?? 900);

      this.pendingJoins.set(reqId, { resolve, reject, timer, code });
      this.channel!.postMessage({
        kind: 'join-request',
        reqId,
        code,
        sessionId: opts.sessionId,
        peerName: opts.peerName,
        peerPlatform: opts.peerPlatform,
        sdp: opts.sdp ?? ''
      });
    });
  }

  private async handleMessage(data: unknown): Promise<void> {
    if (!data || typeof data !== 'object') return;
    const msg = data as Record<string, unknown>;

    if (msg.kind === 'join-request') {
      const code = String(msg.code ?? '').trim();
      const targetSid = typeof msg.sessionId === 'string' ? msg.sessionId.trim() : '';
      for (const session of this.hosted.values()) {
        if (session.expiresAtMs <= Date.now()) continue;
        if (targetSid && session.sessionId !== targetSid) continue;
        if (session.code !== code) continue;

        const peerId = `bc-${Math.random().toString(36).slice(2, 10)}`;
        const peerJoin: SignalingPeerJoin = {
          peerId,
          peerName: String(msg.peerName ?? 'Browser Tab'),
          peerPlatform: String(msg.peerPlatform ?? 'Web Browser'),
          sdp: typeof msg.sdp === 'string' ? msg.sdp : ''
        };
        const reply = (await session.onPeerJoin(peerJoin)) ?? undefined;
        this.channel?.postMessage({
          kind: 'join-response',
          reqId: msg.reqId,
          sessionId: session.sessionId,
          code: session.code,
          role: session.role,
          hostName: session.hostName,
          peerId,
          hostSdp: session.hostSdp,
          hostCandidates: session.hostCandidates,
          replySdp: reply?.sdp ?? '',
          expiresAtMs: session.expiresAtMs
        });
        break;
      }
      return;
    }

    if (msg.kind === 'join-response') {
      const reqId = String(msg.reqId ?? '');
      const pending = this.pendingJoins.get(reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingJoins.delete(reqId);
      const exp = Number(msg.expiresAtMs ?? Date.now() + 600_000);
      pending.resolve({
        sessionId: String(msg.sessionId ?? ''),
        code: pending.code,
        role: msg.role === 'receive' ? 'receive' : 'send',
        hostName: String(msg.hostName ?? 'DropLink Peer'),
        peerId: String(msg.peerId ?? ''),
        peerToken: 'broadcast',
        hostSdp: String(msg.hostSdp ?? ''),
        hostCandidates: Array.isArray(msg.hostCandidates) ? (msg.hostCandidates as string[]) : [],
        expiresAtMs: exp,
        remainingSec: Math.max(0, Math.ceil((exp - Date.now()) / 1000)),
        source: 'broadcast'
      });
      return;
    }

    if (msg.kind === 'peer-sdp') {
      const sid = String(msg.sessionId ?? '');
      const session = this.hosted.get(sid);
      if (session && typeof msg.sdp === 'string') {
        await session.onPeerJoin({
          peerId: String(msg.peerId ?? 'bc-peer'),
          peerName: 'Browser Peer',
          peerPlatform: 'Web Browser',
          sdp: msg.sdp
        });
      }
      return;
    }

    if (msg.kind === 'host-reply') {
      const sid = String(msg.sessionId ?? '');
      const listener = this.replyListeners.get(sid);
      if (listener) {
        listener({
          sdp: typeof msg.sdp === 'string' ? msg.sdp : undefined,
          status: typeof msg.status === 'string' ? msg.status : undefined,
          hostName: typeof msg.hostName === 'string' ? msg.hostName : undefined
        });
      }
    }
  }

  close(): void {
    for (const pending of this.pendingJoins.values()) {
      clearTimeout(pending.timer);
    }
    this.pendingJoins.clear();
    this.hosted.clear();
    this.replyListeners.clear();
    this.channel?.close();
    this.channel = null;
  }
}

export function createOptionalHttpSignalingClient(customUrl?: string): HttpSignalingClient | null {
  const candidate = (customUrl ?? readConfiguredSignalingUrl()).trim();
  if (!candidate) return null;
  try {
    return new HttpSignalingClient(candidate);
  } catch {
    return null;
  }
}
