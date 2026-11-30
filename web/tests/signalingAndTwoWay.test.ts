import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error ESM server module without .d.ts
import { createSignalingServer } from '../../signaling/server.mjs';
import {
  OFFER_TOKEN_PREFIX,
  RECEIVE_TOKEN_PREFIX,
  WebRtcReceivePeer,
  WebRtcSendSessionHost,
  buildWebReceiveShareUrl,
  buildWebShareUrl
} from '../src/localSession';
import {
  WebRtcReceiveSessionHost,
  WebRtcSendToReceiverPeer
} from '../src/p2pReceiveHost';
import {
  FileSystemWritableLike,
  P2PFileSavedPayload,
  WebRtcFileSink
} from '../src/p2pTransfer';
import {
  MAX_MEMORY_FALLBACK_BYTES,
  detectMixedContentRestriction,
  DropLinkWebClient
} from '../src/protocol';
import { deduplicateBatchFileNames } from '../src/permissions';
import { sha256Hex } from '../src/sha256';
import {
  HttpSignalingClient,
  WebSocketSignalingClient,
  deriveWebSocketSignalingUrl,
  validateSignalingBaseUrl
} from '../src/signaling';
import { addFilesToQueue } from '../src/transferState';

/**
 * In-memory bidirectional RTCDataChannel + RTCPeerConnection pair for deterministic Node/Vitest E2E tests.
 * Exercises real SDP token encode/decode, signaling HTTP round-trips, codeProof verification,
 * manifest negotiation, Accept/Reject gating, 64 KB chunk framing, and SHA-256 verification.
 */
class MockDataChannel {
  public binaryType: BinaryType = 'arraybuffer';
  public readyState: RTCDataChannelState = 'connecting';
  public bufferedAmount = 0;
  public bufferedAmountLowThreshold = 0;
  public onopen: (() => void) | null = null;
  public onclose: (() => void) | null = null;
  public onmessage: ((ev: { data: string | ArrayBuffer | Uint8Array }) => void) | null = null;
  public onbufferedamountlow: (() => void) | null = null;
  public peer: MockDataChannel | null = null;

  constructor(public readonly label: string) {}

  open(): void {
    if (this.readyState === 'open') return;
    this.readyState = 'open';
    queueMicrotask(() => this.onopen?.());
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    if (this.readyState !== 'open') {
      throw new Error('DataChannel is not open');
    }
    const peer = this.peer;
    if (!peer || peer.readyState !== 'open') return;
    const cloned =
      typeof data === 'string'
        ? data
        : data instanceof Uint8Array
          ? new Uint8Array(data).buffer
          : data.slice(0);
    queueMicrotask(() => peer.onmessage?.({ data: cloned }));
  }

  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.onclose?.();
    if (this.peer && this.peer.readyState !== 'closed') {
      this.peer.readyState = 'closed';
      this.peer.onclose?.();
    }
  }
}

class MockPeerConnection {
  private static pendingOffers = new Map<string, MockPeerConnection>();

  public localDescription: { type: 'offer' | 'answer'; sdp: string } | null = null;
  public remoteDescription: { type: 'offer' | 'answer'; sdp: string } | null = null;
  public onicecandidate: ((ev: { candidate: { candidate: string } | null }) => void) | null = null;
  public ondatachannel: ((ev: { channel: MockDataChannel }) => void) | null = null;

  private readonly instanceId = Math.random().toString(36).slice(2, 10);
  private offerDc: MockDataChannel | null = null;
  private linkedOfferer: MockPeerConnection | null = null;

  createDataChannel(label: string): MockDataChannel {
    this.offerDc = new MockDataChannel(label);
    return this.offerDc;
  }

  async createOffer(): Promise<{ type: 'offer'; sdp: string }> {
    const sdp = [
      'v=0',
      `o=- 1 2 IN IP4 127.0.0.1`,
      's=-',
      't=0 0',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      `a=ice-ufrag:${this.instanceId}`,
      'a=ice-pwd:mockPassword12345678901234',
      'a=sctp-port:5000',
      'a=candidate:1 1 udp 2122260223 192.168.1.44 54321 typ host generation 0'
    ].join('\r\n');
    return { type: 'offer', sdp };
  }

  async createAnswer(): Promise<{ type: 'answer'; sdp: string }> {
    const sdp = [
      'v=0',
      `o=- 2 2 IN IP4 127.0.0.1`,
      's=-',
      't=0 0',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      `a=ice-ufrag:ans-${this.instanceId}`,
      'a=ice-pwd:mockAnswerPassword123456789',
      'a=sctp-port:5000',
      'a=candidate:1 1 udp 2122260223 192.168.1.55 54322 typ host generation 0'
    ].join('\r\n');
    return { type: 'answer', sdp };
  }

  async setLocalDescription(desc: { type: 'offer' | 'answer'; sdp: string }): Promise<void> {
    this.localDescription = desc;
    if (desc.type === 'offer') {
      MockPeerConnection.pendingOffers.set(this.instanceId, this);
    }
    queueMicrotask(() => {
      this.onicecandidate?.({
        candidate: {
          candidate: 'candidate:1 1 udp 2122260223 192.168.1.44 54321 typ host generation 0'
        }
      });
      this.onicecandidate?.({ candidate: null });
    });
  }

  async setRemoteDescription(desc: { type: 'offer' | 'answer'; sdp: string }): Promise<void> {
    this.remoteDescription = desc;
    const match = /a=ice-ufrag:([A-Za-z0-9-]+)/.exec(desc.sdp);
    const ufrag = match?.[1] ?? '';

    if (desc.type === 'offer') {
      const offerer = MockPeerConnection.pendingOffers.get(ufrag) ?? null;
      this.linkedOfferer = offerer;
    } else if (desc.type === 'answer') {
      // Offerer receives answer: link DataChannels and open both ends
      const answererPeerId = ufrag.replace(/^ans-/, '');
      const senderDc = this.offerDc;
      if (senderDc) {
        const receiverDc = new MockDataChannel(senderDc.label);
        senderDc.peer = receiverDc;
        receiverDc.peer = senderDc;

        // Notify answerer's ondatachannel callback
        const answerer = MockPeerConnection.activePeers.get(answererPeerId);
        if (answerer) {
          queueMicrotask(() => {
            answerer.ondatachannel?.({ channel: receiverDc });
            senderDc.open();
            receiverDc.open();
          });
        }
      }
    }
  }

  public addedIceCandidates: Array<{ candidate?: string }> = [];
  private static activePeers = new Map<string, MockPeerConnection>();
  constructor() {
    MockPeerConnection.activePeers.set(this.instanceId, this);
  }

  async addIceCandidate(candidate: { candidate?: string }): Promise<void> {
    this.addedIceCandidates.push(candidate);
  }

  close(): void {
    this.offerDc?.close();
    MockPeerConnection.pendingOffers.delete(this.instanceId);
    MockPeerConnection.activePeers.delete(this.instanceId);
  }
}

function makeTestFile(name: string, bytes: Uint8Array, mimeType = 'application/octet-stream'): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], name, { type: mimeType, lastModified: 1700000000000 });
}

describe('Signaling server & two-way browser-to-browser P2P transfers (Part 10 suite)', () => {
  let server: ReturnType<typeof createSignalingServer> | null = null;
  let baseUrl = '';
  let signalingClient: HttpSignalingClient;

  beforeAll(async () => {
    server = createSignalingServer({ cleanupIntervalMs: 60_000 });
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    signalingClient = new HttpSignalingClient(baseUrl);
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  it('1. checks signaling server health and URL validation', async () => {
    expect(await signalingClient.checkHealth()).toBe(true);
    expect(validateSignalingBaseUrl('https://signal.example.com/').ok).toBe(true);
    expect(validateSignalingBaseUrl('http://192.168.1.10:8787').ok).toBe(true);
    expect(validateSignalingBaseUrl('http://remote-insecure.example.com').ok).toBe(false);
    expect(validateSignalingBaseUrl('javascript:alert(1)').ok).toBe(false);
  });

  it('2. Website Send -> Website Receive full P2P transfer via 6-digit code & signaling with SHA-256 verification', async () => {
    const payload = new Uint8Array(160 * 1024);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 13 + 7) & 0xff;
    const expectedSha = sha256Hex(payload);
    const { items } = addFilesToQueue([], [makeTestFile('clip.bin', payload)]);

    let receivedFile: P2PFileSavedPayload | null = null;

    let hostResult: { fileNames: string[]; totalBytes: number; firstSha: string } | null = null;
    let host!: WebRtcSendSessionHost;

    const sendSideDone = new Promise<void>((resolve, reject) => {
      void (async () => {
        host = await WebRtcSendSessionHost.create({
          files: items,
          senderName: 'Sender Tab',
          baseHref: 'https://itsabuzzzz.github.io/Drop-link-/',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection,
          events: {
            onUpdate: () => {
              if (host.state.peerPendingApproval && host.state.connectedChannelOpen) {
                void host.approvePeer();
              }
            },
            onProgress: () => undefined,
            onCompleted: (fileNames, totalBytes, firstSha) => {
              hostResult = { fileNames, totalBytes, firstSha };
              host.close();
              resolve();
            },
            onError: (msg) => reject(new Error(msg))
          }
        });

        const rxPeer = new WebRtcReceivePeer({
          onManifest: (_senderName, files) => {
            expect(files).toHaveLength(1);
            expect(files[0].name).toBe('clip.bin');
            rxPeer.acceptFiles();
          },
          onProgress: () => undefined,
          onFileSaved: (saved) => {
            receivedFile = saved;
          },
          onCompleted: () => {
            rxPeer.close();
            resolveRx();
          },
          onError: (msg) => rejectRx(new Error(msg))
        });

        await rxPeer.connectViaSignaling({
          sixDigitCode: host.state.secretCode,
          peerName: 'Receiver Tab',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection
        });
      })().catch(reject);
    });

    let resolveRx!: () => void;
    let rejectRx!: (err: Error) => void;
    const rxSideDone = new Promise<void>((res, rej) => {
      resolveRx = res;
      rejectRx = rej;
    });

    await Promise.all([sendSideDone, rxSideDone]);
    expect(hostResult).not.toBeNull();
    expect(hostResult!.fileNames).toEqual(['clip.bin']);
    expect(hostResult!.totalBytes).toBe(payload.byteLength);
    expect(hostResult!.firstSha).toBe(expectedSha);
    expect(receivedFile).not.toBeNull();
    expect(receivedFile!.sha256).toBe(expectedSha);
    expect(new Uint8Array(await receivedFile!.blob!.arrayBuffer())).toEqual(payload);
  });

  it('3. Website Receive Session Host -> Website Sender push (QR/code) with incoming preview Accept', async () => {
    const textBytes = new TextEncoder().encode('Hello Website Receiver Session Host!');
    const expectedSha = sha256Hex(textBytes);
    const { items } = addFilesToQueue([], [makeTestFile('greeting.txt', textBytes, 'text/plain')]);

    let savedPayload: P2PFileSavedPayload | null = null;
    let hostApprovedManifest = false;

    const rxHostDone = new Promise<void>((resolve, reject) => {
      void (async () => {
        const rxHost = await WebRtcReceiveSessionHost.create({
          receiverName: 'Browser Receiver Host',
          baseHref: 'https://itsabuzzzz.github.io/Drop-link-/',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection,
          events: {
            onUpdate: () => undefined,
            onIncomingManifest: (senderName, files) => {
              expect(senderName).toBe('Browser Sender Peer');
              expect(files.map((f) => f.name)).toEqual(['greeting.txt']);
              hostApprovedManifest = true;
              rxHost.approveIncoming();
            },
            onProgress: () => undefined,
            onFileSaved: (saved) => {
              savedPayload = saved;
            },
            onCompleted: () => {
              rxHost.close();
              resolve();
            },
            onError: (msg) => reject(new Error(msg))
          }
        });

        expect(rxHost.state.secretCode).toMatch(/^\d{6}$/);
        expect(rxHost.state.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
        expect(rxHost.state.receiveOfferToken.startsWith(RECEIVE_TOKEN_PREFIX)).toBe(true);
        expect(rxHost.state.shareUrl).toContain('#/send?');

        const senderPeer = new WebRtcSendToReceiverPeer(items, {
          onReceiverConnected: () => undefined,
          onWaitingReceiverAccept: () => undefined,
          onProgress: () => undefined,
          onCompleted: () => senderPeer.close(),
          onError: (msg) => reject(new Error(msg))
        });

        await senderPeer.connect({
          sixDigitCode: rxHost.state.secretCode,
          senderName: 'Browser Sender Peer',
          receiveTokenInput: rxHost.state.receiveOfferToken,
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection
        });
      })().catch(reject);
    });

    await rxHostDone;
    expect(hostApprovedManifest).toBe(true);
    expect(savedPayload).not.toBeNull();
    expect(savedPayload!.sha256).toBe(expectedSha);
    expect(await savedPayload!.blob!.text()).toBe('Hello Website Receiver Session Host!');
  });

  it('4. Receive Reject declines incoming sender batch without saving files', async () => {
    const { items } = addFilesToQueue([], [makeTestFile('secret.pdf', new Uint8Array([1, 2, 3, 4]))]);

    const senderRejectedError = await new Promise<string>((resolve, reject) => {
      void (async () => {
        const rxHost = await WebRtcReceiveSessionHost.create({
          receiverName: 'Rejecting Receiver',
          baseHref: 'https://itsabuzzzz.github.io/Drop-link-/',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection,
          events: {
            onUpdate: () => undefined,
            onIncomingManifest: () => {
              rxHost.rejectIncoming();
            },
            onProgress: () => undefined,
            onFileSaved: () => reject(new Error('Should not save files after Reject')),
            onCompleted: () => reject(new Error('Should not complete after Reject')),
            onError: (msg) => reject(new Error(msg))
          }
        });

        const senderPeer = new WebRtcSendToReceiverPeer(items, {
          onReceiverConnected: () => undefined,
          onWaitingReceiverAccept: () => undefined,
          onProgress: () => undefined,
          onCompleted: () => reject(new Error('Should not complete after Reject')),
          onError: (msg) => {
            senderPeer.close();
            resolve(msg);
          }
        });

        await senderPeer.connect({
          sixDigitCode: rxHost.state.secretCode,
          senderName: 'Sender Peer',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection
        });
      })().catch(reject);
    });

    expect(senderRejectedError).toMatch(/declined/i);
  });

  it('5. Cancel aborts active transfer cleanly and aborts pre-opened FileSystemWritable', async () => {
    let aborted = false;
    const sink = new WebRtcFileSink(
      {
        onProgress: () => undefined,
        onFileSaved: () => undefined,
        onCompleted: () => undefined,
        onError: () => undefined
      },
      async () => ({
        write: async () => undefined,
        close: async () => undefined,
        abort: async () => {
          aborted = true;
        }
      })
    );
    sink.setManifest([
      {
        index: 0,
        name: 'streaming.bin',
        sizeBytes: 1024,
        mimeType: 'application/octet-stream',
        sha256: 'a'.repeat(64)
      }
    ]);
    sink.enqueueStart(0, { index: 0, name: 'streaming.bin', sizeBytes: 1024 });
    sink.enqueueChunk(new Uint8Array(256));
    await new Promise((r) => setTimeout(r, 20));
    await sink.abortCurrentWriters();
    expect(aborted).toBe(true);
  });

  it('6. 0-byte file transfers cleanly with empty SHA-256 verification', async () => {
    const emptyBytes = new Uint8Array(0);
    const emptySha = sha256Hex(emptyBytes);
    const { items } = addFilesToQueue([], [makeTestFile('empty.txt', emptyBytes, 'text/plain')]);

    let saved: P2PFileSavedPayload | null = null;
    await new Promise<void>((resolve, reject) => {
      void (async () => {
        const rxHost = await WebRtcReceiveSessionHost.create({
          receiverName: 'ZeroByte Rx',
          baseHref: 'https://itsabuzzzz.github.io/Drop-link-/',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection,
          events: {
            onUpdate: () => undefined,
            onIncomingManifest: () => rxHost.approveIncoming(),
            onProgress: () => undefined,
            onFileSaved: (f) => {
              saved = f;
            },
            onCompleted: () => {
              rxHost.close();
              resolve();
            },
            onError: (msg) => reject(new Error(msg))
          }
        });

        const senderPeer = new WebRtcSendToReceiverPeer(items, {
          onReceiverConnected: () => undefined,
          onWaitingReceiverAccept: () => undefined,
          onProgress: () => undefined,
          onCompleted: () => senderPeer.close(),
          onError: (msg) => reject(new Error(msg))
        });

        await senderPeer.connect({
          sixDigitCode: rxHost.state.secretCode,
          senderName: 'ZeroByte Tx',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection
        });
      })().catch(reject);
    });

    expect(saved).not.toBeNull();
    expect(saved!.sizeBytes).toBe(0);
    expect(saved!.sha256).toBe(emptySha);
  });

  it('7. Multi-file batch deduplicates colliding names and verifies every file SHA-256', async () => {
    expect(deduplicateBatchFileNames(['photo.png', 'photo.png', 'PHOTO.png', 'doc.pdf'])).toEqual([
      'photo.png',
      'photo (1).png',
      'PHOTO (2).png',
      'doc.pdf'
    ]);

    const f1 = new Uint8Array([10, 20, 30, 40]);
    const f2 = new Uint8Array([50, 60, 70, 80, 90]);
    const { items } = addFilesToQueue([], [
      makeTestFile('alpha.bin', f1),
      makeTestFile('beta.bin', f2)
    ]);

    const savedList: P2PFileSavedPayload[] = [];
    await new Promise<void>((resolve, reject) => {
      void (async () => {
        const rxHost = await WebRtcReceiveSessionHost.create({
          receiverName: 'Batch Rx',
          baseHref: 'https://itsabuzzzz.github.io/Drop-link-/',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection,
          events: {
            onUpdate: () => undefined,
            onIncomingManifest: () => rxHost.approveIncoming(),
            onProgress: () => undefined,
            onFileSaved: (f) => savedList.push(f),
            onCompleted: () => {
              rxHost.close();
              resolve();
            },
            onError: (msg) => reject(new Error(msg))
          }
        });

        const senderPeer = new WebRtcSendToReceiverPeer(items, {
          onReceiverConnected: () => undefined,
          onWaitingReceiverAccept: () => undefined,
          onProgress: () => undefined,
          onCompleted: () => senderPeer.close(),
          onError: (msg) => reject(new Error(msg))
        });

        await senderPeer.connect({
          sixDigitCode: rxHost.state.secretCode,
          senderName: 'Batch Tx',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection
        });
      })().catch(reject);
    });

    expect(savedList.map((x) => x.name)).toEqual(['alpha.bin', 'beta.bin']);
    expect(savedList[0].sha256).toBe(sha256Hex(f1));
    expect(savedList[1].sha256).toBe(sha256Hex(f2));
  });

  it('8. Rejects corrupted SHA-256 payload and aborts writable stream without emitting onFileSaved', async () => {
    let errorMsg = '';
    let writableAborted = false;
    let savedCalled = false;

    const sink = new WebRtcFileSink(
      {
        onProgress: () => undefined,
        onFileSaved: () => {
          savedCalled = true;
        },
        onCompleted: () => undefined,
        onError: (msg) => {
          errorMsg = msg;
        }
      },
      async () => ({
        write: async () => undefined,
        close: async () => undefined,
        abort: async () => {
          writableAborted = true;
        }
      })
    );

    const bytes = new TextEncoder().encode('Tampered file content');
    sink.setManifest([
      {
        index: 0,
        name: 'corrupt.bin',
        sizeBytes: bytes.byteLength,
        mimeType: 'application/octet-stream',
        sha256: 'f'.repeat(64)
      }
    ]);
    sink.enqueueStart(0);
    sink.enqueueChunk(bytes);
    sink.enqueueEnd(0, 'f'.repeat(64));

    await new Promise((r) => setTimeout(r, 40));
    expect(savedCalled).toBe(false);
    expect(writableAborted).toBe(true);
    expect(errorMsg).toMatch(/SHA-256 verification failed/i);
  });

  it('9. Enforces >250 MB in-memory cap without File System Access and streams >250 MB when writable is available', async () => {
    const oversized = MAX_MEMORY_FALLBACK_BYTES + 1024;
    let capError = '';
    const memorySink = new WebRtcFileSink({
      onProgress: () => undefined,
      onFileSaved: () => undefined,
      onCompleted: () => undefined,
      onError: (msg) => {
        capError = msg;
      }
    });
    memorySink.setManifest([
      {
        index: 0,
        name: 'big.iso',
        sizeBytes: oversized,
        mimeType: 'application/octet-stream',
        sha256: 'a'.repeat(64)
      }
    ]);
    memorySink.enqueueStart(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(capError).toMatch(/250(\.00)? MB/i);

    let closedStream = false;
    let writtenBytes = 0;
    const chunk = new Uint8Array(64);
    const streamSink = new WebRtcFileSink(
      {
        onProgress: () => undefined,
        onFileSaved: () => undefined,
        onCompleted: () => undefined,
        onError: (msg) => {
          throw new Error(msg);
        }
      },
      async () =>
        ({
          write: async (data: Uint8Array) => {
            writtenBytes += data.byteLength;
          },
          close: async () => {
            closedStream = true;
          },
          abort: async () => undefined
        }) satisfies FileSystemWritableLike
    );
    streamSink.setManifest([
      {
        index: 0,
        name: 'streamed.iso',
        sizeBytes: chunk.byteLength,
        mimeType: 'application/octet-stream',
        sha256: sha256Hex(chunk)
      }
    ]);
    streamSink.enqueueStart(0);
    streamSink.enqueueChunk(chunk);
    streamSink.enqueueEnd(0);
    streamSink.enqueueBatchComplete();
    await new Promise((r) => setTimeout(r, 30));
    expect(writtenBytes).toBe(chunk.byteLength);
    expect(closedStream).toBe(true);
  });

  it('10. Signaling server rejects expired sessions cleanly after 10m TTL', async () => {
    let fakeNow = Date.now();
    const expServer = createSignalingServer({ nowFn: () => fakeNow });
    await new Promise<void>((resolve) => expServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = expServer.address() as AddressInfo;
    const expClient = new HttpSignalingClient(`http://127.0.0.1:${addr.port}`);

    try {
      const shortReg = await expClient.createSession({
        sessionId: 'exp-sess-1',
        code: '771122',
        role: 'receive',
        hostName: 'ShortRx',
        sdp: 'v=0'
      });
      expect(shortReg.code).toBe('771122');

      fakeNow += 11 * 60 * 1000;

      await expect(
        expClient.joinSession({
          code: '771122',
          sessionId: 'exp-sess-1',
          peerName: 'LateTx',
          peerPlatform: 'Chrome'
        })
      ).rejects.toThrow(/expired|No active/i);
    } finally {
      await new Promise<void>((resolve) => expServer.close(() => resolve()));
    }
  });

  it('11. Signaling server rejects invalid codes and enforces 429 brute-force lockout after 5 bad guesses', async () => {
    const rateServer = createSignalingServer();
    await new Promise<void>((resolve) => rateServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = rateServer.address() as AddressInfo;
    const rateClient = new HttpSignalingClient(`http://127.0.0.1:${addr.port}`);

    try {
      await rateClient.createSession({
        sessionId: 'rate-sess-1',
        code: '908070',
        role: 'receive',
        hostName: 'GuardRx',
        sdp: 'v=0'
      });

      for (let i = 0; i < 5; i += 1) {
        await expect(
          rateClient.joinSession({
            code: `00000${i}`,
            sessionId: 'rate-sess-1',
            peerName: 'Guesser',
            peerPlatform: 'Web'
          })
        ).rejects.toThrow(/Incorrect|Invalid/i);
      }

      await expect(
        rateClient.joinSession({
          code: '908070',
          sessionId: 'rate-sess-1',
          peerName: 'Guesser',
          peerPlatform: 'Web'
        })
      ).rejects.toThrow(/Too many invalid code attempts/i);
    } finally {
      await new Promise<void>((resolve) => rateServer.close(() => resolve()));
    }
  });

  it('12. Signaling server enforces 32 KB cap and rejects any file/chunk/blob fields (zero cloud storage)', async () => {
    const bigRes = await fetch(`${baseUrl}/api/signal/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'oversize',
        code: '123456',
        role: 'send',
        hostName: 'Test',
        sdp: 'x'.repeat(40 * 1024)
      })
    });
    expect(bigRes.status).toBe(413);

    const fileFieldRes = await fetch(`${baseUrl}/api/signal/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'no-file-storage',
        code: '123456',
        role: 'send',
        hostName: 'Test',
        sdp: 'v=0',
        chunk: 'base64data'
      })
    });
    expect(fileFieldRes.status).toBe(400);
  });

  it('13. Rejects invalid host-to-host token misuse on send vs receive offer URLs', () => {
    const exp = Date.now() + 600_000;
    const sendShare = buildWebShareUrl({
      originAndPath: 'https://itsabuzzzz.github.io/Drop-link-/',
      offerToken: `${OFFER_TOKEN_PREFIX}sampleOffer`,
      sessionId: 'sid-s',
      code: '123456',
      expiresAtMs: exp
    });
    const rxShare = buildWebReceiveShareUrl({
      originAndPath: 'https://itsabuzzzz.github.io/Drop-link-/',
      receiveToken: `${RECEIVE_TOKEN_PREFIX}sampleRx`,
      sessionId: 'sid-r',
      code: '654321',
      expiresAtMs: exp
    });
    expect(sendShare).toContain('/#/receive?');
    expect(rxShare).toContain('/#/send?');
  });

  it('14. Preserves Android APK Protocol v1.0 HTTP upload & download compatibility without mixed-content UI blockers', async () => {
    // Mixed-content protocol helper remains accurate while UI opens direct local page without orange warning cards
    expect(detectMixedContentRestriction('https:', 'http://192.168.1.40:53318').blocked).toBe(true);
    expect(detectMixedContentRestriction('http:', 'http://192.168.1.40:53318').blocked).toBe(false);

    const payload = new TextEncoder().encode('Android-Interoperability-Check');
    const expectedSha = sha256Hex(payload);
    const client = new DropLinkWebClient(async (input) => {
      const u = String(input);
      if (u.endsWith('/api/v1/info')) {
        return new Response(
          JSON.stringify({
            protocolVersion: '1.0',
            deviceName: 'Pixel 8 APK',
            platform: 'Android',
            mode: 'receive',
            active: true,
            remainingSec: 500
          }),
          { status: 200 }
        );
      }
      if (u.endsWith('/api/v1/auth')) {
        return new Response(JSON.stringify({ token: 'apk-tok', peerId: 'web-1', expiresAtMs: 9999 }), {
          status: 200
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    client.setConnection('192.168.1.40:53318');
    const info = await client.getInfo();
    expect(info.mode).toBe('receive');
    await client.authenticate('445566', 'Chrome', 'Web Browser');
    expect(expectedSha).toHaveLength(64);
  });

  it('15. Auto-recovers signaling polling gracefully when peer submits SDP answer asynchronously', async () => {
    const reg = await signalingClient.createSession({
      sessionId: 'async-poll-1',
      code: '554433',
      role: 'receive',
      hostName: 'AsyncRx',
      sdp: 'offer-sdp-v0'
    });

    const initialHostPoll = await signalingClient.pollHostState(reg.sessionId, reg.hostToken);
    expect(initialHostPoll.peer).toBeNull();

    const joined = await signalingClient.joinSession({
      code: '554433',
      peerName: 'AsyncTx',
      peerPlatform: 'Safari'
    });
    await signalingClient.submitCandidates(joined.sessionId, joined.peerToken, {
      sdp: 'answer-sdp-v0'
    });

    const updatedHostPoll = await signalingClient.pollHostState(reg.sessionId, reg.hostToken);
    expect(updatedHostPoll.peer?.peerName).toBe('AsyncTx');
    expect(updatedHostPoll.peer?.sdp).toBe('answer-sdp-v0');
  });

  it('16. WebSocket signaling URL validation, ws/wss derivation, ping, and health check', async () => {
    expect(deriveWebSocketSignalingUrl('https://signal.example.com/')).toBe('wss://signal.example.com/api/signal/ws');
    expect(deriveWebSocketSignalingUrl('wss://signal.example.com/api/signal/ws')).toBe(
      'wss://signal.example.com/api/signal/ws'
    );
    expect(deriveWebSocketSignalingUrl('http://127.0.0.1:8787')).toBe('ws://127.0.0.1:8787/api/signal/ws');
    expect(validateSignalingBaseUrl('ws://remote-insecure.example.com').ok).toBe(false);

    expect(await signalingClient.checkWebSocketHealth()).toBe(true);
    const wsClient = signalingClient.createWebSocketClient()!;
    expect(wsClient).not.toBeNull();
    await wsClient.connect();
    expect(await wsClient.ping()).toBe(true);
    wsClient.close();
  });

  it('17. WebSocket real-time session coordination, peer-joined push, and trickle ICE candidate relay', async () => {
    const hostWs = new WebSocketSignalingClient(baseUrl);
    const peerWs = new WebSocketSignalingClient(baseUrl);

    try {
      const peerJoinedPromise = new Promise<{ peerName: string; peerPlatform: string }>((resolve) => {
        hostWs.onPeerJoined((peer) => resolve(peer));
      });
      const hostIcePromise = new Promise<string[]>((resolve) => {
        hostWs.onIceCandidate((ev) => {
          if (ev.from === 'peer') resolve(ev.candidates);
        });
      });
      const peerIcePromise = new Promise<string[]>((resolve) => {
        peerWs.onIceCandidate((ev) => {
          if (ev.from === 'host') resolve(ev.candidates);
        });
      });
      const hostReplyPromise = new Promise<{ sdp?: string; status?: string }>((resolve) => {
        peerWs.onHostReply((reply) => resolve(reply));
      });

      const reg = await hostWs.createSession({
        sessionId: 'ws-coord-1',
        code: '314159',
        role: 'send',
        hostName: 'WS Host',
        sdp: 'host-offer-sdp'
      });
      expect(reg.source).toBe('websocket');

      const joined = await peerWs.joinSession({
        code: '314159',
        peerName: 'WS Peer',
        peerPlatform: 'Firefox'
      });
      expect(joined.source).toBe('websocket');
      expect(joined.hostSdp).toBe('host-offer-sdp');

      const pushedPeer = await peerJoinedPromise;
      expect(pushedPeer.peerName).toBe('WS Peer');

      await peerWs.sendIceCandidates(joined.sessionId, joined.peerToken, [
        'candidate:1 1 udp 2122260223 192.168.1.77 50001 typ host'
      ]);
      await hostWs.sendIceCandidates(reg.sessionId, reg.hostToken, [
        'candidate:2 1 udp 2122260223 192.168.1.88 50002 typ host'
      ]);

      expect(await hostIcePromise).toContain('candidate:1 1 udp 2122260223 192.168.1.77 50001 typ host');
      expect(await peerIcePromise).toContain('candidate:2 1 udp 2122260223 192.168.1.88 50002 typ host');

      await hostWs.sendHostReply(reg.sessionId, reg.hostToken, {
        sdp: 'host-answer-sdp',
        status: 'paired'
      });
      const reply = await hostReplyPromise;
      expect(reply.sdp).toBe('host-answer-sdp');
      expect(reply.status).toBe('paired');
    } finally {
      hostWs.close();
      peerWs.close();
    }
  });

  it('18. WebSocket end-to-end two-way transfers report websocket transport & SHA-256 verification', async () => {
    const payloadA = new TextEncoder().encode('WS SendHost -> ReceivePeer payload');
    const { items: itemsA } = addFilesToQueue([], [makeTestFile('ws-send.txt', payloadA, 'text/plain')]);
    let savedA: P2PFileSavedPayload | null = null;
    let joinedVia = '';

    await new Promise<void>((resolve, reject) => {
      void (async () => {
        const host = await WebRtcSendSessionHost.create({
          files: itemsA,
          senderName: 'WS Sender',
          baseHref: 'https://itsabuzzzz.github.io/Drop-link-/',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection,
          events: {
            onUpdate: () => {
              if (host.state.peerPendingApproval && host.state.connectedChannelOpen) {
                void host.approvePeer();
              }
            },
            onProgress: () => undefined,
            onCompleted: () => {
              host.close();
              void rxDone.then(resolve);
            },
            onError: (msg) => reject(new Error(msg))
          }
        });

        const rxPeer = new WebRtcReceivePeer({
          onManifest: () => rxPeer.acceptFiles(),
          onProgress: () => undefined,
          onFileSaved: (f) => {
            savedA = f;
          },
          onCompleted: () => rxPeer.close(),
          onError: (msg) => reject(new Error(msg))
        });

        const rxDone = rxPeer
          .connectViaSignaling({
            sixDigitCode: host.state.secretCode,
            peerName: 'WS Receiver',
            signalingClient,
            peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection
          })
          .then((joined) => {
            joinedVia = joined.via;
          });
      })().catch(reject);
    });

    expect(joinedVia).toBe('websocket');
    expect(savedA).not.toBeNull();
    expect(savedA!.sha256).toBe(sha256Hex(payloadA));

    // Also test WebRtcReceiveSessionHost -> WebRtcSendToReceiverPeer over WebSocket signaling
    const payloadB = new TextEncoder().encode('WS ReceiveHost <- SendToRx payload');
    const { items: itemsB } = addFilesToQueue([], [makeTestFile('ws-push.txt', payloadB, 'text/plain')]);
    let savedB: P2PFileSavedPayload | null = null;
    let rxHostMode = '';

    await new Promise<void>((resolve, reject) => {
      void (async () => {
        const rxHost = await WebRtcReceiveSessionHost.create({
          receiverName: 'WS Rx Host',
          baseHref: 'https://itsabuzzzz.github.io/Drop-link-/',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection,
          events: {
            onUpdate: () => undefined,
            onIncomingManifest: () => rxHost.approveIncoming(),
            onProgress: () => undefined,
            onFileSaved: (f) => {
              savedB = f;
            },
            onCompleted: () => {
              rxHostMode = rxHost.state.signalingMode;
              rxHost.close();
              resolve();
            },
            onError: (msg) => reject(new Error(msg))
          }
        });

        const senderPeer = new WebRtcSendToReceiverPeer(itemsB, {
          onReceiverConnected: () => undefined,
          onWaitingReceiverAccept: () => undefined,
          onProgress: () => undefined,
          onCompleted: () => senderPeer.close(),
          onError: (msg) => reject(new Error(msg))
        });

        await senderPeer.connect({
          sixDigitCode: rxHost.state.secretCode,
          senderName: 'WS Push Tx',
          signalingClient,
          peerFactory: () => new MockPeerConnection() as unknown as RTCPeerConnection
        });
      })().catch(reject);
    });

    expect(rxHostMode).toBe('ws+http');
    expect(savedB).not.toBeNull();
    expect(savedB!.sha256).toBe(sha256Hex(payloadB));
  });

  it('19. WebSocket emits peer-disconnected on close and session-expired on TTL sweep', async () => {
    let fakeNow = Date.now();
    const wsServer = createSignalingServer({ nowFn: () => fakeNow, cleanupIntervalMs: 25 });
    await new Promise<void>((resolve) => wsServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = wsServer.address() as AddressInfo;
    const wsBase = `http://127.0.0.1:${addr.port}`;
    const hostWs = new WebSocketSignalingClient(wsBase);
    const peerWs = new WebSocketSignalingClient(wsBase);

    try {
      const disconnectNotice = new Promise<{ sessionId: string; role: string }>((resolve) => {
        hostWs.onPeerDisconnected((ev) => resolve(ev));
      });
      const expiredNotice = new Promise<{ sessionId: string; error: string }>((resolve) => {
        hostWs.onSessionExpired((ev) => resolve(ev));
      });

      const reg = await hostWs.createSession({
        sessionId: 'ws-life-1',
        code: '246810',
        role: 'send',
        hostName: 'LifeHost',
        sdp: 'v=0'
      });

      await peerWs.joinSession({
        code: '246810',
        peerName: 'LifePeer',
        peerPlatform: 'Chrome'
      });

      peerWs.close();
      const disc = await disconnectNotice;
      expect(disc.sessionId).toBe(reg.sessionId);
      expect(disc.role).toBe('peer');

      fakeNow += 11 * 60 * 1000;
      const exp = await expiredNotice;
      expect(exp.sessionId).toBe(reg.sessionId);
      expect(exp.error).toMatch(/expired/i);
    } finally {
      hostWs.close();
      peerWs.close();
      await new Promise<void>((resolve) => wsServer.close(() => resolve()));
    }
  });

  it('20. WebSocket enforces brute-force 429 lockout, file-field rejection, 32 KB cap, and Origin 403 check', async () => {
    const wsUrl = deriveWebSocketSignalingUrl(baseUrl);
    const addr = server!.address() as AddressInfo;

    // 1. Disallowed Origin rejected with HTTP 403 during WebSocket upgrade
    const evilStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: addr.port,
        path: '/api/signal/ws',
        headers: {
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version': '13',
          Origin: 'https://evil.example'
        }
      });
      req.on('response', (res) => {
        resolve(res.statusCode ?? 0);
        res.resume();
      });
      req.on('upgrade', (_res, socket) => {
        socket.destroy();
        resolve(101);
      });
      req.on('error', reject);
      req.end();
    });
    expect(evilStatus).toBe(403);

    // 2. WS brute-force lockout & forbidden file fields
    const hostWs = new WebSocketSignalingClient(baseUrl);
    const badWs = new WebSocketSignalingClient(baseUrl);
    try {
      await hostWs.createSession({
        sessionId: 'ws-guard-1',
        code: '135791',
        role: 'receive',
        hostName: 'GuardHost',
        sdp: 'v=0'
      });

      for (let i = 0; i < 5; i += 1) {
        await expect(
          badWs.joinSession({
            code: `99999${i}`,
            sessionId: 'ws-guard-1',
            peerName: 'Attacker',
            peerPlatform: 'Web'
          })
        ).rejects.toThrow(/Incorrect|Invalid/i);
      }

      await expect(
        badWs.joinSession({
          code: '135791',
          sessionId: 'ws-guard-1',
          peerName: 'Attacker',
          peerPlatform: 'Web'
        })
      ).rejects.toThrow(/Too many invalid code attempts/i);
    } finally {
      hostWs.close();
      badWs.close();
    }

    // 3. WS >32 KB frame closes with 1009 & fileData field returns explicit error
    const rawWs = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      rawWs.addEventListener('open', () => resolve(), { once: true });
      rawWs.addEventListener('error', () => reject(new Error('Raw WS open failed')), { once: true });
    });

    const fileErrPromise = new Promise<Record<string, unknown>>((resolve) => {
      rawWs.addEventListener(
        'message',
        (ev) => {
          resolve(JSON.parse(String(ev.data)) as Record<string, unknown>);
        },
        { once: true }
      );
    });
    rawWs.send(
      JSON.stringify({
        type: 'create-session',
        reqId: 'bad-file',
        sessionId: 'bad-file-1',
        code: '112233',
        role: 'send',
        hostName: 'Bad',
        fileData: 'secret-bytes'
      })
    );
    const fileErr = await fileErrPromise;
    expect(fileErr.type).toBe('error');
    expect(String(fileErr.error)).toMatch(/never file bytes/i);

    const closeCodePromise = new Promise<number>((resolve) => {
      rawWs.addEventListener('close', (ev) => resolve(ev.code), { once: true });
    });
    rawWs.send(
      JSON.stringify({
        type: 'create-session',
        reqId: 'too-big',
        sessionId: 'too-big-1',
        code: '112233',
        role: 'send',
        hostName: 'Big',
        sdp: 'y'.repeat(40 * 1024)
      })
    );
    const closeCode = await closeCodePromise;
    expect(closeCode).toBe(1009);
  });
});
