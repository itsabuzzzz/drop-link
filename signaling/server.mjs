import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const PROTOCOL_VERSION = '1.0';
export const DEFAULT_SESSION_TTL_MS = 10 * 60 * 1000;
export const MAX_JSON_BODY_BYTES = 32 * 1024;
export const MAX_PEERS_PER_SESSION = 8;
export const MAX_CANDIDATES_PER_SIDE = 64;
export const MAX_FAILED_ATTEMPTS = 5;
export const RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const RATE_LIMIT_LOCKOUT_MS = 60 * 1000;

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function isAllowedOrigin(originHeader, extraAllowedOrigins) {
  if (!originHeader) return true; // Non-browser clients / same-origin curl / tests
  let parsed;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const origin = `${parsed.protocol}//${parsed.host}`;
  if (extraAllowedOrigins.has(origin)) return true;

  if (parsed.hostname === 'itsabuzzzz.github.io' && parsed.protocol === 'https:') {
    return true;
  }
  if (
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]'
  ) {
    return true;
  }
  // Private RFC 1918 LAN origins for self-hosted Wi-Fi deployments
  if (
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(parsed.hostname) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(parsed.hostname) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(parsed.hostname)
  ) {
    return true;
  }
  return false;
}

function generateCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function generateToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function safeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sanitizeShortText(value, maxLen, fallback) {
  const clean = String(value ?? '')
    .replace(/[\r\n\t\0]/g, ' ')
    .trim()
    .slice(0, maxLen);
  return clean || fallback;
}

function hasForbiddenFileFields(parsed) {
  return (
    'fileData' in parsed ||
    'blob' in parsed ||
    'chunk' in parsed ||
    'chunks' in parsed
  );
}

function sanitizeCandidates(input) {
  const arr = Array.isArray(input) ? input : input ? [input] : [];
  const out = [];
  for (const item of arr) {
    if (typeof item === 'string') {
      const trimmed = item.trim().slice(0, 512);
      if (trimmed && !out.includes(trimmed)) {
        out.push(trimmed);
      }
    } else if (item && typeof item === 'object' && typeof item.candidate === 'string') {
      const trimmed = item.candidate.trim().slice(0, 512);
      if (trimmed && !out.includes(trimmed)) {
        out.push(trimmed);
      }
    }
    if (out.length >= MAX_CANDIDATES_PER_SIDE) break;
  }
  return out;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    if (req.headers['transfer-encoding'] && req.headers['content-length']) {
      reject(Object.assign(new Error('Ambiguous framing headers.'), { statusCode: 400 }));
      return;
    }

    const declaredLength = req.headers['content-length']
      ? Number(req.headers['content-length'])
      : null;
    if (declaredLength !== null && (!Number.isFinite(declaredLength) || declaredLength > MAX_JSON_BODY_BYTES)) {
      reject(Object.assign(new Error('Signaling payload exceeds 32 KB limit.'), { statusCode: 413 }));
      return;
    }

    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_JSON_BODY_BYTES) {
        req.destroy();
        reject(Object.assign(new Error('Signaling payload exceeds 32 KB limit.'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (total === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON object body required.'), { statusCode: 400 }));
          return;
        }
        if (hasForbiddenFileFields(parsed)) {
          reject(
            Object.assign(new Error('Signaling server only exchanges WebRTC session metadata, never file bytes.'), {
              statusCode: 400
            })
          );
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Malformed JSON body.'), { statusCode: 400 }));
      }
    });
    req.on('error', () => {
      reject(Object.assign(new Error('Request stream error.'), { statusCode: 400 }));
    });
  });
}

function writeJson(res, statusCode, payload, allowedOrigin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Vary'] = 'Origin';
  }
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(payload));
}

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function attachWebSocketSocket(socket, clientIp, handlers) {
  let closed = false;
  let rxBuffer = Buffer.alloc(0);
  /** @type {Buffer[]} */
  let fragChunks = [];
  let fragBytes = 0;
  let fragOpcode = 0;

  const client = {
    clientIp,
    boundSessionId: '',
    boundRole: /** @type {'host' | 'peer' | ''} */ (''),
    isOpen: () => !closed && !socket.destroyed && socket.writable,
    sendJson(obj) {
      if (!client.isOpen()) return;
      try {
        const data = Buffer.from(JSON.stringify(obj), 'utf8');
        socket.write(encodeWsFrame(0x1, data));
      } catch {
        // Ignore write error on closing socket
      }
    },
    close(code = 1000, reason = '') {
      if (closed) return;
      closed = true;
      try {
        const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf8');
        const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
        payload.writeUInt16BE(code, 0);
        reasonBuf.copy(payload, 2);
        socket.write(encodeWsFrame(0x8, payload));
        socket.end();
      } catch {
        socket.destroy();
      }
      handlers.onClose(client);
    }
  };

  socket.on('data', (chunk) => {
    if (closed) return;
    rxBuffer = Buffer.concat([rxBuffer, chunk]);

    while (rxBuffer.length >= 2) {
      const byte0 = rxBuffer[0];
      const byte1 = rxBuffer[1];
      const fin = (byte0 & 0x80) !== 0;
      const opcode = byte0 & 0x0f;
      const masked = (byte1 & 0x80) !== 0;
      let payloadLen = byte1 & 0x7f;
      let offset = 2;

      if (!masked) {
        client.close(1002, 'Client WebSocket frames must be masked.');
        return;
      }

      if (payloadLen === 126) {
        if (rxBuffer.length < 4) return;
        payloadLen = rxBuffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (rxBuffer.length < 10) return;
        const bigLen = rxBuffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_JSON_BODY_BYTES)) {
          client.close(1009, 'Signaling payload exceeds 32 KB limit.');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_JSON_BODY_BYTES) {
        client.close(1009, 'Signaling payload exceeds 32 KB limit.');
        return;
      }

      const frameTotal = offset + 4 + payloadLen;
      if (rxBuffer.length < frameTotal) return;

      const maskKey = rxBuffer.subarray(offset, offset + 4);
      const maskedPayload = rxBuffer.subarray(offset + 4, frameTotal);
      rxBuffer = rxBuffer.subarray(frameTotal);

      const unmasked = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        unmasked[i] = maskedPayload[i] ^ maskKey[i % 4];
      }

      if (opcode === 0x8) {
        client.close(1000, 'Closed by client');
        return;
      }
      if (opcode === 0x9) {
        if (client.isOpen()) {
          socket.write(encodeWsFrame(0xA, unmasked));
        }
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }
      if (opcode === 0x2) {
        client.close(1003, 'Binary frames not supported on signaling socket.');
        return;
      }

      if (opcode === 0x1) {
        if (fragChunks.length > 0) {
          client.close(1002, 'Unexpected new text frame before continuation completed.');
          return;
        }
        if (fin) {
          handlers.onText(client, unmasked.toString('utf8'));
        } else {
          fragOpcode = 0x1;
          fragChunks = [unmasked];
          fragBytes = unmasked.length;
        }
      } else if (opcode === 0x0) {
        if (fragOpcode !== 0x1) {
          client.close(1002, 'Unexpected continuation frame.');
          return;
        }
        fragBytes += unmasked.length;
        if (fragBytes > MAX_JSON_BODY_BYTES) {
          client.close(1009, 'Signaling payload exceeds 32 KB limit.');
          return;
        }
        fragChunks.push(unmasked);
        if (fin) {
          const full = Buffer.concat(fragChunks).toString('utf8');
          fragChunks = [];
          fragBytes = 0;
          fragOpcode = 0;
          handlers.onText(client, full);
        }
      } else {
        client.close(1003, 'Unsupported WebSocket opcode.');
        return;
      }
    }
  });

  socket.on('close', () => {
    if (!closed) {
      closed = true;
      handlers.onClose(client);
    }
  });

  socket.on('error', () => {
    if (!closed) {
      closed = true;
      handlers.onClose(client);
    }
  });

  return client;
}

export function createSignalingServer(options = {}) {
  const nowFn = options.nowFn ?? (() => Date.now());
  const envTtl = process.env.SESSION_TTL_MS ? Number(process.env.SESSION_TTL_MS) : NaN;
  const configuredTtl = Number.isFinite(envTtl) && envTtl >= 5_000 ? envTtl : DEFAULT_SESSION_TTL_MS;
  const defaultTtlMs = options.ttlMs ?? configuredTtl;
  const extraOrigins = new Set(
    (options.allowedOrigins ?? (process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : []))
      .map((s) => s.trim())
      .filter(Boolean)
  );

  /** @type {Map<string, any>} */
  const sessions = new Map();
  /** @type {Map<string, string>} */
  const codeIndex = new Map();
  /** @type {Map<string, { fails: number[]; lockedUntil: number }>} */
  const rateLimits = new Map();
  /** @type {Set<any>} */
  const activeWsClients = new Set();

  function deleteSession(sessionId, notifyReason = '') {
    const existing = sessions.get(sessionId);
    if (!existing) return;
    if (notifyReason) {
      existing.hostWs?.sendJson({ type: notifyReason, sessionId });
      existing.peerWs?.sendJson({ type: notifyReason, sessionId });
    }
    sessions.delete(sessionId);
    if (codeIndex.get(existing.code) === sessionId) {
      codeIndex.delete(existing.code);
    }
  }

  function purgeExpired() {
    const now = nowFn();
    for (const [sid, session] of sessions.entries()) {
      if (session.expiresAtMs <= now) {
        session.hostWs?.sendJson({
          type: 'session-expired',
          sessionId: sid,
          error: 'Transfer session expired after 10 minutes.'
        });
        session.peerWs?.sendJson({
          type: 'session-expired',
          sessionId: sid,
          error: 'Transfer session expired after 10 minutes.'
        });
        deleteSession(sid);
      }
    }
    for (const [ip, rec] of rateLimits.entries()) {
      const recent = rec.fails.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
      if (recent.length === 0 && rec.lockedUntil <= now) {
        rateLimits.delete(ip);
      } else {
        rec.fails = recent;
      }
    }
  }

  const cleanupTimer = setInterval(purgeExpired, options.cleanupIntervalMs ?? 30_000);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  function allocateUniqueCode() {
    for (let i = 0; i < 24; i += 1) {
      const code = generateCode();
      const existingSid = codeIndex.get(code);
      if (!existingSid || !sessions.has(existingSid) || sessions.get(existingSid).expiresAtMs <= nowFn()) {
        return code;
      }
    }
    return generateCode();
  }

  function getClientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    return req.socket?.remoteAddress || 'unknown';
  }

  function checkRateLimit(ip) {
    const now = nowFn();
    const rec = rateLimits.get(ip);
    if (!rec) return 0;
    if (rec.lockedUntil > now) {
      return Math.ceil((rec.lockedUntil - now) / 1000);
    }
    return 0;
  }

  function recordFailedAttempt(ip) {
    const now = nowFn();
    const rec = rateLimits.get(ip) ?? { fails: [], lockedUntil: 0 };
    rec.fails = rec.fails.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    rec.fails.push(now);
    if (rec.fails.length >= MAX_FAILED_ATTEMPTS) {
      rec.lockedUntil = now + RATE_LIMIT_LOCKOUT_MS;
    }
    rateLimits.set(ip, rec);
  }

  function clearFailedAttempts(ip) {
    rateLimits.delete(ip);
  }

  function createSessionRecord(body, hostWs = null) {
    const role = body.role === 'receive' ? 'receive' : 'send';
    const requestedSid = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const sessionId =
      /^[a-zA-Z0-9_-]{8,32}$/.test(requestedSid) && !sessions.has(requestedSid)
        ? requestedSid
        : generateToken(12);
    const requestedCode = typeof body.code === 'string' ? body.code.trim() : '';
    const code =
      /^\d{6}$/.test(requestedCode) && !codeIndex.has(requestedCode)
        ? requestedCode
        : allocateUniqueCode();
    const ttlRaw = typeof body.ttlMs === 'number' ? body.ttlMs : defaultTtlMs;
    const ttlMs = Math.max(5_000, Math.min(defaultTtlMs, Math.floor(ttlRaw)));
    const now = nowFn();
    const expiresAtMs = now + ttlMs;
    const hostToken = generateToken(24);
    const hostSdp = typeof body.sdp === 'string' ? body.sdp.slice(0, 16_384) : '';
    const hostCandidates = sanitizeCandidates(body.candidates);

    const session = {
      sessionId,
      code,
      role,
      hostName: sanitizeShortText(body.hostName, 48, 'DropLink Peer'),
      hostToken,
      hostSdp,
      hostCandidates,
      status: 'waiting',
      createdAtMs: now,
      expiresAtMs,
      peerCount: 0,
      activePeer: null,
      hostReplySdp: '',
      hostReplyUpdatedAt: 0,
      hostWs,
      peerWs: null
    };

    sessions.set(sessionId, session);
    codeIndex.set(code, sessionId);
    if (hostWs) {
      hostWs.boundSessionId = sessionId;
      hostWs.boundRole = 'host';
    }

    return {
      session,
      response: {
        protocolVersion: PROTOCOL_VERSION,
        sessionId,
        code,
        role,
        hostToken,
        expiresAtMs,
        remainingSec: Math.ceil(ttlMs / 1000)
      }
    };
  }

  function joinSessionRecord(clientIp, body, peerWs = null) {
    const lockedSec = checkRateLimit(clientIp);
    if (lockedSec > 0) {
      return {
        statusCode: 429,
        error: `Too many invalid code attempts. Try again in ${lockedSec}s.`
      };
    }

    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const requestedSid = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';

    if (!/^\d{6}$/.test(code)) {
      return { statusCode: 400, error: 'Enter a valid 6-digit pairing code.' };
    }

    const sidFromCode = codeIndex.get(code);
    const targetSid = requestedSid || sidFromCode || '';
    const session = targetSid ? sessions.get(targetSid) : null;

    if (!session) {
      recordFailedAttempt(clientIp);
      return { statusCode: 404, error: 'No active transfer session matched this 6-digit code.' };
    }

    const now = nowFn();
    if (session.expiresAtMs <= now) {
      deleteSession(session.sessionId);
      return { statusCode: 410, error: 'This transfer session expired after 10 minutes.' };
    }

    if (!safeEqualStrings(session.code, code)) {
      recordFailedAttempt(clientIp);
      return { statusCode: 401, error: 'Incorrect 6-digit pairing code.' };
    }

    if (session.peerCount >= MAX_PEERS_PER_SESSION) {
      return { statusCode: 429, error: 'Session peer limit reached. Generate a new code.' };
    }

    clearFailedAttempts(clientIp);
    session.peerCount += 1;
    const peerId = generateToken(9);
    const peerToken = generateToken(24);
    const peerSdp = typeof body.sdp === 'string' ? body.sdp.slice(0, 16_384) : '';
    const peerCandidates = sanitizeCandidates(body.candidates);

    session.activePeer = {
      peerId,
      peerToken,
      peerName: sanitizeShortText(body.peerName, 48, 'Browser Peer'),
      peerPlatform: sanitizeShortText(body.peerPlatform, 32, 'Web Browser'),
      sdp: peerSdp,
      candidates: peerCandidates,
      joinedAtMs: now
    };
    session.status = 'paired';
    if (peerWs) {
      if (session.peerWs && session.peerWs !== peerWs && session.peerWs.isOpen()) {
        session.peerWs.close(1000, 'Replaced by newer peer connection');
      }
      session.peerWs = peerWs;
      peerWs.boundSessionId = session.sessionId;
      peerWs.boundRole = 'peer';
    }

    if (session.hostWs && session.hostWs.isOpen()) {
      session.hostWs.sendJson({
        type: 'peer-joined',
        sessionId: session.sessionId,
        peer: {
          peerId: session.activePeer.peerId,
          peerName: session.activePeer.peerName,
          peerPlatform: session.activePeer.peerPlatform,
          sdp: session.activePeer.sdp,
          candidates: session.activePeer.candidates
        }
      });
    }

    return {
      statusCode: 200,
      payload: {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: session.sessionId,
        role: session.role,
        hostName: session.hostName,
        peerId,
        peerToken,
        hostSdp: session.hostSdp,
        hostCandidates: session.hostCandidates,
        expiresAtMs: session.expiresAtMs,
        remainingSec: Math.max(0, Math.ceil((session.expiresAtMs - now) / 1000))
      }
    };
  }

  function handleWsMessage(client, rawText) {
    purgeExpired();

    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      client.sendJson({ type: 'error', statusCode: 400, error: 'Malformed JSON message.' });
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      client.sendJson({ type: 'error', statusCode: 400, error: 'JSON object message required.' });
      return;
    }
    if (hasForbiddenFileFields(msg)) {
      client.sendJson({
        type: 'error',
        statusCode: 400,
        error: 'Signaling server only exchanges WebRTC session metadata, never file bytes.'
      });
      return;
    }

    const reqId = typeof msg.reqId === 'string' ? msg.reqId : undefined;
    const sendReply = (payload) => client.sendJson(reqId ? { ...payload, reqId } : payload);

    if (msg.type === 'ping') {
      sendReply({ type: 'pong', ts: nowFn() });
      return;
    }

    if (msg.type === 'create-session') {
      const { response } = createSessionRecord(msg, client);
      sendReply({ type: 'session-created', ...response });
      return;
    }

    if (msg.type === 'join-session') {
      const result = joinSessionRecord(client.clientIp, msg, client);
      if (result.error) {
        sendReply({ type: 'error', statusCode: result.statusCode, error: result.error });
        return;
      }
      sendReply({ type: 'session-joined', ...result.payload });
      return;
    }

    const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId.trim() : client.boundSessionId;
    const session = sessionId ? sessions.get(sessionId) : null;
    if (!session) {
      sendReply({ type: 'error', statusCode: 404, error: 'Transfer session not found or already closed.' });
      return;
    }

    const now = nowFn();
    if (session.expiresAtMs <= now) {
      deleteSession(sessionId);
      sendReply({ type: 'session-expired', sessionId, statusCode: 410, error: 'Transfer session expired after 10 minutes.' });
      return;
    }

    const token = typeof msg.token === 'string' ? msg.token.trim() : '';
    const isHost =
      session.hostWs === client ||
      (Boolean(token) && safeEqualStrings(token, session.hostToken));
    const isPeer =
      session.peerWs === client ||
      (Boolean(token) && Boolean(session.activePeer?.peerToken) && safeEqualStrings(token, session.activePeer.peerToken));

    if (msg.type === 'auth-host') {
      if (!token || !safeEqualStrings(token, session.hostToken)) {
        sendReply({ type: 'error', statusCode: 401, error: 'Host authorization required.' });
        return;
      }
      session.hostWs = client;
      client.boundSessionId = sessionId;
      client.boundRole = 'host';
      sendReply({
        type: 'host-attached',
        sessionId,
        status: session.status,
        peer: session.activePeer
          ? {
              peerId: session.activePeer.peerId,
              peerName: session.activePeer.peerName,
              peerPlatform: session.activePeer.peerPlatform,
              sdp: session.activePeer.sdp,
              candidates: session.activePeer.candidates
            }
          : null
      });
      return;
    }

    if (msg.type === 'auth-peer') {
      if (!token || !session.activePeer?.peerToken || !safeEqualStrings(token, session.activePeer.peerToken)) {
        sendReply({ type: 'error', statusCode: 401, error: 'Peer authorization required.' });
        return;
      }
      session.peerWs = client;
      client.boundSessionId = sessionId;
      client.boundRole = 'peer';
      sendReply({
        type: 'peer-attached',
        sessionId,
        status: session.status,
        hostName: session.hostName,
        hostSdp: session.hostSdp,
        hostReplySdp: session.hostReplySdp,
        hostCandidates: session.hostCandidates
      });
      return;
    }

    if (!isHost && !isPeer) {
      sendReply({ type: 'error', statusCode: 401, error: 'Session authorization required.' });
      return;
    }

    if (msg.type === 'host-reply' || msg.type === 'offer' || msg.type === 'answer') {
      const sdp = typeof msg.sdp === 'string' ? msg.sdp.slice(0, 16_384) : '';
      const addedCandidates = [];
      for (const cand of sanitizeCandidates(msg.candidates)) {
        if (isHost) {
          if (!session.hostCandidates.includes(cand) && session.hostCandidates.length < MAX_CANDIDATES_PER_SIDE) {
            session.hostCandidates.push(cand);
            addedCandidates.push(cand);
          }
        } else if (session.activePeer) {
          if (!session.activePeer.candidates.includes(cand) && session.activePeer.candidates.length < MAX_CANDIDATES_PER_SIDE) {
            session.activePeer.candidates.push(cand);
            addedCandidates.push(cand);
          }
        }
      }

      if (isHost) {
        if (sdp) {
          session.hostReplySdp = sdp;
          session.hostReplyUpdatedAt = now;
        }
        if (
          msg.status === 'waiting' ||
          msg.status === 'paired' ||
          msg.status === 'approved' ||
          msg.status === 'rejected' ||
          msg.status === 'cancelled'
        ) {
          session.status = msg.status;
        }
        if (session.peerWs && session.peerWs.isOpen()) {
          session.peerWs.sendJson({
            type: 'host-reply',
            sessionId,
            sdp,
            status: session.status,
            candidates: addedCandidates
          });
        }
        sendReply({ type: 'ack', status: session.status });
        return;
      }

      if (isPeer && session.activePeer) {
        if (sdp) {
          session.activePeer.sdp = sdp;
        }
        if (session.hostWs && session.hostWs.isOpen()) {
          session.hostWs.sendJson({
            type: 'peer-signal',
            sessionId,
            peer: {
              peerId: session.activePeer.peerId,
              peerName: session.activePeer.peerName,
              peerPlatform: session.activePeer.peerPlatform,
              sdp: session.activePeer.sdp,
              candidates: addedCandidates
            }
          });
        }
        sendReply({ type: 'ack', status: session.status });
        return;
      }
    }

    if (msg.type === 'ice-candidate') {
      const rawCandidates = msg.candidates ?? msg.candidate;
      const incoming = sanitizeCandidates(rawCandidates);
      const added = [];
      if (isHost) {
        for (const cand of incoming) {
          if (!session.hostCandidates.includes(cand) && session.hostCandidates.length < MAX_CANDIDATES_PER_SIDE) {
            session.hostCandidates.push(cand);
            added.push(cand);
          }
        }
        if (added.length > 0 && session.peerWs && session.peerWs.isOpen()) {
          session.peerWs.sendJson({
            type: 'ice-candidate',
            sessionId,
            from: 'host',
            candidates: added
          });
        }
      } else if (isPeer && session.activePeer) {
        for (const cand of incoming) {
          if (
            !session.activePeer.candidates.includes(cand) &&
            session.activePeer.candidates.length < MAX_CANDIDATES_PER_SIDE
          ) {
            session.activePeer.candidates.push(cand);
            added.push(cand);
          }
        }
        if (added.length > 0 && session.hostWs && session.hostWs.isOpen()) {
          session.hostWs.sendJson({
            type: 'ice-candidate',
            sessionId,
            from: 'peer',
            candidates: added
          });
        }
      }
      sendReply({ type: 'ack', added: added.length });
      return;
    }

    if (msg.type === 'leave' || msg.type === 'close-session') {
      if (isHost) {
        if (session.peerWs && session.peerWs.isOpen()) {
          session.peerWs.sendJson({
            type: 'peer-disconnected',
            sessionId,
            role: 'host',
            reason: 'Host closed the transfer session.'
          });
        }
        deleteSession(sessionId);
        sendReply({ type: 'ack', closed: true });
      } else {
        if (session.hostWs && session.hostWs.isOpen()) {
          session.hostWs.sendJson({
            type: 'peer-disconnected',
            sessionId,
            role: 'peer',
            reason: 'Peer left the transfer session.'
          });
        }
        if (session.peerWs === client) {
          session.peerWs = null;
        }
        sendReply({ type: 'ack', left: true });
      }
      return;
    }

    sendReply({ type: 'error', statusCode: 400, error: 'Unsupported signaling message type.' });
  }

  function handleWsDisconnect(client) {
    activeWsClients.delete(client);
    const sessionId = client.boundSessionId;
    if (!sessionId) return;
    const session = sessions.get(sessionId);
    if (!session) return;

    if (session.hostWs === client) {
      session.hostWs = null;
      if (session.peerWs && session.peerWs.isOpen()) {
        session.peerWs.sendJson({
          type: 'peer-disconnected',
          sessionId,
          role: 'host',
          reason: 'Host signaling connection disconnected.'
        });
      }
    } else if (session.peerWs === client) {
      session.peerWs = null;
      if (session.hostWs && session.hostWs.isOpen()) {
        session.hostWs.sendJson({
          type: 'peer-disconnected',
          sessionId,
          role: 'peer',
          reason: 'Peer signaling connection disconnected.'
        });
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    purgeExpired();

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (originHeader && !isAllowedOrigin(originHeader, extraOrigins)) {
      writeJson(res, 403, { error: 'Origin not allowed.' }, '');
      return;
    }
    const corsOrigin = originHeader || '';

    if (req.method === 'OPTIONS') {
      const headers = {
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      };
      if (corsOrigin) {
        headers['Access-Control-Allow-Origin'] = corsOrigin;
        headers['Vary'] = 'Origin';
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = reqUrl.pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/signal/health') {
        writeJson(
          res,
          200,
          {
            ok: true,
            protocolVersion: PROTOCOL_VERSION,
            websocketPath: '/api/signal/ws',
            transports: ['websocket', 'http'],
            activeSessions: sessions.size
          },
          corsOrigin
        );
        return;
      }

      if (req.method === 'POST' && pathname === '/api/signal/sessions') {
        const body = await readJsonBody(req);
        const { response } = createSessionRecord(body);
        writeJson(res, 201, response, corsOrigin);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/signal/sessions/join') {
        const clientIp = getClientIp(req);
        const lockedSec = checkRateLimit(clientIp);
        if (lockedSec > 0) {
          writeJson(
            res,
            429,
            { error: `Too many invalid code attempts. Try again in ${lockedSec}s.` },
            corsOrigin
          );
          return;
        }
        const body = await readJsonBody(req);
        const result = joinSessionRecord(clientIp, body);
        if (result.error) {
          writeJson(res, result.statusCode, { error: result.error }, corsOrigin);
          return;
        }
        writeJson(res, 200, result.payload, corsOrigin);
        return;
      }

      const match = pathname.match(/^\/api\/signal\/sessions\/([a-zA-Z0-9_-]{8,32})(?:\/(host|peer|reply|candidates))?$/);
      if (!match) {
        writeJson(res, 404, { error: 'Signaling endpoint not found.' }, corsOrigin);
        return;
      }

      const sessionId = match[1];
      const action = match[2] || '';
      const session = sessions.get(sessionId);
      if (!session) {
        writeJson(res, 404, { error: 'Transfer session not found or already closed.' }, corsOrigin);
        return;
      }

      const now = nowFn();
      if (session.expiresAtMs <= now) {
        deleteSession(sessionId);
        writeJson(res, 410, { error: 'Transfer session expired after 10 minutes.' }, corsOrigin);
        return;
      }

      const authHeader = String(req.headers.authorization || '');
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const isHost = Boolean(bearer) && safeEqualStrings(bearer, session.hostToken);
      const isPeer =
        Boolean(bearer) &&
        Boolean(session.activePeer?.peerToken) &&
        safeEqualStrings(bearer, session.activePeer.peerToken);

      if (req.method === 'DELETE' && !action) {
        if (!isHost) {
          writeJson(res, 401, { error: 'Host authorization required.' }, corsOrigin);
          return;
        }
        if (session.peerWs && session.peerWs.isOpen()) {
          session.peerWs.sendJson({
            type: 'peer-disconnected',
            sessionId,
            role: 'host',
            reason: 'Host closed the transfer session.'
          });
        }
        deleteSession(sessionId);
        writeJson(res, 200, { ok: true }, corsOrigin);
        return;
      }

      if (req.method === 'GET' && action === 'host') {
        if (!isHost) {
          writeJson(res, 401, { error: 'Host authorization required.' }, corsOrigin);
          return;
        }
        writeJson(
          res,
          200,
          {
            protocolVersion: PROTOCOL_VERSION,
            sessionId: session.sessionId,
            role: session.role,
            status: session.status,
            expiresAtMs: session.expiresAtMs,
            remainingSec: Math.max(0, Math.ceil((session.expiresAtMs - now) / 1000)),
            peer: session.activePeer
              ? {
                  peerId: session.activePeer.peerId,
                  peerName: session.activePeer.peerName,
                  peerPlatform: session.activePeer.peerPlatform,
                  sdp: session.activePeer.sdp,
                  candidates: session.activePeer.candidates
                }
              : null
          },
          corsOrigin
        );
        return;
      }

      if (req.method === 'POST' && action === 'reply') {
        if (!isHost) {
          writeJson(res, 401, { error: 'Host authorization required.' }, corsOrigin);
          return;
        }
        const body = await readJsonBody(req);
        const sdp = typeof body.sdp === 'string' && body.sdp.trim() ? body.sdp.slice(0, 16_384) : '';
        if (sdp) {
          session.hostReplySdp = sdp;
          session.hostReplyUpdatedAt = now;
        }
        const added = [];
        if (Array.isArray(body.candidates)) {
          for (const cand of sanitizeCandidates(body.candidates)) {
            if (!session.hostCandidates.includes(cand) && session.hostCandidates.length < MAX_CANDIDATES_PER_SIDE) {
              session.hostCandidates.push(cand);
              added.push(cand);
            }
          }
        }
        if (
          body.status === 'waiting' ||
          body.status === 'paired' ||
          body.status === 'approved' ||
          body.status === 'rejected' ||
          body.status === 'cancelled'
        ) {
          session.status = body.status;
        }
        if (session.peerWs && session.peerWs.isOpen()) {
          session.peerWs.sendJson({
            type: 'host-reply',
            sessionId,
            sdp,
            status: session.status,
            candidates: added
          });
        }
        writeJson(res, 200, { ok: true, status: session.status }, corsOrigin);
        return;
      }

      if (req.method === 'GET' && action === 'peer') {
        if (!isPeer) {
          writeJson(res, 401, { error: 'Peer authorization required.' }, corsOrigin);
          return;
        }
        writeJson(
          res,
          200,
          {
            protocolVersion: PROTOCOL_VERSION,
            sessionId: session.sessionId,
            role: session.role,
            status: session.status,
            hostName: session.hostName,
            expiresAtMs: session.expiresAtMs,
            remainingSec: Math.max(0, Math.ceil((session.expiresAtMs - now) / 1000)),
            hostSdp: session.hostSdp,
            hostReplySdp: session.hostReplySdp,
            hostCandidates: session.hostCandidates
          },
          corsOrigin
        );
        return;
      }

      if (req.method === 'POST' && action === 'candidates') {
        if (!isHost && !isPeer) {
          writeJson(res, 401, { error: 'Session authorization required.' }, corsOrigin);
          return;
        }
        const body = await readJsonBody(req);
        const incoming = sanitizeCandidates(body.candidates);
        if (isHost) {
          const added = [];
          for (const cand of incoming) {
            if (!session.hostCandidates.includes(cand) && session.hostCandidates.length < MAX_CANDIDATES_PER_SIDE) {
              session.hostCandidates.push(cand);
              added.push(cand);
            }
          }
          if (added.length > 0 && session.peerWs && session.peerWs.isOpen()) {
            session.peerWs.sendJson({
              type: 'ice-candidate',
              sessionId,
              from: 'host',
              candidates: added
            });
          }
        } else if (isPeer && session.activePeer) {
          if (typeof body.sdp === 'string' && body.sdp.trim()) {
            session.activePeer.sdp = body.sdp.slice(0, 16_384);
          }
          const added = [];
          for (const cand of incoming) {
            if (
              !session.activePeer.candidates.includes(cand) &&
              session.activePeer.candidates.length < MAX_CANDIDATES_PER_SIDE
            ) {
              session.activePeer.candidates.push(cand);
              added.push(cand);
            }
          }
          if (session.hostWs && session.hostWs.isOpen()) {
            session.hostWs.sendJson({
              type: 'peer-signal',
              sessionId,
              peer: {
                peerId: session.activePeer.peerId,
                peerName: session.activePeer.peerName,
                peerPlatform: session.activePeer.peerPlatform,
                sdp: session.activePeer.sdp,
                candidates: added
              }
            });
          }
        }
        writeJson(res, 200, { ok: true }, corsOrigin);
        return;
      }

      writeJson(res, 405, { error: 'Method not allowed.' }, corsOrigin);
    } catch (err) {
      const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
      const msg = err instanceof Error ? err.message : 'Signaling server error.';
      writeJson(res, status, { error: msg }, corsOrigin);
    }
  });

  server.on('upgrade', (req, socket) => {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    if (reqUrl.pathname !== '/api/signal/ws' && reqUrl.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (originHeader && !isAllowedOrigin(originHeader, extraOrigins)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const upgradeHdr = String(req.headers.upgrade || '').toLowerCase();
    const wsKey = typeof req.headers['sec-websocket-key'] === 'string' ? req.headers['sec-websocket-key'].trim() : '';
    if (upgradeHdr !== 'websocket' || !wsKey) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey + WS_GUID)
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '\r\n'
      ].join('\r\n')
    );

    const clientIp = getClientIp(req);
    const client = attachWebSocketSocket(socket, clientIp, {
      onText: handleWsMessage,
      onClose: handleWsDisconnect
    });
    activeWsClients.add(client);
  });

  const shutdownConnections = () => {
    clearInterval(cleanupTimer);
    for (const client of Array.from(activeWsClients)) {
      client.close(1001, 'Server shutting down');
    }
    activeWsClients.clear();
  };

  const originalClose = server.close.bind(server);
  server.close = ((cb) => {
    shutdownConnections();
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    return originalClose(cb);
  });

  server.on('close', shutdownConnections);

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '0.0.0.0';
  const srv = createSignalingServer();
  srv.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`DropLink ephemeral signaling server listening on http://${host}:${port} (WS: /api/signal/ws)`);
  });
}
