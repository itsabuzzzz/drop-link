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

function sanitizeCandidates(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input) {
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
        // Enforce zero file storage: reject binary/file content fields on signaling server
        if ('fileData' in parsed || 'blob' in parsed || 'chunk' in parsed || 'chunks' in parsed) {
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

export function createSignalingServer(options = {}) {
  const nowFn = options.nowFn ?? (() => Date.now());
  const defaultTtlMs = options.ttlMs ?? DEFAULT_SESSION_TTL_MS;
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

  function deleteSession(sessionId) {
    const existing = sessions.get(sessionId);
    if (!existing) return;
    sessions.delete(sessionId);
    if (codeIndex.get(existing.code) === sessionId) {
      codeIndex.delete(existing.code);
    }
  }

  function purgeExpired() {
    const now = nowFn();
    for (const [sid, session] of sessions.entries()) {
      if (session.expiresAtMs <= now) {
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

  const cleanupTimer = setInterval(purgeExpired, 30_000);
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
            activeSessions: sessions.size
          },
          corsOrigin
        );
        return;
      }

      if (req.method === 'POST' && pathname === '/api/signal/sessions') {
        const body = await readJsonBody(req);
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
          hostReplyUpdatedAt: 0
        };

        sessions.set(sessionId, session);
        codeIndex.set(code, sessionId);

        writeJson(
          res,
          201,
          {
            protocolVersion: PROTOCOL_VERSION,
            sessionId,
            code,
            role,
            hostToken,
            expiresAtMs,
            remainingSec: Math.ceil(ttlMs / 1000)
          },
          corsOrigin
        );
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
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        const requestedSid = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';

        if (!/^\d{6}$/.test(code)) {
          writeJson(res, 400, { error: 'Enter a valid 6-digit pairing code.' }, corsOrigin);
          return;
        }

        const sidFromCode = codeIndex.get(code);
        const targetSid = requestedSid || sidFromCode || '';
        const session = targetSid ? sessions.get(targetSid) : null;

        if (!session) {
          recordFailedAttempt(clientIp);
          writeJson(res, 404, { error: 'No active transfer session matched this 6-digit code.' }, corsOrigin);
          return;
        }

        const now = nowFn();
        if (session.expiresAtMs <= now) {
          deleteSession(session.sessionId);
          writeJson(res, 410, { error: 'This transfer session expired after 10 minutes.' }, corsOrigin);
          return;
        }

        if (!safeEqualStrings(session.code, code)) {
          recordFailedAttempt(clientIp);
          writeJson(res, 401, { error: 'Incorrect 6-digit pairing code.' }, corsOrigin);
          return;
        }

        if (session.peerCount >= MAX_PEERS_PER_SESSION) {
          writeJson(res, 429, { error: 'Session peer limit reached. Generate a new code.' }, corsOrigin);
          return;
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

        writeJson(
          res,
          200,
          {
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
          },
          corsOrigin
        );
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
        if (typeof body.sdp === 'string' && body.sdp.trim()) {
          session.hostReplySdp = body.sdp.slice(0, 16_384);
          session.hostReplyUpdatedAt = now;
        }
        if (Array.isArray(body.candidates)) {
          for (const cand of sanitizeCandidates(body.candidates)) {
            if (!session.hostCandidates.includes(cand) && session.hostCandidates.length < MAX_CANDIDATES_PER_SIDE) {
              session.hostCandidates.push(cand);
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
          for (const cand of incoming) {
            if (!session.hostCandidates.includes(cand) && session.hostCandidates.length < MAX_CANDIDATES_PER_SIDE) {
              session.hostCandidates.push(cand);
            }
          }
        } else if (isPeer && session.activePeer) {
          if (typeof body.sdp === 'string' && body.sdp.trim()) {
            session.activePeer.sdp = body.sdp.slice(0, 16_384);
          }
          for (const cand of incoming) {
            if (
              !session.activePeer.candidates.includes(cand) &&
              session.activePeer.candidates.length < MAX_CANDIDATES_PER_SIDE
            ) {
              session.activePeer.candidates.push(cand);
            }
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

  server.on('close', () => {
    clearInterval(cleanupTimer);
  });

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '0.0.0.0';
  const srv = createSignalingServer();
  srv.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`DropLink ephemeral signaling server listening on http://${host}:${port}`);
  });
}
