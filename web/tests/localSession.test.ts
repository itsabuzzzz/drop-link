import { describe, expect, it } from 'vitest';
import {
  ANSWER_TOKEN_PREFIX,
  CompactAnswerPayload,
  CompactOfferPayload,
  OFFER_TOKEN_PREFIX,
  buildWebShareUrl,
  compactSdpForDataChannel,
  computeCodeProof,
  decodeCompactToken,
  encodeCompactToken,
  extractTokenFromInput,
  generateQrDataUrl,
  generateSessionId,
  generateSixDigitCode,
  isBroadcastableLanIpv4,
  parseHostCandidatesFromSdp,
  pickPreferredNetworkIp
} from '../src/localSession';
import { readSavedTheme, resolveTheme } from '../src/theme';
import {
  DEFAULT_PUBLIC_STUN_URLS,
  ICE_CONFIG_STORAGE_KEY,
  buildIceServers,
  clearStoredIcePreferences,
  getIceTraversalSummary,
  getRuntimeTurnCredential,
  isValidStunUrl,
  isValidTurnUrl,
  readStoredIcePreferences,
  saveStoredIcePreferences,
  setRuntimeTurnCredential
} from '../src/rtcConfig';

describe('Auto light/dark theme defaults', () => {
  it('defaults saved theme to system (Auto) when no preference is stored', () => {
    expect(readSavedTheme()).toBe('system');
  });

  it('follows system prefers-color-scheme in Auto mode and respects explicit overrides', () => {
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});

describe('Send session QR, 6-digit code, and live network IP detection', () => {
  it('generates fresh 6-digit numeric pairing codes that do not immediately repeat', () => {
    let prev = '';
    for (let i = 0; i < 20; i += 1) {
      const next = generateSixDigitCode(prev);
      expect(next).toMatch(/^\d{6}$/);
      if (prev) {
        expect(next).not.toBe(prev);
      }
      prev = next;
    }
  });

  it('extracts LAN IPv4 addresses only from local ICE host candidates and ignores loopback/srflx', () => {
    const sampleSdp = [
      'v=0',
      'a=candidate:1 1 udp 2122260223 127.0.0.1 54000 typ host generation 0',
      'a=candidate:2 1 udp 2122194687 10.0.0.25 54001 typ host generation 0',
      'a=candidate:3 1 udp 2122129151 192.168.1.88 54002 typ host generation 0',
      'a=candidate:4 1 udp 1686052607 203.0.113.55 60000 typ srflx raddr 192.168.1.88 rport 54002',
      'a=candidate:5 1 udp 2122262783 a1b2c3d4-1111-2222-3333-444455556666.local 54003 typ host',
      'a=candidate:6 1 tcp 1518280447 172.16.4.19 9 typ host tcptype active'
    ].join('\r\n');

    const parsed = parseHostCandidatesFromSdp(sampleSdp);
    expect(parsed.ips).toEqual(['10.0.0.25', '192.168.1.88', '172.16.4.19']);
    expect(parsed.mdnsHosts).toEqual(['a1b2c3d4-1111-2222-3333-444455556666.local']);
    expect(pickPreferredNetworkIp(parsed.ips)).toBe('192.168.1.88');
  });

  it('filters broadcastable LAN IPv4s cleanly', () => {
    expect(isBroadcastableLanIpv4('192.168.0.12')).toBe(true);
    expect(isBroadcastableLanIpv4('10.12.34.56')).toBe(true);
    expect(isBroadcastableLanIpv4('172.20.10.2')).toBe(true);
    expect(isBroadcastableLanIpv4('127.0.0.1')).toBe(false);
    expect(isBroadcastableLanIpv4('8.8.8.8')).toBe(false);
  });

  it('encodes/decodes compact offer and answer tokens and extracts offer token from hash share URL', async () => {
    const sid = generateSessionId();
    const code = generateSixDigitCode();
    const exp = Date.now() + 600_000;

    const offer: CompactOfferPayload = {
      v: 1,
      t: 'o',
      sid,
      exp,
      hostIp: '192.168.1.44',
      senderName: 'Pixel Browser',
      sdp: 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n'
    };

    const offerToken = await encodeCompactToken(OFFER_TOKEN_PREFIX, offer);
    expect(offerToken.startsWith(OFFER_TOKEN_PREFIX)).toBe(true);

    const decodedOffer = await decodeCompactToken<CompactOfferPayload>(offerToken, OFFER_TOKEN_PREFIX);
    expect(decodedOffer).toEqual(offer);

    const shareUrl = buildWebShareUrl({
      originAndPath: 'https://itsabuzzzz.github.io/Drop-link-/#/send',
      offerToken,
      sessionId: sid,
      hostIp: '192.168.1.44',
      code,
      expiresAtMs: exp
    });
    expect(shareUrl.startsWith('https://itsabuzzzz.github.io/Drop-link-/#/receive?')).toBe(true);
    expect(shareUrl).toContain(`code=${code}`);
    expect(extractTokenFromInput(shareUrl, OFFER_TOKEN_PREFIX, 'o')).toBe(offerToken);

    const answer: CompactAnswerPayload = {
      v: 1,
      t: 'a',
      sid,
      exp,
      codeProof: computeCodeProof(sid, code),
      peerName: 'Receiver Chrome',
      peerPlatform: 'Android Chrome',
      sdp: 'v=0\r\no=- 456 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n'
    };
    const answerToken = await encodeCompactToken(ANSWER_TOKEN_PREFIX, answer);
    expect(answerToken.startsWith(ANSWER_TOKEN_PREFIX)).toBe(true);
    const decodedAnswer = await decodeCompactToken<CompactAnswerPayload>(answerToken, ANSWER_TOKEN_PREFIX);
    expect(decodedAnswer).toEqual(answer);
    expect(decodedAnswer?.codeProof).toBe(computeCodeProof(sid, code));
    expect(decodedAnswer?.codeProof).not.toBe(computeCodeProof(sid, '000000'));
  });

  it('compacts verbose multi-candidate DataChannel SDP and generates QR without payload overflow', async () => {
    const verboseSdp = [
      'v=0',
      'o=- 987654321 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0',
      'a=extmap-allow-mixed',
      'a=msid-semantic: WMS',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      'a=ice-ufrag:ufragTest123',
      'a=ice-pwd:superLongRandomIcePassword1234567890',
      'a=ice-options:trickle renomination',
      'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
      'a=setup:actpass',
      'a=mid:0',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 minptime=10;useinbandfec=1',
      'a=sctp-port:5000',
      'a=max-message-size:262144',
      'a=candidate:1 1 udp 2122260223 192.168.1.44 54321 typ host generation 0',
      'a=candidate:2 1 tcp 1518280447 192.168.1.44 9 typ host tcptype active generation 0',
      'a=candidate:3 1 udp 2122194687 10.0.0.12 54322 typ host generation 0',
      'a=end-of-candidates'
    ].join('\r\n');

    const compacted = compactSdpForDataChannel(verboseSdp);
    expect(compacted.length).toBeLessThan(verboseSdp.length);
    expect(compacted).toContain('a=ice-ufrag:ufragTest123');
    expect(compacted).toContain('a=sctp-port:5000');
    expect(compacted).toContain('a=candidate:1 1 udp 2122260223 192.168.1.44 54321 typ host');
    expect(compacted).not.toContain('a=rtpmap:111');

    const token = await encodeCompactToken(OFFER_TOKEN_PREFIX, {
      v: 1,
      t: 'o',
      sid: 'sid_test_1',
      exp: Date.now() + 600_000,
      hostIp: '192.168.1.44',
      senderName: 'Browser Sender',
      sdp: compacted
    });
    const shareUrl = buildWebShareUrl({
      originAndPath: 'https://itsabuzzzz.github.io/Drop-link-/',
      offerToken: token,
      sessionId: 'sid_test_1',
      hostIp: '192.168.1.44',
      expiresAtMs: Date.now() + 600_000
    });
    const qrDataUrl = await generateQrDataUrl(shareUrl);
    expect(qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('generates real distinct PNG QR data URLs for session URLs', async () => {
    const qr1 = await generateQrDataUrl('https://itsabuzzzz.github.io/Drop-link-/#/receive?o=dlo1:sampleA');
    const qr2 = await generateQrDataUrl('https://itsabuzzzz.github.io/Drop-link-/#/receive?o=dlo1:sampleB');

    expect(qr1.startsWith('data:image/png;base64,')).toBe(true);
    expect(qr2.startsWith('data:image/png;base64,')).toBe(true);
    expect(qr1.length).toBeGreaterThan(400);
    expect(qr1).not.toBe(qr2);
  });
});

describe('Web app UI & routing structure guarantees', () => {
  it('places Receive Files directly below Send Files, renders QR + 6-digit code + Network IP on Create Transfer, and defaults to Auto theme', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const mainTs = fs.readFileSync(path.resolve(__dirname, '../src/main.ts'), 'utf8');
    const indexHtml = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

    const sendBtnIdx = mainTs.indexOf("id: 'homeSendBtn'");
    const recvBtnIdx = mainTs.indexOf("id: 'homeReceiveBtn'");
    expect(sendBtnIdx).toBeGreaterThan(-1);
    expect(recvBtnIdx).toBeGreaterThan(sendBtnIdx);

    expect(mainTs).toContain("id: 'createTransferBtn'");
    expect(mainTs).toContain("'Send Files'");
    expect(mainTs).toContain("'Copy Pairing Link'");
    expect(mainTs).not.toContain('Copy Local Link');
    expect(mainTs).not.toContain('FROM WEB APP');
    expect(mainTs).toContain('handleCreateWebSendSession');
    expect(mainTs).toContain("el('h2', { className: 'card-title' }, 'Transfer Session Ready')");
    expect(mainTs).toContain("id: 'generatedQrImg'");
    expect(mainTs).toContain("'Generated 6-Digit Code'");
    expect(mainTs).toContain('`Network IP · ${activeHost.networkLabel}`');
    expect(mainTs).toContain("'New Code & Refresh Network IP'");

    // Retry fallback replaces endless spinner when !activeHost
    expect(mainTs).toContain("id: 'retryGenerateQrBtn'");
    expect(mainTs).not.toContain('if (state.creatingSendSession || !activeHost)');

    // 100% completion auto-clears selectedFiles after recording history (both WebRTC & LAN flows)
    const clearedOccurrences = mainTs.split('state.selectedFiles = [];').length - 1;
    expect(clearedOccurrences).toBeGreaterThanOrEqual(5);

    // Receive session auto-generation, GET FILE button, and explicit Download File button
    expect(mainTs).toContain('WebRtcReceiveSessionHost');
    expect(mainTs).toContain("'Receive Session Ready'");
    expect(mainTs).toContain("id: 'getFileBtn'");
    expect(mainTs).toContain("'GET FILE'");
    expect(mainTs).toContain("id: `downloadReceivedFileBtn-${idx}`");
    expect(mainTs).toContain("'Download File'");

    // Orange Mixed-Content warning boxes and Open Sender/Receiver Local Page cards are completely removed
    expect(mainTs).not.toContain('HTTPS Mixed-Content Browser Rule');
    expect(mainTs).not.toContain('Open Sender Local Page');
    expect(mainTs).not.toContain('Open Receiver Local Page');
    expect(mainTs).not.toContain('renderMixedContentCard');

    // Settings exposes ICE STUN / optional TURN configuration without localStorage credential persistence
    expect(mainTs).toContain("id: 'iceSettingsCard'");
    expect(mainTs).toContain("'WebRTC ICE / STUN & Optional TURN'");

    // Direct top-level local Wi-Fi URL helper remains intact for HTTPS -> Android LAN interoperability
    expect(mainTs).toContain('function openDirectLocalPage(');
    expect(mainTs).toContain("openDirectLocalPage(parsedEndpoint.target.baseUrl, 'receive')");
    expect(mainTs).toContain("openDirectLocalPage(parsedEndpoint.target.baseUrl, 'send')");

    expect(mainTs).toContain("{ pref: 'system', label: 'Auto' }");
    expect(mainTs).toContain("{ pref: 'light', label: 'Light' }");
    expect(mainTs).toContain("{ pref: 'dark', label: 'Dark' }");

    expect(indexHtml).toContain("var mode = raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';");
  });
});

describe('Configurable STUN / TURN ICE configuration & credential boundaries', () => {
  it('validates STUN/TURN URLs, builds default STUN config, and keeps TURN credentials out of localStorage', () => {
    expect(isValidStunUrl('stun:stun.l.google.com:19302')).toBe(true);
    expect(isValidStunUrl('https://stun.example.com')).toBe(false);
    expect(isValidTurnUrl('turns:turn.example.com:5349?transport=tcp')).toBe(true);
    expect(isValidTurnUrl('turn:192.168.1.50:3478')).toBe(true);
    expect(isValidTurnUrl('http://turn.example.com')).toBe(false);

    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      }
    };

    try {
      clearStoredIcePreferences();
      expect(readStoredIcePreferences().stunUrls).toContain(DEFAULT_PUBLIC_STUN_URLS[0]);
      expect(getIceTraversalSummary().disclosure).toMatch(/symmetric NATs/i);

      const saved = saveStoredIcePreferences(
        {
          stunUrls: 'stun:stun.l.google.com:19302',
          turnUrl: 'turns:relay.example.com:5349',
          turnUsername: 'alice'
        },
        'ephemeral-secret-pass'
      );

      expect(saved.turnUrl).toBe('turns:relay.example.com:5349');
      const rawPersisted = store.get(ICE_CONFIG_STORAGE_KEY) ?? '';
      expect(rawPersisted).toContain('turns:relay.example.com:5349');
      expect(rawPersisted).toContain('alice');
      expect(rawPersisted).not.toContain('ephemeral-secret-pass');
      expect(getRuntimeTurnCredential()).toBe('ephemeral-secret-pass');

      const servers = buildIceServers();
      expect(servers).toEqual([
        { urls: ['stun:stun.l.google.com:19302'] },
        { urls: 'turns:relay.example.com:5349', username: 'alice', credential: 'ephemeral-secret-pass' }
      ]);
      expect(getIceTraversalSummary().turnConfigured).toBe(true);

      setRuntimeTurnCredential('');
      clearStoredIcePreferences();
    } finally {
      (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
    }
  });
});


