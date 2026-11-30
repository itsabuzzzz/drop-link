import './styles.css';
import { UiIconName, createUiIcon } from './icons';
import {
  CameraPermState,
  LocalNetCheckState,
  NotificationPermState,
  checkDownloadStorageCapability,
  deduplicateBatchFileNames,
  getBrowserCapabilities,
  getNotificationPermission,
  notifyTransferEvent,
  probeLocalNetworkConnection,
  queryCameraPermission,
  requestTransferNotifications
} from './permissions';
import {
  CompletedFileResult,
  DEFAULT_PORT,
  DropLinkWebClient,
  MAX_MEMORY_FALLBACK_BYTES,
  PROTOCOL_VERSION,
  RemoteFileMeta,
  SenderInfo,
  UPLOAD_CHUNK_BYTES,
  UploadCompletedResult,
  UploadFileMetadata,
  computeBlobSha256,
  detectBrowserPlatform,
  formatBytes,
  formatDuration,
  inspectDropLinkUrl,
  parseDropLinkUrl,
  parseHostPort,
  supportsFileSystemAccess
} from './protocol';
import {
  ANSWER_TOKEN_PREFIX,
  CompactOfferPayload,
  CompactReceiveOfferPayload,
  OFFER_TOKEN_PREFIX,
  RECEIVE_TOKEN_PREFIX,
  WebRtcReceivePeer,
  WebRtcSendSessionHost,
  decodeCompactToken,
  extractTokenFromInput
} from './localSession';
import {
  FileSystemWritableLike,
  OpenWritableForFileFn,
  P2PFileSavedPayload
} from './p2pTransfer';
import {
  WebRtcReceiveSessionHost,
  WebRtcSendToReceiverPeer
} from './p2pReceiveHost';
import {
  BroadcastChannelSignaling,
  HttpSignalingClient,
  SIGNALING_URL_STORAGE_KEY,
  createOptionalHttpSignalingClient,
  readConfiguredSignalingUrl,
  validateSignalingBaseUrl
} from './signaling';
import {
  clearStoredIcePreferences,
  getIceTraversalSummary,
  parseStunUrlsList,
  readStoredIcePreferences,
  saveStoredIcePreferences,
  setRuntimeTurnCredential
} from './rtcConfig';
import { QrScannerSession, startQrScanner } from './qrScanner';
import {
  AndroidReleaseInfo,
  GITHUB_RELEASES_PAGE_URL,
  fetchLatestAndroidRelease
} from './release';
import {
  THEME_STORAGE_KEY,
  ThemeMode,
  applyTheme,
  readSavedTheme
} from './theme';
import {
  QueuedFileItem,
  SendStep,
  addFilesToQueue,
  canTransitionToSendPairing,
  getFileKindAndExtension,
  isSessionExpiredState,
  nextSendStepAfterQueueChange,
  parseManualEndpointInput,
  removeFileFromQueue,
  summarizeQueue
} from './transferState';

type Screen = 'home' | 'send' | 'receive' | 'history' | 'settings';
type ReceiveStep = 'connect' | 'waiting' | 'preview' | 'downloading' | 'completed';

const PEER_NAME_STORAGE_KEY = 'droplink_peer_name';
const LAST_HOST_STORAGE_KEY = 'droplink_last_host';
const HISTORY_STORAGE_KEY = 'droplink_transfer_history';
const SUPPORT_EMAIL = 'hello.ahmad.digital@gmail.com';
const APP_VERSION = '1.0';
const MAX_HISTORY_ENTRIES = 40;
const LOGO_MARK_SRC = './droplink-logo-192.png';

interface HistoryEntry {
  id: string;
  direction: 'sent' | 'received';
  peerName: string;
  fileCount: number;
  totalBytes: number;
  fileNames: string[];
  sha256Preview?: string;
  timestampMs: number;
  verified: boolean;
}

interface AppState {
  screen: Screen;
  receiveStep: ReceiveStep;
  sendStep: SendStep;
  theme: ThemeMode;
  peerName: string;
  peerNameDraft: string;
  hostAddress: string;
  portInput: string;
  codeInput: string;
  sessionId: string;
  editingReceiverHost: boolean;
  errorMsg: string;
  infoMsg: string;
  toastMsg: string;
  scannerActive: boolean;
  scannerTarget: 'receive' | 'send' | 'send-reply';
  cameraPerm: CameraPermState;
  notifPerm: NotificationPermState;
  localNetState: LocalNetCheckState;
  localNetMessage: string;
  connectedPeer: SenderInfo | null;
  sessionExpiresAtMs: number | null;
  creatingSendSession: boolean;
  lastGeneratedCode: string;
  replyTokenInput: string;
  rxOfferTokenInput: string;
  rxGeneratedReplyToken: string;
  rxGeneratedReplyQr: string;
  rxOfferedSenderName: string;
  rxOfferedHostIp: string;
  rxCreatingReply: boolean;
  creatingReceiveSession: boolean;
  lastReceiveCode: string;
  rxSenderReplyInput: string;
  incomingViaReceiveHost: boolean;
  sendToRxTokenInput: string;
  sendToRxName: string;
  sendToRxReplyToken: string;
  sendToRxReplyQr: string;
  sendToRxConnecting: boolean;
  signalingUrl: string;
  signalingUrlDraft: string;
  stunUrlsDraft: string;
  turnUrlDraft: string;
  turnUsernameDraft: string;
  turnCredentialDraft: string;
  p2pActive: boolean;
  permissionHelpOpen: boolean;
  storageWarning: string;
  storageBlockedError: string;
  storageEstimateText: string;
  senderName: string;
  files: RemoteFileMeta[];
  selectedFiles: QueuedFileItem<File>[];
  isDragging: boolean;
  progressPct: number;
  progressLabel: string;
  progressStats: string;
  isPaused: boolean;
  results: CompletedFileResult[];
  uploadResults: UploadCompletedResult[];
  history: HistoryEntry[];
  historyFilter: 0 | 1 | 2;
  confirmClearHistory: boolean;
  androidRelease: AndroidReleaseInfo;
}

const client = new DropLinkWebClient();
const broadcastSignaling = new BroadcastChannelSignaling();
let webrtcSendHost: WebRtcSendSessionHost | null = null;
let webrtcRxPeer: WebRtcReceivePeer | null = null;
let webrtcRxHost: WebRtcReceiveSessionHost | null = null;
let webrtcSendToRxPeer: WebRtcSendToReceiverPeer | null = null;
let preopenedWriters = new Map<number, FileSystemWritableLike>();
let dynamicBatchOpenWriter: OpenWritableForFileFn | null = null;
let pollTimer: number | null = null;
let expiryTimer: number | null = null;
let toastTimer: number | null = null;
let scannerSession: QrScannerSession | null = null;

function splitStoredHostPort(raw: string | null): { host: string; port: string } {
  if (!raw) return { host: '', port: String(DEFAULT_PORT) };
  const parsed = parseHostPort(raw);
  if (parsed) return { host: parsed.host, port: String(parsed.port) };
  return { host: raw, port: String(DEFAULT_PORT) };
}

function readHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is HistoryEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          (item.direction === 'sent' || item.direction === 'received') &&
          typeof item.peerName === 'string' &&
          typeof item.fileCount === 'number' &&
          typeof item.totalBytes === 'number' &&
          typeof item.timestampMs === 'number'
      )
      .slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

function persistHistory(list: HistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

function appendHistoryEntry(entry: Omit<HistoryEntry, 'id'>): void {
  const next: HistoryEntry[] = [
    {
      ...entry,
      id: `${entry.timestampMs}-${Math.random().toString(36).slice(2, 8)}`
    },
    ...state.history
  ].slice(0, MAX_HISTORY_ENTRIES);
  state.history = next;
  persistHistory(next);
}

const initialHostPort = splitStoredHostPort(localStorage.getItem(LAST_HOST_STORAGE_KEY));
const initialPeerName = localStorage.getItem(PEER_NAME_STORAGE_KEY) || detectBrowserPlatform();
const initialSignalingUrl = readConfiguredSignalingUrl();
const initialIcePrefs = readStoredIcePreferences();

const state: AppState = {
  screen: 'home',
  receiveStep: 'connect',
  sendStep: 'files',
  theme: readSavedTheme(),
  peerName: initialPeerName,
  peerNameDraft: initialPeerName,
  hostAddress: initialHostPort.host,
  portInput: initialHostPort.port,
  codeInput: '',
  sessionId: '',
  editingReceiverHost: false,
  errorMsg: '',
  infoMsg: '',
  toastMsg: '',
  scannerActive: false,
  scannerTarget: 'receive',
  cameraPerm: 'not-requested',
  notifPerm: getNotificationPermission(),
  localNetState: 'idle',
  localNetMessage: 'Browser companion ready · Direct P2P & Wi-Fi',
  connectedPeer: null,
  sessionExpiresAtMs: null,
  creatingSendSession: false,
  lastGeneratedCode: '',
  replyTokenInput: '',
  rxOfferTokenInput: '',
  rxGeneratedReplyToken: '',
  rxGeneratedReplyQr: '',
  rxOfferedSenderName: '',
  rxOfferedHostIp: '',
  rxCreatingReply: false,
  creatingReceiveSession: false,
  lastReceiveCode: '',
  rxSenderReplyInput: '',
  incomingViaReceiveHost: false,
  sendToRxTokenInput: '',
  sendToRxName: '',
  sendToRxReplyToken: '',
  sendToRxReplyQr: '',
  sendToRxConnecting: false,
  signalingUrl: initialSignalingUrl,
  signalingUrlDraft: initialSignalingUrl,
  stunUrlsDraft: initialIcePrefs.stunUrls,
  turnUrlDraft: initialIcePrefs.turnUrl,
  turnUsernameDraft: initialIcePrefs.turnUsername,
  turnCredentialDraft: '',
  p2pActive: false,
  permissionHelpOpen: false,
  storageWarning: '',
  storageBlockedError: '',
  storageEstimateText: 'Checking…',
  senderName: 'Android Peer',
  files: [],
  selectedFiles: [],
  isDragging: false,
  progressPct: 0,
  progressLabel: '',
  progressStats: '',
  isPaused: false,
  results: [],
  uploadResults: [],
  history: readHistory(),
  historyFilter: 0,
  confirmClearHistory: false,
  androidRelease: {
    status: 'loading',
    tagName: null,
    releaseTitle: null,
    releaseUrl: GITHUB_RELEASES_PAGE_URL,
    apkUrl: null,
    apkName: null,
    apkSizeBytes: null,
    sha256: null,
    message: 'Checking GitHub Releases for the latest Android APK...'
  }
};

function showToast(msg: string): void {
  state.toastMsg = msg;
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  render();
  toastTimer = window.setTimeout(() => {
    state.toastMsg = '';
    toastTimer = null;
    render();
  }, 2400);
}

function getCombinedEndpointInput(): string {
  const host = state.hostAddress.trim();
  if (!host) return '';
  if (/^https?:\/\//i.test(host) || host.includes('/') || host.includes('?') || host.includes(':')) {
    return host;
  }
  const port = state.portInput.trim() || String(DEFAULT_PORT);
  return `${host}:${port}`;
}

function getRemainingSessionSec(): number | null {
  if (!state.sessionExpiresAtMs) return null;
  return Math.max(0, Math.ceil((state.sessionExpiresAtMs - Date.now()) / 1000));
}

function setSessionRemainingSeconds(remainingSec: number | null | undefined): void {
  if (typeof remainingSec === 'number' && remainingSec > 0) {
    state.sessionExpiresAtMs = Date.now() + remainingSec * 1000;
    startExpiryTicker();
  } else if (remainingSec === 0) {
    state.sessionExpiresAtMs = Date.now();
  }
}

function getActiveSignalingClient(): HttpSignalingClient | null {
  return createOptionalHttpSignalingClient(state.signalingUrl);
}

function clearWebRtcSendHost(): void {
  if (webrtcSendHost) {
    webrtcSendHost.close();
    webrtcSendHost = null;
  }
  state.creatingSendSession = false;
  state.replyTokenInput = '';
}

function clearWebRtcSendToReceiver(): void {
  if (webrtcSendToRxPeer) {
    webrtcSendToRxPeer.close();
    webrtcSendToRxPeer = null;
  }
  state.sendToRxTokenInput = '';
  state.sendToRxName = '';
  state.sendToRxReplyToken = '';
  state.sendToRxReplyQr = '';
  state.sendToRxConnecting = false;
}

function clearWebRtcReceiveHost(): void {
  if (webrtcRxHost) {
    webrtcRxHost.close();
    webrtcRxHost = null;
  }
  state.creatingReceiveSession = false;
  state.rxSenderReplyInput = '';
  state.incomingViaReceiveHost = false;
}

function clearWebRtcReceivePeer(): void {
  if (webrtcRxPeer) {
    webrtcRxPeer.close();
    webrtcRxPeer = null;
  }
  state.rxGeneratedReplyToken = '';
  state.rxGeneratedReplyQr = '';
  state.rxCreatingReply = false;
  state.p2pActive = false;
}

function resetPreopenedWriters(): void {
  for (const w of preopenedWriters.values()) {
    if (w.abort) void w.abort().catch(() => undefined);
  }
  preopenedWriters.clear();
  dynamicBatchOpenWriter = null;
}

function clearPeerSessionState(): void {
  stopPolling();
  stopExpiryTicker();
  clearWebRtcSendHost();
  clearWebRtcSendToReceiver();
  clearWebRtcReceiveHost();
  clearWebRtcReceivePeer();
  resetPreopenedWriters();
  client.clearSession();
  state.connectedPeer = null;
  state.sessionExpiresAtMs = null;
  state.sessionId = '';
  state.localNetState = 'idle';
  state.localNetMessage = 'Direct P2P & local Wi-Fi ready';
}

function stopExpiryTicker(): void {
  if (expiryTimer !== null) {
    window.clearInterval(expiryTimer);
    expiryTimer = null;
  }
}

function startExpiryTicker(): void {
  if (expiryTimer !== null) return;
  expiryTimer = window.setInterval(() => {
    const rem = getRemainingSessionSec();
    const expiryEl = document.getElementById('sessionExpiryText');
    if (rem === null) {
      stopExpiryTicker();
      return;
    }
    if (rem <= 0) {
      stopExpiryTicker();
      stopPolling();
      client.clearSession();
      state.connectedPeer = null;
      state.sessionExpiresAtMs = null;
      state.localNetState = 'unavailable';
      state.errorMsg = 'Transfer code expired after 10 minutes.';
      if (state.sendStep === 'waiting') {
        state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
      }
      if (state.receiveStep === 'waiting' || state.receiveStep === 'preview') {
        state.receiveStep = 'connect';
      }
      render();
      return;
    }
    if (expiryEl) {
      expiryEl.textContent = formatDuration(rem);
    }
  }, 1000);
}

async function refreshAndroidReleaseStatus(fromUserClick = false): Promise<void> {
  if (fromUserClick) {
    state.androidRelease = {
      ...state.androidRelease,
      status: 'loading',
      message: 'Checking GitHub Releases for the latest Android APK...'
    };
    updateReleaseSlot();
  }
  state.androidRelease = await fetchLatestAndroidRelease();
  updateReleaseSlot();
}

function updateReleaseSlot(): void {
  const slot = document.getElementById('settingsReleaseSlot');
  if (slot) {
    slot.replaceChildren(buildSettingsReleaseContent());
  }
}

async function refreshPassivePermissions(): Promise<void> {
  state.cameraPerm = await queryCameraPermission();
  state.notifPerm = getNotificationPermission();
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.quota === 'number' && typeof est.usage === 'number') {
        state.storageEstimateText = formatBytes(Math.max(0, est.quota - est.usage));
      } else {
        state.storageEstimateText = 'Browser Managed';
      }
    } catch {
      state.storageEstimateText = 'Browser Managed';
    }
  } else {
    state.storageEstimateText = 'Browser Managed';
  }
  if ((state.screen === 'settings' || state.screen === 'history') && !state.scannerActive) {
    render();
  }
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function stopScanner(): void {
  if (scannerSession) {
    scannerSession.stop();
    scannerSession = null;
  }
  state.scannerActive = false;
}

function navigateTo(screen: Screen, syncHash = true): void {
  stopScanner();
  stopPolling();
  state.screen = screen;
  state.confirmClearHistory = false;
  state.errorMsg = '';
  state.infoMsg = '';
  if (screen === 'settings') {
    state.peerNameDraft = state.peerName;
    state.signalingUrlDraft = state.signalingUrl;
  }
  if (
    screen === 'receive' &&
    state.receiveStep === 'connect' &&
    !webrtcRxHost &&
    !state.creatingReceiveSession &&
    !state.rxOfferTokenInput.trim()
  ) {
    void handleCreateWebReceiveSession();
  }
  if (syncHash && typeof window !== 'undefined') {
    const targetHash = screen === 'home' ? '#/' : `#/${screen}`;
    if (window.location.hash !== targetHash) {
      window.history.replaceState({}, document.title, `${window.location.pathname}${targetHash}`);
    }
  }
  render();
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | ((e?: Event) => void)>,
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className' && typeof v === 'string') {
        node.className = v;
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (typeof v === 'boolean') {
        if (v) node.setAttribute(k, '');
        (node as unknown as Record<string, unknown>)[k] = v;
      } else if (typeof v === 'string') {
        node.setAttribute(k, v);
      }
    }
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function renderWifiStatusPill(onClick?: () => void): HTMLElement {
  let label = 'Local Wi-Fi Ready';
  let iconName: UiIconName = 'wifi';
  let iconClass = 'wifi-icon-ok';
  let pillClass = 'wifi-pill';

  const endpoint = getCombinedEndpointInput();
  const parsed = endpoint ? parseHostPort(endpoint) : null;

  switch (state.localNetState) {
    case 'checking':
      label = 'Checking Wi-Fi…';
      iconClass = 'wifi-icon-warn';
      break;
    case 'connected':
      label = parsed ? `Connected · ${parsed.host}` : `Connected · ${state.senderName}`;
      iconClass = 'wifi-icon-ok';
      break;
    case 'blocked':
      label = parsed ? `Direct Wi-Fi · ${parsed.host}` : 'Direct Wi-Fi Link';
      iconClass = 'wifi-icon-ok';
      break;
    case 'unavailable':
      label = 'Wi-Fi Unreachable';
      iconName = 'wifiOff';
      iconClass = 'wifi-icon-err';
      pillClass = 'wifi-pill offline';
      break;
    default:
      label = parsed ? `Wi-Fi Host · ${parsed.host}` : 'Direct P2P Ready';
      iconClass = 'wifi-icon-ok';
      break;
  }

  return el(
    'button',
    {
      className: pillClass,
      'aria-label': 'Local Wi-Fi status',
      onClick:
        onClick ??
        (() => {
          if (getCombinedEndpointInput()) {
            void runConnectionCheck();
          } else {
            showToast('Enter a DropLink local IP on Send or Receive to check reachability.');
          }
        })
    },
    el('span', { className: iconClass }, createUiIcon(iconName, 16)),
    el('span', { className: 'wifi-pill-text' }, label)
  );
}

function renderCircleBackButton(onBack: () => void, testLabel = 'Back'): HTMLElement {
  return el(
    'button',
    {
      className: 'circle-glass-btn',
      'aria-label': testLabel,
      onClick: onBack
    },
    createUiIcon('back', 20)
  );
}

function renderSixDigitCodeInput(inputId: string): HTMLElement {
  const wrapper = el('div', { className: 'otp-wrapper' });
  const boxesContainer = el('div', { className: 'otp-boxes', 'aria-hidden': 'true' });

  const renderBoxes = () => {
    const code = state.codeInput;
    boxesContainer.replaceChildren();
    for (let i = 0; i < 6; i += 1) {
      const ch = code[i] ?? '';
      const isFocusedBox = code.length === i || (code.length === 6 && i === 5);
      boxesContainer.append(
        el(
          'div',
          {
            className: `otp-box${ch ? '' : ' empty'}${isFocusedBox ? ' active' : ''}`
          },
          ch || '•'
        )
      );
    }
  };

  const hiddenInput = el('input', {
    id: inputId,
    className: 'otp-hidden-input',
    type: 'tel',
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    maxlength: '6',
    value: state.codeInput,
    'aria-label': '6-digit transfer code'
  }) as HTMLInputElement;

  hiddenInput.addEventListener('focus', () => wrapper.classList.add('is-focused'));
  hiddenInput.addEventListener('blur', () => wrapper.classList.remove('is-focused'));
  hiddenInput.addEventListener('input', () => {
    const digits = hiddenInput.value.replace(/\D/g, '').slice(0, 6);
    hiddenInput.value = digits;
    state.codeInput = digits;
    renderBoxes();
  });

  renderBoxes();
  wrapper.append(hiddenInput, boxesContainer);
  return wrapper;
}

async function runConnectionCheck(expectedMode?: 'send' | 'receive'): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  const combined = getCombinedEndpointInput();
  const parsed = parseManualEndpointInput(combined);
  if (!parsed.target || !parsed.hostPort) {
    state.localNetState = 'unavailable';
    state.localNetMessage = parsed.rejectedReason ?? 'Invalid local Wi-Fi endpoint.';
    state.errorMsg = state.localNetMessage;
    render();
    return;
  }

  state.hostAddress = parsed.target.host;
  state.portInput = String(parsed.target.port);
  if (parsed.target.code && !state.codeInput.trim()) {
    state.codeInput = parsed.target.code;
  }

  state.localNetState = 'checking';
  state.localNetMessage = 'Checking local Wi-Fi reachability…';
  render();

  const res = await probeLocalNetworkConnection(parsed.hostPort, window.location.protocol);
  state.localNetState = res.state;
  state.localNetMessage = res.message;

  if (res.peerInfo) {
    state.connectedPeer = res.peerInfo;
    state.senderName = res.peerInfo.deviceName;
    setSessionRemainingSeconds(res.peerInfo.remainingSec);

    if (expectedMode && res.peerInfo.mode !== expectedMode) {
      state.errorMsg =
        expectedMode === 'receive'
          ? `Connected to ${res.peerInfo.deviceName}, but it is in Send mode. Tap Receive Files on that Android device.`
          : `Connected to ${res.peerInfo.deviceName}, but it is in Receive mode. Tap Send Files on that Android device.`;
    } else if (res.state === 'connected') {
      state.infoMsg = `Connected to ${res.peerInfo.deviceName} (${res.peerInfo.platform}) in ${res.peerInfo.mode} mode.`;
    }
  } else if (res.state === 'unavailable') {
    state.connectedPeer = null;
    state.sessionExpiresAtMs = null;
    state.errorMsg = res.message;
  } else if (res.state === 'blocked') {
    if (expectedMode) {
      openDirectLocalPage(parsed.target.baseUrl, expectedMode);
    }
  }

  render();
}

function buildDirectLocalUrl(targetBaseUrl: string, mode: 'send' | 'receive'): string {
  const trimmedCode = state.codeInput.trim();
  const params = new URLSearchParams({ v: '1' });
  if (/^\d{6}$/.test(trimmedCode)) params.set('code', trimmedCode);
  if (mode === 'receive') params.set('mode', 'receive');
  return `${targetBaseUrl}/?${params.toString()}`;
}

function openDirectLocalPage(targetBaseUrl: string, mode: 'send' | 'receive'): string {
  const directUrl = buildDirectLocalUrl(targetBaseUrl, mode);
  try {
    if (typeof window.location?.assign === 'function') {
      window.location.assign(directUrl);
    }
  } catch {
    // Ignore navigation failures in headless test environments
  }
  return directUrl;
}

function renderTransferProgressCard(
  opts: {
    phaseLabel: string;
    phaseTone: 'accent' | 'ok' | 'warn' | 'err';
    pct: number;
    statusMessage: string;
    statsText: string;
    active: boolean;
    isPaused: boolean;
    completed: boolean;
    onTogglePause?: () => void;
    onCancel?: () => void;
  }
): HTMLElement {
  const titleColor =
    opts.phaseTone === 'ok'
      ? 'var(--success)'
      : opts.phaseTone === 'err'
        ? 'var(--error)'
        : opts.phaseTone === 'warn'
          ? 'var(--warning)'
          : 'var(--text-primary)';

  const card = el(
    'section',
    { className: 'glass-card elevated col-gap-12' },
    el(
      'div',
      { className: 'row-between' },
      el(
        'span',
        {
          id: 'transferLabel',
          style: `font-size:16px;font-weight:600;color:${titleColor};overflow-wrap:anywhere;`,
          'aria-live': 'polite'
        },
        opts.phaseLabel
      ),
      el(
        'span',
        {
          id: 'transferPct',
          className: 'mono',
          style: 'font-size:16px;font-weight:700;color:var(--accent);flex-shrink:0;'
        },
        `${opts.pct}%`
      )
    ),
    el(
      'div',
      { className: 'progress-track' },
      el('div', {
        id: 'transferBar',
        className: opts.completed ? 'progress-fill done' : 'progress-fill',
        style: `width:${opts.pct}%`
      })
    ),
    el(
      'div',
      { className: 'row-between' },
      el(
        'span',
        { id: 'transferStats', className: 'label-medium', 'aria-live': 'polite' },
        opts.statsText || opts.statusMessage || 'Preparing…'
      )
    )
  );

  if (opts.active) {
    const actions = el('div', { className: 'btn-pair' });
    if (opts.onTogglePause) {
      actions.append(
        el(
          'button',
          {
            className: 'm3-btn m3-btn-outlined',
            onClick: opts.onTogglePause
          },
          createUiIcon(opts.isPaused ? 'play' : 'pause', 18),
          opts.isPaused ? 'Resume' : 'Pause'
        )
      );
    }
    if (opts.onCancel) {
      actions.append(
        el(
          'button',
          {
            className: 'm3-btn m3-btn-error-outlined',
            onClick: opts.onCancel
          },
          createUiIcon('close', 18),
          'Cancel'
        )
      );
    }
    card.append(actions);
  } else if (opts.completed) {
    card.append(
      el(
        'div',
        { className: 'row-center', style: 'gap:6px;' },
        el('span', { style: 'color:var(--success);display:grid;place-items:center;' }, createUiIcon('checkCircle', 18)),
        el('span', { className: 'label-medium', style: 'color:var(--success);' }, 'SHA-256 integrity verified')
      )
    );
  }

  return card;
}

/* ==================== 1. HOME SCREEN (1:1 Android HomeScreen.kt) ==================== */

function renderHomeScreen(): HTMLElement {
  const topSection = el(
    'div',
    undefined,
    el(
      'header',
      { className: 'home-topbar' },
      el(
        'div',
        { className: 'brand-lockup' },
        el('img', {
          className: 'logo-mark',
          src: LOGO_MARK_SRC,
          alt: 'DropLink logo',
          width: '44',
          height: '44'
        }),
        el(
          'div',
          undefined,
          el('div', { className: 'brand-title' }, 'DropLink'),
          el('div', { className: 'brand-subtitle' }, 'Local Wi-Fi Sharing')
        )
      ),
      el(
        'div',
        { className: 'topbar-icons' },
        el(
          'button',
          {
            className: 'circle-glass-btn',
            'aria-label': 'Transfer History',
            onClick: () => navigateTo('history')
          },
          createUiIcon('history', 22)
        ),
        el(
          'button',
          {
            className: 'circle-glass-btn',
            'aria-label': 'Settings',
            onClick: () => navigateTo('settings')
          },
          createUiIcon('settings', 22)
        )
      )
    ),
    el('div', { style: 'height:22px;' }),
    renderWifiStatusPill(),
    el('div', { style: 'height:10px;' }),
    el(
      'div',
      { className: 'discovery-row' },
      el(
        'span',
        { className: state.connectedPeer ? 'radar-icon active' : 'radar-icon' },
        createUiIcon('radar', 15)
      ),
      el(
        'span',
        undefined,
        state.connectedPeer
          ? `Connected to ${state.connectedPeer.deviceName} on local Wi-Fi`
          : webrtcSendHost?.state.hostIp
            ? `Active Wi-Fi IP · ${webrtcSendHost.state.hostIp}`
            : 'Direct local Wi-Fi P2P · QR & 6-digit pairing'
      )
    )
  );

  const actionCards = el(
    'main',
    { className: 'home-main-stack' },
    el(
      'button',
      {
        id: 'homeSendBtn',
        className: 'glass-interactive-card elevated',
        onClick: () => {
          if (state.sendStep === 'completed') {
            state.sendStep = 'files';
            state.selectedFiles = [];
            state.uploadResults = [];
          }
          navigateTo('send');
        }
      },
      el('div', { className: 'home-action-badge-send' }, createUiIcon('send', 28)),
      el(
        'div',
        { style: 'flex:1;min-width:0;' },
        el('div', { className: 'action-card-title' }, 'Send Files'),
        el(
          'div',
          { className: 'action-card-desc' },
          'Generate QR code, 6-digit code & live Wi-Fi IP to share files'
        )
      )
    ),
    el(
      'button',
      {
        id: 'homeReceiveBtn',
        className: 'glass-interactive-card',
        onClick: () => {
          if (state.receiveStep === 'completed') {
            state.receiveStep = 'connect';
            state.results = [];
          }
          navigateTo('receive');
        }
      },
      el('div', { className: 'home-action-badge-receive' }, createUiIcon('receive', 28)),
      el(
        'div',
        { style: 'flex:1;min-width:0;' },
        el('div', { className: 'action-card-title' }, 'Receive Files'),
        el(
          'div',
          { className: 'action-card-desc' },
          'Scan QR code, accept Web link, or enter 6-digit code'
        )
      )
    )
  );

  const sendRunning = state.sendStep === 'waiting' || state.sendStep === 'uploading';
  const rxRunning = state.receiveStep === 'waiting' || state.receiveStep === 'downloading';

  const footer = el('footer', { className: 'home-footer' });
  if (sendRunning || rxRunning) {
    footer.append(
      el(
        'button',
        {
          className: 'active-session-bar',
          onClick: () => navigateTo(sendRunning ? 'send' : 'receive')
        },
        el(
          'span',
          undefined,
          sendRunning ? 'Active Send Session · Tap to view' : 'Active Download · Tap to view'
        )
      )
    );
  } else {
    footer.append(
      el(
        'a',
        { className: 'support-link', href: `mailto:${SUPPORT_EMAIL}` },
        `Support: ${SUPPORT_EMAIL}`
      ),
      el(
        'div',
        { className: 'label-medium', style: 'opacity:0.85;' },
        'Transfers stay strictly on your local Wi-Fi — never uploaded to the cloud.'
      )
    );
  }

  return el('div', { className: 'android-shell home-shell' }, topSection, actionCards, footer);
}

/* ==================== 2. SEND FILES SCREEN (1:1 Android SendScreen.kt) ==================== */

function addLocalFiles(fileList: FileList | null): void {
  if (!fileList || fileList.length === 0) return;
  const { items, limitExceeded } = addFilesToQueue(state.selectedFiles, Array.from(fileList));
  state.selectedFiles = items;
  state.errorMsg = limitExceeded ? 'Maximum 64 files per transfer batch.' : '';
  render();
}

function renderReadOnlySixDigitCode(code: string): HTMLElement {
  const boxes = el('div', { className: 'otp-boxes', 'aria-label': `Generated 6-digit code ${code}` });
  for (let i = 0; i < 6; i += 1) {
    boxes.append(el('div', { className: 'otp-box readonly' }, code[i] ?? '0'));
  }
  return boxes;
}

async function prepareBatchStreamWriters(files: RemoteFileMeta[]): Promise<void> {
  resetPreopenedWriters();
  if (files.length === 0) return;

  if (files.length === 1 && supportsFileSystemAccess()) {
    try {
      const picker = (
        window as unknown as {
          showSaveFilePicker: (opts: { suggestedName: string }) => Promise<{
            createWritable: () => Promise<FileSystemWritableLike>;
          }>;
        }
      ).showSaveFilePicker;
      const handle = await picker({ suggestedName: files[0].name });
      const writable = await handle.createWritable();
      preopenedWriters.set(files[0].index, writable);
      return;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Save dialog cancelled.');
      }
      resetPreopenedWriters();
    }
  }

  if (
    files.length > 1 &&
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  ) {
    try {
      const dirPicker = (
        window as unknown as {
          showDirectoryPicker: (opts?: { mode?: string }) => Promise<{
            getFileHandle: (
              name: string,
              opts?: { create?: boolean }
            ) => Promise<{ createWritable: () => Promise<FileSystemWritableLike> }>;
          }>;
        }
      ).showDirectoryPicker;
      const dirHandle = await dirPicker({ mode: 'readwrite' });
      dynamicBatchOpenWriter = async (meta) => {
        const fileHandle = await dirHandle.getFileHandle(meta.name, { create: true });
        return fileHandle.createWritable();
      };
      return;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Save dialog cancelled.');
      }
      dynamicBatchOpenWriter = null;
    }
  }
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
}

function handleP2PFileSaved(saved: P2PFileSavedPayload): void {
  if (!saved.savedViaStream && saved.blob) {
    triggerBlobDownload(saved.blob, saved.name);
  }
  state.results.push({
    file: {
      index: state.results.length,
      name: saved.name,
      sizeBytes: saved.sizeBytes,
      mimeType: saved.mimeType,
      extension: getFileKindAndExtension(saved.name, saved.mimeType).extension,
      sha256: saved.sha256
    },
    sha256Verified: true,
    computedSha256: saved.sha256,
    savedViaStream: saved.savedViaStream,
    blob: saved.blob
  });
}

async function handleCreateWebSendSession(): Promise<void> {
  if (state.selectedFiles.length === 0) {
    state.errorMsg = 'Select at least one file before creating a transfer.';
    render();
    return;
  }

  stopScanner();
  stopPolling();
  clearWebRtcSendHost();
  state.errorMsg = '';
  state.infoMsg = '';
  state.creatingSendSession = true;
  state.sendStep = 'pair';
  render();

  const summary = summarizeQueue(state.selectedFiles);
  try {
    const baseHref = typeof window !== 'undefined' ? window.location.href : 'https://itsabuzzzz.github.io/Drop-link-/';
    const host = await WebRtcSendSessionHost.create({
      files: state.selectedFiles,
      senderName: state.peerName,
      previousCode: state.lastGeneratedCode,
      baseHref,
      signalingClient: getActiveSignalingClient(),
      broadcastSignaling,
      events: {
        onUpdate: () => render(),
        onProgress: (pct, label, stats) => {
          state.sendStep = 'uploading';
          state.progressPct = pct;
          state.progressLabel = label;
          state.progressStats = stats;
          updateProgressDom(pct, label, stats);
          if (pct === 0 || pct === 100) render();
        },
        onCompleted: (fileNames, totalBytes, firstSha) => {
          state.sendStep = 'completed';
          state.progressPct = 100;
          state.progressLabel = 'Transfer Verified';
          state.progressStats = `${formatBytes(totalBytes)} / ${formatBytes(totalBytes)}`;
          state.uploadResults = state.selectedFiles.map((item, idx) => ({
            index: idx,
            name: item.safeName,
            sizeBytes: item.file.size,
            mimeType: item.mimeType,
            sha256: idx === 0 ? firstSha : '',
            verified: true
          }));
          appendHistoryEntry({
            direction: 'sent',
            peerName: host.state.peerName ?? 'Browser Receiver',
            fileCount: fileNames.length,
            totalBytes,
            fileNames,
            sha256Preview: firstSha,
            timestampMs: Date.now(),
            verified: true
          });
          state.selectedFiles = [];
          render();
        },
        onError: (msg) => {
          state.errorMsg = msg;
          if (state.sendStep === 'uploading') {
            state.sendStep = 'pair';
          }
          render();
        }
      }
    });

    webrtcSendHost = host;
    state.lastGeneratedCode = host.state.secretCode;
    state.sessionId = host.state.sessionId;
    state.sessionExpiresAtMs = host.state.expiresAtMs;
    if (host.state.hostIp) {
      state.hostAddress = host.state.hostIp;
    }
    state.localNetState = 'idle';
    state.localNetMessage = host.state.networkNote;
    state.progressStats = `${summary.fileCount} file(s) · ${formatBytes(summary.totalBytes)}`;
    startExpiryTicker();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Could not create transfer session.';
  } finally {
    state.creatingSendSession = false;
    render();
  }
}

async function loadWebRtcReceiveOfferIntoSend(receiveToken: string, optionalCode?: string): Promise<void> {
  const payload = await decodeCompactToken<CompactReceiveOfferPayload>(receiveToken, RECEIVE_TOKEN_PREFIX);
  if (!payload || payload.t !== 'r') {
    state.errorMsg = 'Invalid or corrupted DropLink Receiver QR/link.';
    render();
    return;
  }
  if (Date.now() > payload.exp) {
    state.errorMsg = 'This Receiver QR session has expired. Ask the receiver for a fresh QR/code.';
    render();
    return;
  }
  state.sendToRxTokenInput = receiveToken;
  state.sendToRxName = payload.receiverName || 'Web Receiver';
  state.sessionId = payload.sid;
  state.sendToRxReplyToken = '';
  state.sendToRxReplyQr = '';
  if (optionalCode && /^\d{6}$/.test(optionalCode)) {
    state.codeInput = optionalCode;
  } else if (payload.code && /^\d{6}$/.test(payload.code)) {
    state.codeInput = payload.code;
  }
  setSessionRemainingSeconds(Math.ceil((payload.exp - Date.now()) / 1000));
  state.infoMsg = `Loaded Receiver "${state.sendToRxName}". Tap Connect & Send when your files are ready.`;
  render();
}

async function handleAcceptWebRtcAnswer(rawReply: string): Promise<void> {
  if (!webrtcSendHost) {
    state.errorMsg = 'Create a transfer session first.';
    render();
    return;
  }
  state.errorMsg = '';
  state.infoMsg = '';
  try {
    await webrtcSendHost.acceptAnswerToken(rawReply);
    state.replyTokenInput = '';
    state.infoMsg = `Receiver "${webrtcSendHost.state.peerName ?? 'Peer'}" paired. Tap Approve below to start sending.`;
    render();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Invalid receiver reply code.';
    render();
  }
}

async function loadWebRtcOfferIntoReceive(offerToken: string): Promise<void> {
  const payload = await decodeCompactToken<CompactOfferPayload>(offerToken, OFFER_TOKEN_PREFIX);
  if (!payload || payload.t !== 'o') {
    state.errorMsg = 'Invalid or corrupted DropLink Transfer Offer QR/link.';
    render();
    return;
  }
  if (Date.now() > payload.exp) {
    state.errorMsg = 'This DropLink transfer session has expired. Ask the sender to generate a new QR/code.';
    render();
    return;
  }
  state.rxOfferTokenInput = offerToken;
  state.rxOfferedSenderName = payload.senderName || 'Web Sender';
  state.rxOfferedHostIp = payload.hostIp ?? '';
  state.sessionId = payload.sid;
  state.rxGeneratedReplyToken = '';
  state.rxGeneratedReplyQr = '';
  setSessionRemainingSeconds(Math.ceil((payload.exp - Date.now()) / 1000));
  state.infoMsg = `Loaded transfer offer from ${state.rxOfferedSenderName}. Enter the 6-digit code shown on their screen.`;
  render();
}

async function handleGenerateWebRtcReply(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  if (!state.rxOfferTokenInput.trim()) {
    state.errorMsg = 'Scan the sender QR code or paste the offer link first.';
    render();
    return;
  }
  const code = state.codeInput.trim();
  if (!/^\d{6}$/.test(code)) {
    state.errorMsg = 'Enter the 6-digit code shown on the sender screen.';
    render();
    return;
  }

  clearWebRtcReceivePeer();
  state.rxCreatingReply = true;
  render();

  const rxPeer = new WebRtcReceivePeer(
    {
      onManifest: (senderName, files) => {
        state.senderName = senderName;
        state.p2pActive = true;
        state.incomingViaReceiveHost = false;
        const uniqueNames = deduplicateBatchFileNames(files.map((f) => f.name));
        state.files = files.map((f, idx) => ({
          index: f.index,
          name: uniqueNames[idx],
          sizeBytes: f.sizeBytes,
          mimeType: f.mimeType,
          extension: getFileKindAndExtension(uniqueNames[idx], f.mimeType).extension,
          sha256: f.sha256
        }));
        void checkDownloadStorageCapability(state.files).then((cap) => {
          state.storageWarning = cap.warning ?? '';
          state.storageBlockedError = cap.ok ? '' : (cap.error ?? 'Browser cannot store this transfer.');
          state.receiveStep = 'preview';
          render();
        });
      },
      onProgress: (pct, label, done, total, speedBps) => {
        const etaSec = speedBps > 0 ? Math.ceil(Math.max(0, total - done) / speedBps) : 0;
        const stats = `${formatBytes(done)} / ${formatBytes(total)} · ${formatBytes(speedBps)}/s · ~${formatDuration(etaSec)} left`;
        state.receiveStep = 'downloading';
        state.progressPct = pct;
        state.progressLabel = label;
        state.progressStats = stats;
        updateProgressDom(pct, label, stats);
      },
      onFileSaved: (saved) => {
        handleP2PFileSaved(saved);
      },
      onCompleted: () => {
        const totalBytes = state.results.reduce((s, r) => s + r.file.sizeBytes, 0);
        state.progressPct = 100;
        state.progressLabel = 'Transfer Verified';
        state.progressStats = `${formatBytes(totalBytes)} / ${formatBytes(totalBytes)}`;
        state.receiveStep = 'completed';
        appendHistoryEntry({
          direction: 'received',
          peerName: state.senderName,
          fileCount: state.results.length,
          totalBytes,
          fileNames: state.results.map((r) => r.file.name),
          sha256Preview: state.results[0]?.computedSha256,
          timestampMs: Date.now(),
          verified: true
        });
        render();
      },
      onError: (msg) => {
        state.errorMsg = msg;
        if (state.receiveStep === 'downloading' || state.receiveStep === 'waiting') {
          state.receiveStep = 'connect';
        }
        render();
      }
    },
    (meta) => (dynamicBatchOpenWriter ? dynamicBatchOpenWriter(meta) : Promise.resolve(preopenedWriters.get(meta.index) ?? null))
  );

  webrtcRxPeer = rxPeer;
  try {
    const reply = await rxPeer.acceptOfferAndCreateReply({
      offerToken: state.rxOfferTokenInput,
      sixDigitCode: code,
      peerName: state.peerName
    });
    state.rxGeneratedReplyToken = reply.answerToken;
    state.rxGeneratedReplyQr = reply.answerQrDataUrl;
    state.senderName = reply.senderName;
    state.infoMsg = 'Reply QR ready! Show or send this Reply to the sender to complete pairing.';
  } catch (err) {
    clearWebRtcReceivePeer();
    state.errorMsg = err instanceof Error ? err.message : 'Failed to create P2P reply.';
  } finally {
    state.rxCreatingReply = false;
    render();
  }
}

async function startQrFor(target: 'receive' | 'send' | 'send-reply' | 'rx-reply'): Promise<void> {
  if (state.scannerActive && state.scannerTarget === target) {
    stopScanner();
    render();
    return;
  }
  stopScanner();
  state.errorMsg = '';
  state.infoMsg = '';
  state.scannerTarget = target === 'rx-reply' ? 'receive' : target;
  state.scannerActive = true;
  render();

  const videoEl = document.getElementById('qrVideo') as HTMLVideoElement | null;
  if (!videoEl) return;

  scannerSession = await startQrScanner(
    videoEl,
    (raw) => {
      state.scannerActive = false;
      const answerTok = extractTokenFromInput(raw, ANSWER_TOKEN_PREFIX, 'a');
      if (answerTok && target === 'send-reply') {
        void handleAcceptWebRtcAnswer(answerTok);
        return;
      }
      if (answerTok && target === 'rx-reply' && webrtcRxHost) {
        void webrtcRxHost
          .acceptSenderReplyToken(answerTok)
          .then(() => {
            state.infoMsg = 'Sender paired! Waiting for file list…';
            render();
          })
          .catch((err) => {
            state.errorMsg = err instanceof Error ? err.message : 'Invalid sender reply token.';
            render();
          });
        return;
      }
      const rxOfferTok = extractTokenFromInput(raw, RECEIVE_TOKEN_PREFIX, 'r');
      if (rxOfferTok) {
        let embeddedCode: string | undefined;
        try {
          const u = new URL(raw);
          const hashQ = u.hash.includes('?') ? u.hash.split('?')[1] : '';
          embeddedCode = new URLSearchParams(hashQ || u.search).get('code')?.trim();
        } catch {
          // Ignore URL parse error
        }
        state.screen = 'send';
        if (state.selectedFiles.length > 0) state.sendStep = 'pair';
        void loadWebRtcReceiveOfferIntoSend(rxOfferTok, embeddedCode);
        return;
      }
      const offerTok = extractTokenFromInput(raw, OFFER_TOKEN_PREFIX, 'o');
      if (offerTok) {
        state.screen = 'receive';
        state.receiveStep = 'connect';
        void loadWebRtcOfferIntoReceive(offerTok);
        return;
      }
      const inspection = inspectDropLinkUrl(raw);
      if (!inspection.target) {
        state.errorMsg = inspection.error;
        render();
        return;
      }
      const parsed = inspection.target;
      state.hostAddress = parsed.host;
      state.portInput = String(parsed.port);
      state.editingReceiverHost = false;
      if (parsed.sessionId) state.sessionId = parsed.sessionId;
      if (parsed.code) state.codeInput = parsed.code;
      if (parsed.expiresAtMs && parsed.expiresAtMs > Date.now()) {
        setSessionRemainingSeconds(Math.ceil((parsed.expiresAtMs - Date.now()) / 1000));
      }
      const resolvedTarget =
        parsed.mode === 'receive' ? 'send' : parsed.mode === 'send' ? 'receive' : target === 'send-reply' ? 'send' : 'receive';
      state.screen = resolvedTarget;
      if (resolvedTarget === 'send' && state.selectedFiles.length > 0) {
        state.sendStep = 'pair';
      }
      render();
      if (parsed.code) {
        if (resolvedTarget === 'send' && state.selectedFiles.length > 0) {
          void handleSendConnectAndUpload();
        } else if (resolvedTarget === 'receive') {
          void handleReceiveConnect();
        }
      }
    },
    (errInfo) => {
      state.scannerActive = false;
      state.cameraPerm = errInfo.permissionState;
      state.errorMsg = errInfo.message;
      render();
    },
    () => {
      state.cameraPerm = 'granted';
    }
  );
}

async function handleSendToWebReceiver(): Promise<void> {
  if (state.selectedFiles.length === 0) {
    state.sendStep = 'files';
    state.errorMsg = 'Select at least one file before sending.';
    render();
    return;
  }
  const code = state.codeInput.trim();
  if (!/^\d{6}$/.test(code)) {
    state.errorMsg = 'Enter the 6-digit Receive Code shown on the receiver device.';
    render();
    return;
  }

  clearWebRtcSendToReceiver();
  state.sendToRxConnecting = true;
  state.errorMsg = '';
  state.infoMsg = '';
  render();

  const peer = new WebRtcSendToReceiverPeer(state.selectedFiles, {
    onReceiverConnected: (rxName) => {
      state.senderName = rxName;
      state.sendToRxName = rxName;
    },
    onWaitingReceiverAccept: (rxName) => {
      state.senderName = rxName;
      state.sendStep = 'waiting';
      state.sendToRxConnecting = false;
      render();
    },
    onProgress: (pct, label, stats) => {
      state.sendStep = 'uploading';
      state.progressPct = pct;
      state.progressLabel = label;
      state.progressStats = stats;
      updateProgressDom(pct, label, stats);
      if (pct === 0 || pct === 100) render();
    },
    onCompleted: (fileNames, totalBytes, firstSha) => {
      state.sendStep = 'completed';
      state.progressPct = 100;
      state.progressLabel = 'Transfer Verified';
      state.progressStats = `${formatBytes(totalBytes)} / ${formatBytes(totalBytes)}`;
      state.uploadResults = state.selectedFiles.map((item, idx) => ({
        index: idx,
        name: item.safeName,
        sizeBytes: item.file.size,
        mimeType: item.mimeType,
        sha256: idx === 0 ? firstSha : '',
        verified: true
      }));
      appendHistoryEntry({
        direction: 'sent',
        peerName: peer.receiverName,
        fileCount: fileNames.length,
        totalBytes,
        fileNames,
        sha256Preview: firstSha,
        timestampMs: Date.now(),
        verified: true
      });
      state.selectedFiles = [];
      clearWebRtcSendToReceiver();
      render();
    },
    onError: (msg) => {
      state.sendToRxConnecting = false;
      state.errorMsg = msg;
      if (state.sendStep === 'waiting' || state.sendStep === 'uploading') {
        state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
      }
      render();
    }
  });

  webrtcSendToRxPeer = peer;
  try {
    const res = await peer.connect({
      sixDigitCode: code,
      senderName: state.peerName,
      receiveTokenInput: state.sendToRxTokenInput,
      signalingClient: getActiveSignalingClient(),
      broadcastSignaling
    });
    if (res.via === 'manual-reply' && res.answerToken && res.answerQrDataUrl) {
      state.sendToRxReplyToken = res.answerToken;
      state.sendToRxReplyQr = res.answerQrDataUrl;
      state.infoMsg = 'Show or copy this Reply QR on the Receiver page to finish pairing.';
    } else {
      state.infoMsg = `Connecting to Receiver "${peer.receiverName}"…`;
    }
  } catch (err) {
    clearWebRtcSendToReceiver();
    state.errorMsg = err instanceof Error ? err.message : 'Could not connect to Website Receiver.';
  } finally {
    state.sendToRxConnecting = false;
    render();
  }
}

async function handleSendConnectAndUpload(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  if (state.selectedFiles.length === 0) {
    state.sendStep = 'files';
    state.errorMsg = 'Select at least one file before pairing with a receiver.';
    render();
    return;
  }

  // Website Receiver QR or 6-digit code via Signaling / BroadcastChannel
  if (state.sendToRxTokenInput.trim() || (!state.hostAddress.trim() && /^\d{6}$/.test(state.codeInput.trim()))) {
    await handleSendToWebReceiver();
    return;
  }

  const parsedEndpoint = parseManualEndpointInput(getCombinedEndpointInput());
  if (!parsedEndpoint.target || !parsedEndpoint.hostPort) {
    state.editingReceiverHost = true;
    state.errorMsg =
      parsedEndpoint.rejectedReason ??
      'Scan a Receiver QR code, enter a 6-digit Receive Code, or enter the Android Receiver local Wi-Fi IP.';
    render();
    return;
  }
  state.hostAddress = parsedEndpoint.target.host;
  state.portInput = String(parsedEndpoint.target.port);
  state.editingReceiverHost = false;
  if (parsedEndpoint.target.sessionId) {
    state.sessionId = parsedEndpoint.target.sessionId;
  }
  if (parsedEndpoint.target.code && !state.codeInput.trim()) {
    state.codeInput = parsedEndpoint.target.code;
  }

  const code = state.codeInput.trim();
  if (!/^\d{6}$/.test(code)) {
    state.errorMsg = 'Enter the 6-digit pairing code shown on the receiver device.';
    render();
    return;
  }

  localStorage.setItem(LAST_HOST_STORAGE_KEY, parsedEndpoint.hostPort);

  state.localNetState = 'checking';
  state.localNetMessage = 'Connecting to local Wi-Fi receiver…';
  render();

  const probe = await probeLocalNetworkConnection(parsedEndpoint.hostPort, window.location.protocol);
  state.localNetState = probe.state;
  state.localNetMessage = probe.message;

  if (probe.state === 'blocked') {
    openDirectLocalPage(parsedEndpoint.target.baseUrl, 'receive');
    return;
  }

  try {
    client.setConnection(parsedEndpoint.target.baseUrl);
    const info = probe.peerInfo ?? (await client.getInfo());
    if (!info.active) {
      state.connectedPeer = null;
      state.errorMsg = 'The receiver session is inactive or expired.';
      render();
      return;
    }
    if (info.mode !== 'receive') {
      state.connectedPeer = info;
      state.errorMsg =
        'Target device is in Send mode. On the receiving Android phone, open Receive Files → Show Receive Code & QR.';
      render();
      return;
    }
    state.connectedPeer = info;
    state.senderName = info.deviceName;
    if (info.sessionId) state.sessionId = info.sessionId;
    state.localNetState = 'connected';
    setSessionRemainingSeconds(info.remainingSec);

    await client.authenticate(
      code,
      state.peerName,
      detectBrowserPlatform(),
      state.sessionId || undefined
    );
    state.sendStep = 'waiting';
    render();
    scheduleSendApprovalPoll();
  } catch (err) {
    state.localNetState = 'unavailable';
    state.errorMsg =
      err instanceof Error ? err.message : 'Could not reach receiver on your local Wi-Fi network.';
    render();
  }
}

function scheduleSendApprovalPoll(): void {
  stopPolling();
  const tick = async () => {
    if (state.screen !== 'send' || state.sendStep !== 'waiting') return;
    try {
      const session = await client.pollSession();
      state.senderName = session.deviceName || state.senderName;
      if (typeof session.remainingSec === 'number') {
        setSessionRemainingSeconds(session.remainingSec);
      }
      if (
        session.status === 'rejected' ||
        session.status === 'cancelled' ||
        isSessionExpiredState(session.remainingSec ?? null, session.status)
      ) {
        state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
        state.errorMsg =
          session.status === 'rejected'
            ? `Transfer rejected by ${state.senderName}.`
            : session.status === 'expired'
              ? 'Transfer code expired after 10 minutes.'
              : `Upload request was ${session.status}.`;
        clearPeerSessionState();
        render();
        return;
      }
      if (session.approved) {
        void executeApprovedUpload();
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (isSessionExpiredState(null, msg)) {
        state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
        state.errorMsg = msg;
        clearPeerSessionState();
        render();
        return;
      }
    }
    pollTimer = window.setTimeout(tick, 900);
  };
  pollTimer = window.setTimeout(tick, 500);
}

async function executeApprovedUpload(): Promise<void> {
  state.errorMsg = '';
  state.sendStep = 'uploading';
  state.isPaused = false;
  state.uploadResults = [];
  state.progressPct = 0;
  state.progressLabel = 'Preparing SHA-256 verification…';
  state.progressStats = '';
  render();

  const summary = summarizeQueue(state.selectedFiles);

  try {
    const metadataList: UploadFileMetadata[] = [];
    for (let i = 0; i < state.selectedFiles.length; i += 1) {
      const item = state.selectedFiles[i];
      state.progressLabel = `Preparing ${item.safeName}…`;
      updateProgressDom(0, state.progressLabel, 'Computing SHA-256 verification checksums…');
      const sha256 = await computeBlobSha256(item.file);
      metadataList.push({
        name: item.safeName,
        sizeBytes: item.file.size,
        mimeType: item.mimeType,
        sha256
      });
    }

    const initResp = await client.initUpload(metadataList);
    const chunkSize = Math.min(UPLOAD_CHUNK_BYTES, initResp.maxChunkBytes || UPLOAD_CHUNK_BYTES);

    let bytesCompleted = 0;
    const startedAt = Date.now();

    for (let i = 0; i < state.selectedFiles.length; i += 1) {
      const item = state.selectedFiles[i];
      const meta = metadataList[i];
      state.progressLabel = `Sending ${meta.name}`;
      updateProgressDom(
        summary.totalBytes > 0 ? Math.round((bytesCompleted / summary.totalBytes) * 100) : 100,
        state.progressLabel,
        `${formatBytes(bytesCompleted)} / ${formatBytes(summary.totalBytes)}`
      );

      const completed = await client.uploadFileChunked(
        i,
        item.file,
        meta,
        summary.totalBytes,
        bytesCompleted,
        startedAt,
        (p) => {
          const pct =
            p.totalBytes > 0 ? Math.min(100, Math.round((p.bytesDone / p.totalBytes) * 100)) : 100;
          const stats = `${formatBytes(p.bytesDone)} / ${formatBytes(p.totalBytes)} · ${formatBytes(p.speedBps)}/s · ~${formatDuration(p.etaSeconds)} left`;
          state.progressPct = pct;
          state.progressLabel = `Sending ${p.fileName}`;
          state.progressStats = stats;
          updateProgressDom(pct, state.progressLabel, stats);
        },
        chunkSize
      );

      bytesCompleted += item.file.size;
      state.uploadResults.push(completed);
    }

    state.progressPct = 100;
    state.progressLabel = 'Transfer Verified';
    state.progressStats = `${formatBytes(summary.totalBytes)} / ${formatBytes(summary.totalBytes)}`;
    state.sendStep = 'completed';
    appendHistoryEntry({
      direction: 'sent',
      peerName: state.senderName,
      fileCount: state.uploadResults.length,
      totalBytes: summary.totalBytes,
      fileNames: state.uploadResults.map((r) => r.name),
      sha256Preview: state.uploadResults[0]?.sha256,
      timestampMs: Date.now(),
      verified: state.uploadResults.every((r) => r.verified)
    });
    state.selectedFiles = [];
    void notifyTransferEvent(
      'DropLink Send Complete',
      `Sent ${state.uploadResults.length} verified file(s) to ${state.senderName}.`
    );
    render();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Transfer interrupted';
    state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
    render();
  }
}

function updateProgressDom(pct: number, label: string, stats: string): void {
  const bar = document.getElementById('transferBar');
  const pctEl = document.getElementById('transferPct');
  const statsEl = document.getElementById('transferStats');
  const labelEl = document.getElementById('transferLabel');
  if (bar) bar.style.width = `${pct}%`;
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (statsEl) statsEl.textContent = stats;
  if (labelEl) labelEl.textContent = label;
}

function renderFileQueueRow(item: QueuedFileItem<File>, removable: boolean): HTMLElement {
  return el(
    'div',
    { className: 'selected-row' },
    el('div', { className: 'file-type-badge' }, createUiIcon(item.kind, 22)),
    el(
      'div',
      { className: 'file-row-text' },
      el('div', { className: 'file-row-name' }, item.safeName),
      el('div', { className: 'file-row-meta' }, `${formatBytes(item.file.size)} · ${item.extension}`)
    ),
    removable
      ? el(
          'button',
          {
            className: 'row-icon-btn',
            'aria-label': `Remove ${item.safeName}`,
            onClick: () => {
              state.selectedFiles = removeFileFromQueue(state.selectedFiles, item.id);
              state.sendStep = nextSendStepAfterQueueChange(state.sendStep, state.selectedFiles);
              render();
            }
          },
          createUiIcon('close', 20)
        )
      : null
  );
}

function renderSendScreen(): HTMLElement {
  const shell = el('div', { className: 'android-shell col-gap-16' });

  shell.append(
    el(
      'header',
      { className: 'subscreen-header-row' },
      el(
        'div',
        { className: 'subscreen-title-group' },
        renderCircleBackButton(() => {
          stopScanner();
          stopPolling();
          if (state.sendStep === 'pair') {
            state.sendStep = 'files';
            render();
            return;
          }
          clearPeerSessionState();
          state.sendStep = 'files';
          navigateTo('home');
        }),
        el('h1', { className: 'screen-title' }, 'Send Files')
      ),
      renderWifiStatusPill()
    )
  );

  if (state.errorMsg) {
    shell.append(
      el(
        'div',
        { className: 'glass-card tint-error compact' },
        el('p', { className: 'body-medium', style: 'color:var(--error);' }, state.errorMsg)
      )
    );
  }
  if (state.infoMsg) {
    shell.append(
      el(
        'div',
        { className: 'glass-card tint-ok compact' },
        el('p', { className: 'body-medium', style: 'color:var(--success);' }, state.infoMsg)
      )
    );
  }

  const summary = summarizeQueue(state.selectedFiles);
  const parsedManual = parseManualEndpointInput(getCombinedEndpointInput());

  if (state.sendStep === 'files') {
    const docInput = el('input', {
      type: 'file',
      multiple: true,
      style: 'display:none;',
      'aria-label': 'Select any files'
    }) as HTMLInputElement;
    docInput.addEventListener('change', () => {
      addLocalFiles(docInput.files);
      docInput.value = '';
    });

    const mediaInput = el('input', {
      type: 'file',
      multiple: true,
      accept: 'image/*,video/*',
      style: 'display:none;',
      'aria-label': 'Select photos and videos'
    }) as HTMLInputElement;
    mediaInput.addEventListener('change', () => {
      addLocalFiles(mediaInput.files);
      mediaInput.value = '';
    });

    const pickerCard = el(
      'section',
      {
        className: state.isDragging
          ? 'glass-card elevated upload-area-card is-dragover'
          : 'glass-card elevated upload-area-card'
      },
      docInput,
      mediaInput,
      el(
        'div',
        {
          className: 'upload-area-inner',
          onClick: () => docInput.click()
        },
        el('div', { className: 'upload-icon-tile' }, createUiIcon('upload', 30)),
        el('div', { style: 'height:12px;' }),
        el('h2', { className: 'card-title' }, 'Tap to Select Any Files'),
        el('div', { style: 'height:4px;' }),
        el(
          'p',
          { className: 'body-medium' },
          'Documents, ZIPs, APKs, photos, or videos — drag & drop or choose files'
        ),
        el('div', { style: 'height:14px;' }),
        el(
          'div',
          { className: 'row-center', style: 'gap:10px;flex-wrap:wrap;justify-content:center;' },
          el(
            'button',
            {
              className: 'm3-btn m3-btn-outlined sm',
              onClick: (e?: Event) => {
                e?.stopPropagation();
                docInput.click();
              }
            },
            createUiIcon('plus', 18),
            'Files'
          ),
          el(
            'button',
            {
              className: 'm3-btn m3-btn-outlined sm',
              onClick: (e?: Event) => {
                e?.stopPropagation();
                mediaInput.click();
              }
            },
            createUiIcon('photo', 18),
            'Photos & Video'
          )
        )
      )
    );

    pickerCard.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (!state.isDragging) {
        state.isDragging = true;
        pickerCard.classList.add('is-dragover');
      }
    });
    pickerCard.addEventListener('dragleave', () => {
      state.isDragging = false;
      pickerCard.classList.remove('is-dragover');
    });
    pickerCard.addEventListener('drop', (e) => {
      e.preventDefault();
      state.isDragging = false;
      pickerCard.classList.remove('is-dragover');
      addLocalFiles(e.dataTransfer?.files ?? null);
    });

    shell.append(pickerCard);

    if (state.selectedFiles.length > 0) {
      const selectedCard = el(
        'section',
        { className: 'glass-card col-gap-12' },
        el(
          'div',
          { className: 'row-between' },
          el('h2', { className: 'card-title' }, `Selected (${summary.fileCount})`),
          el(
            'span',
            { className: 'label-large', style: 'color:var(--accent);' },
            formatBytes(summary.totalBytes)
          )
        ),
        el(
          'div',
          { className: 'col-gap-8' },
          ...state.selectedFiles.map((f) => renderFileQueueRow(f, true))
        )
      );

      shell.append(
        selectedCard,
        el(
          'button',
          {
            id: 'createTransferBtn',
            className: 'm3-btn m3-btn-filled lg full',
            disabled: state.creatingSendSession || !canTransitionToSendPairing(state.selectedFiles),
            onClick: () => {
              void handleCreateWebSendSession();
            }
          },
          state.creatingSendSession ? 'Creating Session…' : 'Send Files'
        )
      );
    }
  } else if (state.sendStep === 'pair') {
    shell.append(
      el(
        'section',
        { className: 'glass-card col-gap-12' },
        el(
          'div',
          { className: 'row-between' },
          el('h2', { className: 'card-title' }, `Selected (${summary.fileCount})`),
          el(
            'span',
            { className: 'label-large', style: 'color:var(--accent);' },
            formatBytes(summary.totalBytes)
          )
        ),
        el(
          'div',
          { className: 'col-gap-8' },
          ...state.selectedFiles.map((f) => renderFileQueueRow(f, true))
        ),
        el(
          'div',
          { className: 'btn-pair' },
          el(
            'button',
            {
              className: 'm3-btn m3-btn-outlined sm',
              onClick: () => {
                stopScanner();
                clearPeerSessionState();
                state.sendStep = 'files';
                render();
              }
            },
            createUiIcon('back', 16),
            'Edit Files'
          ),
          el(
            'button',
            {
              className: 'm3-btn m3-btn-error-outlined sm',
              onClick: () => {
                stopScanner();
                state.selectedFiles = [];
                state.sendStep = 'files';
                clearPeerSessionState();
                render();
              }
            },
            'Clear All'
          )
        )
      )
    );

    const activeHost = webrtcSendHost?.state;
    const rem = getRemainingSessionSec();
    const pairCard = el('section', { id: 'sendSessionReadyCard', className: 'glass-card elevated col-gap-12' });

    if (state.creatingSendSession) {
      pairCard.append(
        el(
          'div',
          { className: 'row-center', style: 'gap:12px;' },
          el('div', { className: 'spinner' }),
          el(
            'div',
            undefined,
            el('h2', { className: 'card-title' }, 'Creating Transfer Session…'),
            el(
              'p',
              { className: 'body-medium' },
              'Generating pairing QR code, fresh 6-digit code & detecting local Wi-Fi IP.'
            )
          )
        )
      );
    } else if (!activeHost) {
      pairCard.append(
        el(
          'div',
          { className: 'col-gap-12' },
          el('h2', { className: 'card-title' }, 'QR & Transfer Session Needed'),
          el(
            'p',
            { className: 'body-medium' },
            state.errorMsg || 'Could not generate pairing QR & 6-digit code yet. Tap below to generate now.'
          ),
          el(
            'button',
            {
              id: 'retryGenerateQrBtn',
              className: 'm3-btn m3-btn-filled full',
              onClick: () => void handleCreateWebSendSession()
            },
            'Generate QR & 6-Digit Code'
          )
        )
      );
    } else {
      const displayIp = activeHost.hostIp ?? activeHost.mdnsHost ?? 'Local P2P Session';
      const networkChipText = activeHost.hostIp ? `Wi-Fi ${activeHost.hostIp}` : activeHost.networkLabel;

      pairCard.append(
        el(
          'div',
          { className: 'row-between' },
          el('h2', { className: 'card-title' }, 'Transfer Session Ready'),
          el(
            'div',
            { className: 'row-center', style: 'gap:8px;' },
            rem !== null
              ? el(
                  'div',
                  { className: 'row-center', style: 'gap:4px;color:var(--accent);' },
                  createUiIcon('timer', 15),
                  el('span', { id: 'sessionExpiryText', className: 'mono', style: 'font-size:12.5px;font-weight:600;' }, formatDuration(rem))
                )
              : null,
            el('span', { className: 'status-chip' }, networkChipText)
          )
        ),
        el(
          'div',
          { className: 'qr-frame' },
          el('img', {
            id: 'generatedQrImg',
            className: 'generated-qr-img',
            src: activeHost.qrDataUrl,
            alt: `DropLink transfer QR code for code ${activeHost.secretCode}`,
            width: '232',
            height: '232'
          })
        ),
        el(
          'p',
          { className: 'label-medium', style: 'text-align:center;' },
          'Receiver scans this QR code in DropLink Receive Files, or enters the 6-digit code below.'
        ),
        el('div', { className: 'label-large', style: 'text-align:center;' }, 'Generated 6-Digit Code'),
        renderReadOnlySixDigitCode(activeHost.secretCode),
        el(
          'div',
          { className: 'network-ip-panel' },
          el(
            'div',
            { className: 'row-between' },
            el(
              'div',
              { style: 'min-width:0;flex:1;' },
              el('div', { className: 'label-medium' }, `Network IP · ${activeHost.networkLabel}`),
              el(
                'div',
                { id: 'detectedNetworkIpValue', className: 'mono', style: 'font-size:15px;font-weight:700;color:var(--accent);margin-top:2px;' },
                displayIp
              ),
              activeHost.allIps.length > 1
                ? el('div', { className: 'label-medium mono', style: 'font-size:11.5px;margin-top:2px;' }, `All LAN IPs: ${activeHost.allIps.join(', ')}`)
                : null,
              el('div', { className: 'label-medium', style: 'margin-top:2px;' }, activeHost.networkNote)
            ),
            el(
              'button',
              {
                id: 'refreshNetworkIpBtn',
                className: 'row-icon-btn',
                'aria-label': 'Refresh Network IP',
                onClick: async () => {
                  const net = await webrtcSendHost?.refreshNetworkIp();
                  if (net?.primaryIp) {
                    showToast(`Network IP: ${net.primaryIp}`);
                  } else {
                    showToast('Refreshed local network info');
                  }
                }
              },
              el('span', { style: 'color:var(--accent);display:grid;place-items:center;' }, createUiIcon('refresh', 20))
            )
          )
        ),
        el(
          'div',
          { className: 'btn-pair' },
          el(
            'button',
            {
              id: 'copyGeneratedCodeBtn',
              className: 'm3-btn m3-btn-outlined sm',
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(activeHost.secretCode);
                  showToast(`Copied code ${activeHost.secretCode}`);
                } catch {
                  state.infoMsg = `6-digit code: ${activeHost.secretCode}`;
                  render();
                }
              }
            },
            createUiIcon('copy', 15),
            'Copy Code'
          ),
          el(
            'button',
            {
              id: 'copyOfferLinkBtn',
              className: 'm3-btn m3-btn-outlined sm',
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(activeHost.shareUrl);
                  showToast('Copied pairing link');
                } catch {
                  state.infoMsg = activeHost.shareUrl;
                  render();
                }
              }
            },
            createUiIcon('copy', 15),
            'Copy Pairing Link'
          )
        ),
        el(
          'button',
          {
            id: 'regenerateSendSessionBtn',
            className: 'm3-btn m3-btn-outlined full sm',
            onClick: () => void handleCreateWebSendSession()
          },
          createUiIcon('refresh', 16),
          'New Code & Refresh Network IP'
        )
      );

      if (activeHost.peerApproved) {
        pairCard.append(
          el(
            'div',
            { className: 'session-status-banner row-center', style: 'gap:10px;' },
            el('div', { className: 'spinner' }),
            el(
              'span',
              { className: 'body-medium' },
              `Approved ${activeHost.peerName ?? 'Receiver'}. Waiting for receiver to tap Accept & Save…`
            )
          )
        );
      } else if (activeHost.peerPendingApproval || activeHost.connectedChannelOpen) {
        pairCard.append(
          el(
            'div',
            { className: 'glass-card tint-accent compact col-gap-12' },
            el(
              'div',
              undefined,
              el('div', { className: 'card-title' }, `${activeHost.peerName ?? 'Receiver'} Connected`),
              el(
                'p',
                { className: 'label-medium' },
                `${activeHost.peerPlatform ?? 'Web Peer'} verified your 6-digit code for ${summary.fileCount} file(s).`
              )
            ),
            activeHost.connectedChannelOpen
              ? el(
                  'div',
                  { className: 'btn-pair' },
                  el(
                    'button',
                    {
                      className: 'm3-btn m3-btn-error-outlined sm',
                      onClick: () => {
                        webrtcSendHost?.denyPeer();
                        state.infoMsg = 'Receiver declined. Generate a new session or wait for another peer.';
                        render();
                      }
                    },
                    'Deny'
                  ),
                  el(
                    'button',
                    {
                      id: 'approveP2pPeerBtn',
                      className: 'm3-btn m3-btn-filled sm',
                      onClick: async () => {
                        try {
                          await webrtcSendHost?.approvePeer();
                        } catch (err) {
                          state.errorMsg = err instanceof Error ? err.message : 'Could not approve receiver.';
                          render();
                        }
                      }
                    },
                    'Approve & Send'
                  )
                )
              : el(
                  'div',
                  { className: 'row-center', style: 'gap:8px;' },
                  el('div', { className: 'spinner' }),
                  el('span', { className: 'label-medium' }, 'Completing local Wi-Fi DataChannel handshake…')
                )
          )
        );
      } else {
        const replyInputEl = el('input', {
          id: 'replyTokenInput',
          className: 'm3-input mono',
          type: 'text',
          placeholder: 'Paste receiver reply code (dla1:...)',
          value: state.replyTokenInput,
          'aria-label': 'Receiver Reply Token'
        }) as HTMLInputElement;
        replyInputEl.addEventListener('input', () => {
          state.replyTokenInput = replyInputEl.value;
        });

        pairCard.append(
          el(
            'div',
            { className: 'session-status-banner col-gap-8' },
            el('div', { className: 'label-large' }, 'Complete Pairing with Receiver Reply'),
            el(
              'p',
              { className: 'label-medium' },
              'After the receiver scans your QR (or opens your link) and enters the 6-digit code, scan or paste their Reply QR below:'
            ),
            el(
              'button',
              {
                id: 'scanReplyQrBtn',
                className: 'm3-btn m3-btn-filled sm full',
                onClick: () => void startQrFor('send-reply')
              },
              createUiIcon('qr', 18),
              state.scannerActive && state.scannerTarget === 'send-reply' ? 'Stop Camera' : 'Scan Receiver Reply QR'
            ),
            state.scannerActive && state.scannerTarget === 'send-reply'
              ? el(
                  'div',
                  { className: 'scanner-box' },
                  el('video', {
                    id: 'qrVideo',
                    className: 'scanner-video',
                    muted: true,
                    playsinline: true,
                    autoplay: true
                  })
                )
              : null,
            replyInputEl,
            el(
              'button',
              {
                id: 'acceptReplyBtn',
                className: 'm3-btn m3-btn-outlined sm full',
                onClick: () => void handleAcceptWebRtcAnswer(state.replyTokenInput)
              },
              'Connect Receiver'
            )
          )
        );
      }
    }

    // Connect to Receiver (Website Receive QR/Code OR Android Receiver IP + Code)
    const connectRxCard = el(
      'section',
      { id: 'connectToReceiverCard', className: 'glass-card col-gap-12' },
      el('h2', { className: 'card-title' }, 'Connect to Receiver'),
      el(
        'p',
        { className: 'label-medium' },
        'Scan a Receiver QR (Website or Android) or enter the 6-digit Receive Code below.'
      ),
      el(
        'button',
        {
          id: 'scanReceiverQrBtn',
          className: 'm3-btn m3-btn-outlined sm full',
          onClick: () => void startQrFor('send')
        },
        createUiIcon('qr', 18),
        state.scannerActive && state.scannerTarget === 'send' ? 'Stop Camera' : 'Scan Receiver QR'
      )
    );

    if (state.scannerActive && state.scannerTarget === 'send') {
      connectRxCard.append(
        el(
          'div',
          { className: 'scanner-box' },
          el('video', {
            id: 'qrVideo',
            className: 'scanner-video',
            muted: true,
            playsinline: true,
            autoplay: true
          })
        )
      );
    }

    if (state.sendToRxTokenInput.trim()) {
      connectRxCard.append(
        el(
          'div',
          { className: 'glass-card tint-accent compact col-gap-8' },
          el('div', { className: 'label-large' }, `Target Receiver: ${state.sendToRxName || 'Browser Receiver'}`),
          el('div', { className: 'label-medium' }, 'Confirm or enter the 6-digit Receive Code from their screen.')
        )
      );
    }

    if (state.sendToRxReplyQr && state.sendToRxReplyToken) {
      connectRxCard.append(
        el(
          'div',
          { className: 'qr-frame sm' },
          el('img', {
            id: 'sendToRxReplyQrImg',
            className: 'generated-qr-img',
            src: state.sendToRxReplyQr,
            alt: 'Sender Reply QR for Receiver',
            width: '184',
            height: '184'
          })
        ),
        el(
          'p',
          { className: 'label-medium', style: 'text-align:center;' },
          'Show this Reply QR on the Receiver screen (or copy token below) to finish pairing.'
        ),
        el(
          'button',
          {
            className: 'm3-btn m3-btn-outlined sm full',
            onClick: async () => {
              try {
                await navigator.clipboard.writeText(state.sendToRxReplyToken);
                showToast('Copied sender reply token');
              } catch {
                state.infoMsg = state.sendToRxReplyToken;
                render();
              }
            }
          },
          createUiIcon('copy', 15),
          'Copy Reply Token'
        )
      );
    }

    const hostInputEl = el('input', {
      className: 'm3-input',
      type: 'text',
      placeholder: 'Optional Android LAN IP (e.g. 192.168.1.24)',
      value: state.hostAddress,
      'aria-label': 'Android Receiver IP'
    }) as HTMLInputElement;
    hostInputEl.addEventListener('input', () => {
      const val = hostInputEl.value;
      const rxTok = extractTokenFromInput(val, RECEIVE_TOKEN_PREFIX, 'r');
      if (rxTok) {
        state.hostAddress = '';
        void loadWebRtcReceiveOfferIntoSend(rxTok);
        return;
      }
      const parsed = parseDropLinkUrl(val.trim());
      if (parsed) {
        state.hostAddress = parsed.host;
        state.portInput = String(parsed.port);
        state.editingReceiverHost = false;
        if (parsed.sessionId) state.sessionId = parsed.sessionId;
        if (parsed.code) state.codeInput = parsed.code;
        render();
        return;
      }
      state.hostAddress = val;
    });

    const portInputEl = el('input', {
      className: 'm3-input',
      type: 'tel',
      inputmode: 'numeric',
      maxlength: '5',
      value: state.portInput,
      'aria-label': 'Port'
    }) as HTMLInputElement;
    portInputEl.addEventListener('input', () => {
      const digits = portInputEl.value.replace(/\D/g, '').slice(0, 5);
      portInputEl.value = digits;
      state.portInput = digits;
    });

    const androidEndpointDetails = el('details', { className: 'secondary-details' });
    androidEndpointDetails.append(
      el('summary', { className: 'label-medium' }, 'Android Receiver IP & Port (optional for LAN APK)'),
      el(
        'div',
        { className: 'm3-field-grid', style: 'margin-top:10px;' },
        el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Android Receiver IP'), hostInputEl),
        el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Port'), portInputEl)
      )
    );

    connectRxCard.append(
      renderSixDigitCodeInput('sendCodeInput'),
      androidEndpointDetails,
      el(
        'button',
        {
          id: 'connectReceiverBtn',
          className: 'm3-btn m3-btn-filled sm full',
          disabled: state.sendToRxConnecting,
          onClick: () => void handleSendConnectAndUpload()
        },
        state.sendToRxConnecting ? 'Connecting…' : `Connect & Send (${summary.fileCount})`
      )
    );

    shell.append(
      pairCard,
      connectRxCard,
      el(
        'button',
        {
          className: 'm3-btn m3-btn-error-outlined full',
          onClick: () => {
            stopScanner();
            clearPeerSessionState();
            state.sendStep = 'files';
            render();
          }
        },
        'Cancel Transfer'
      )
    );
  } else if (state.sendStep === 'waiting') {
    const rem = getRemainingSessionSec();
    const peerSubtitle = webrtcSendToRxPeer
      ? `${webrtcSendToRxPeer.receiverName} · P2P WebRTC Session`
      : state.connectedPeer
        ? `${state.connectedPeer.deviceName} (${state.connectedPeer.platform}) · ${state.hostAddress}:${state.portInput}`
        : `${state.senderName} · ${state.hostAddress}:${state.portInput}`;
    shell.append(
      el(
        'section',
        { className: 'glass-card elevated col-gap-12', 'aria-live': 'polite' },
        el(
          'div',
          { className: 'row-between' },
          el(
            'div',
            { className: 'row-center' },
            el('div', { className: 'spinner' }),
            el(
              'div',
              undefined,
              el('h2', { className: 'card-title' }, 'Waiting for Receiver Approval'),
              el('p', { className: 'label-medium mono', style: 'margin-top:2px;' }, peerSubtitle),
              el(
                'p',
                { className: 'body-medium', style: 'margin-top:4px;' },
                `Ask "${state.senderName}" to tap Accept for "${state.peerName}" (${summary.fileCount} file${summary.fileCount === 1 ? '' : 's'} · ${formatBytes(summary.totalBytes)}).`
              )
            )
          ),
          rem !== null
            ? el(
                'div',
                { className: 'row-center', style: 'gap:4px;color:var(--accent);flex-shrink:0;' },
                createUiIcon('timer', 16),
                el('span', { id: 'sessionExpiryText', className: 'mono', style: 'font-size:13px;font-weight:600;' }, formatDuration(rem))
              )
            : null
        )
      ),
      el(
        'button',
        {
          className: 'm3-btn m3-btn-error-outlined full',
          onClick: async () => {
            stopPolling();
            if (webrtcSendToRxPeer) {
              webrtcSendToRxPeer.cancel();
            } else {
              await client.cancelUpload();
            }
            clearPeerSessionState();
            state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
            render();
          }
        },
        'Cancel Transfer'
      )
    );
  } else if (state.sendStep === 'uploading') {
    shell.append(
      renderTransferProgressCard({
        phaseLabel: state.isPaused ? 'Paused' : state.progressLabel || 'Transferring…',
        phaseTone: state.isPaused ? 'warn' : 'accent',
        pct: state.progressPct,
        statusMessage: state.progressLabel,
        statsText: state.progressStats,
        active: true,
        isPaused: state.isPaused,
        completed: false,
        onTogglePause: () => {
          state.isPaused = !state.isPaused;
          if (webrtcSendHost) {
            webrtcSendHost.setPaused(state.isPaused);
          } else if (webrtcSendToRxPeer) {
            webrtcSendToRxPeer.setPaused(state.isPaused);
          } else {
            client.setPaused(state.isPaused);
          }
          render();
        },
        onCancel: async () => {
          if (webrtcSendHost) {
            webrtcSendHost.close();
          } else if (webrtcSendToRxPeer) {
            webrtcSendToRxPeer.cancel();
          } else {
            client.cancelActive();
            await client.cancelUpload();
          }
          clearPeerSessionState();
          state.sendStep = 'files';
          render();
        }
      })
    );
  } else if (state.sendStep === 'completed') {
    shell.append(
      renderTransferProgressCard({
        phaseLabel: 'Transfer Verified',
        phaseTone: 'ok',
        pct: 100,
        statusMessage: `Saved on ${state.senderName}`,
        statsText: state.progressStats,
        active: false,
        isPaused: false,
        completed: true
      }),
      el(
        'section',
        { className: 'glass-card col-gap-12' },
        el('h2', { className: 'card-title' }, `Sent to ${state.senderName}`),
        el(
          'div',
          { className: 'col-gap-8' },
          ...state.uploadResults.map((r) => {
            const { kind } = getFileKindAndExtension(r.name, r.mimeType);
            return el(
              'div',
              { className: 'selected-row' },
              el('div', { className: 'file-type-badge' }, createUiIcon(kind, 22)),
              el(
                'div',
                { className: 'file-row-text' },
                el('div', { className: 'file-row-name' }, r.name),
                el(
                  'div',
                  { className: 'file-row-meta', style: 'color:var(--success);' },
                  `${formatBytes(r.sizeBytes)} · SHA-256 ${r.sha256.slice(0, 12)}…`
                )
              )
            );
          })
        )
      ),
      el(
        'button',
        {
          className: 'm3-btn m3-btn-filled full',
          onClick: () => {
            clearPeerSessionState();
            state.sendStep = 'files';
            state.selectedFiles = [];
            state.uploadResults = [];
            state.codeInput = '';
            render();
          }
        },
        'Send More Files'
      )
    );
  }

  return shell;
}

/* ==================== 3. RECEIVE FILES SCREEN (1:1 Android ReceiveScreen.kt) ==================== */

async function handleCreateWebReceiveSession(): Promise<void> {
  stopScanner();
  stopPolling();
  clearWebRtcReceiveHost();
  clearWebRtcReceivePeer();
  state.errorMsg = '';
  state.infoMsg = '';
  state.creatingReceiveSession = true;
  state.receiveStep = 'connect';
  render();

  try {
    const baseHref =
      typeof window !== 'undefined' ? window.location.href : 'https://itsabuzzzz.github.io/Drop-link-/';
    const rxHost = await WebRtcReceiveSessionHost.create({
      receiverName: state.peerName,
      previousCode: state.lastReceiveCode,
      baseHref,
      signalingClient: getActiveSignalingClient(),
      broadcastSignaling,
      openWriter: (meta) =>
        dynamicBatchOpenWriter
          ? dynamicBatchOpenWriter(meta)
          : Promise.resolve(preopenedWriters.get(meta.index) ?? null),
      events: {
        onUpdate: () => render(),
        onIncomingManifest: (senderName, files) => {
          state.senderName = senderName;
          state.incomingViaReceiveHost = true;
          state.p2pActive = false;
          const uniqueNames = deduplicateBatchFileNames(files.map((f) => f.name));
          state.files = files.map((f, idx) => ({
            index: f.index,
            name: uniqueNames[idx],
            sizeBytes: f.sizeBytes,
            mimeType: f.mimeType,
            extension: getFileKindAndExtension(uniqueNames[idx], f.mimeType).extension,
            sha256: f.sha256
          }));
          void checkDownloadStorageCapability(state.files).then((cap) => {
            state.storageWarning = cap.warning ?? '';
            state.storageBlockedError = cap.ok ? '' : (cap.error ?? 'Browser cannot store this transfer.');
            state.receiveStep = 'preview';
            void notifyTransferEvent(
              'Incoming DropLink Files',
              `${state.senderName} wants to send ${state.files.length} file(s).`
            );
            render();
          });
        },
        onProgress: (pct, label, done, total, speedBps) => {
          const etaSec = speedBps > 0 ? Math.ceil(Math.max(0, total - done) / speedBps) : 0;
          const stats = `${formatBytes(done)} / ${formatBytes(total)} · ${formatBytes(speedBps)}/s · ~${formatDuration(etaSec)} left`;
          state.receiveStep = 'downloading';
          state.progressPct = pct;
          state.progressLabel = label;
          state.progressStats = stats;
          updateProgressDom(pct, label, stats);
          if (pct === 0 || pct === 100) render();
        },
        onFileSaved: (saved) => {
          handleP2PFileSaved(saved);
        },
        onCompleted: () => {
          const totalBytes = state.results.reduce((s, r) => s + r.file.sizeBytes, 0);
          state.progressPct = 100;
          state.progressLabel = 'Transfer Verified';
          state.progressStats = `${formatBytes(totalBytes)} / ${formatBytes(totalBytes)}`;
          state.receiveStep = 'completed';
          appendHistoryEntry({
            direction: 'received',
            peerName: state.senderName,
            fileCount: state.results.length,
            totalBytes,
            fileNames: state.results.map((r) => r.file.name),
            sha256Preview: state.results[0]?.computedSha256,
            timestampMs: Date.now(),
            verified: true
          });
          void notifyTransferEvent(
            'DropLink Receive Complete',
            `Verified & saved ${state.results.length} file(s) from ${state.senderName}.`
          );
          render();
        },
        onError: (msg) => {
          state.errorMsg = msg;
          if (state.receiveStep === 'downloading' || state.receiveStep === 'waiting') {
            state.receiveStep = 'connect';
          }
          render();
        }
      }
    });

    webrtcRxHost = rxHost;
    state.lastReceiveCode = rxHost.state.secretCode;
    state.sessionId = rxHost.state.sessionId;
    state.sessionExpiresAtMs = rxHost.state.expiresAtMs;
    startExpiryTicker();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Could not create Receive session.';
  } finally {
    state.creatingReceiveSession = false;
    render();
  }
}

async function handleGetFileAction(): Promise<void> {
  if (webrtcRxHost?.state.incomingPendingApproval && state.files.length > 0) {
    await handleAcceptAndDownload();
    return;
  }
  if (state.rxOfferTokenInput.trim() && /^\d{6}$/.test(state.codeInput.trim())) {
    await handleGenerateWebRtcReply();
    return;
  }
  if (
    (/^\d{6}$/.test(state.codeInput.trim()) && !state.hostAddress.trim()) ||
    parseManualEndpointInput(getCombinedEndpointInput()).target
  ) {
    await handleReceiveConnect();
    return;
  }
  state.errorMsg = '';
  state.infoMsg = 'Scan the Sender QR code or enter the 6-digit Sender code below to get files.';
  render();
  const codeEl = document.getElementById('receiveCodeInput') as HTMLInputElement | null;
  codeEl?.focus();
}

async function handleReceiveConnect(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  state.storageWarning = '';
  state.storageBlockedError = '';

  const offerFromInput = extractTokenFromInput(state.hostAddress, OFFER_TOKEN_PREFIX, 'o');
  if (offerFromInput) {
    await loadWebRtcOfferIntoReceive(offerFromInput);
    if (/^\d{6}$/.test(state.codeInput.trim())) {
      await handleGenerateWebRtcReply();
    }
    return;
  }

  if (state.rxOfferTokenInput.trim()) {
    await handleGenerateWebRtcReply();
    return;
  }

  // Code-only Website-to-Website connect via Signaling Server or same-browser BroadcastChannel
  const codeOnly = state.codeInput.trim();
  if (!state.hostAddress.trim() && /^\d{6}$/.test(codeOnly)) {
    clearWebRtcReceivePeer();
    clearWebRtcReceiveHost();
    const rxPeer = new WebRtcReceivePeer(
      {
        onManifest: (senderName, files) => {
          state.senderName = senderName;
          state.p2pActive = true;
          state.incomingViaReceiveHost = false;
          const uniqueNames = deduplicateBatchFileNames(files.map((f) => f.name));
          state.files = files.map((f, idx) => ({
            index: f.index,
            name: uniqueNames[idx],
            sizeBytes: f.sizeBytes,
            mimeType: f.mimeType,
            extension: getFileKindAndExtension(uniqueNames[idx], f.mimeType).extension,
            sha256: f.sha256
          }));
          void checkDownloadStorageCapability(state.files).then((cap) => {
            state.storageWarning = cap.warning ?? '';
            state.storageBlockedError = cap.ok ? '' : (cap.error ?? 'Browser cannot store this transfer.');
            state.receiveStep = 'preview';
            void notifyTransferEvent(
              'Incoming DropLink Files',
              `${state.senderName} wants to send ${state.files.length} file(s).`
            );
            render();
          });
        },
        onProgress: (pct, label, done, total, speedBps) => {
          const etaSec = speedBps > 0 ? Math.ceil(Math.max(0, total - done) / speedBps) : 0;
          const stats = `${formatBytes(done)} / ${formatBytes(total)} · ${formatBytes(speedBps)}/s · ~${formatDuration(etaSec)} left`;
          state.receiveStep = 'downloading';
          state.progressPct = pct;
          state.progressLabel = label;
          state.progressStats = stats;
          updateProgressDom(pct, label, stats);
          if (pct === 0 || pct === 100) render();
        },
        onFileSaved: (saved) => {
          handleP2PFileSaved(saved);
        },
        onCompleted: () => {
          const totalBytes = state.results.reduce((s, r) => s + r.file.sizeBytes, 0);
          state.progressPct = 100;
          state.progressLabel = 'Transfer Verified';
          state.progressStats = `${formatBytes(totalBytes)} / ${formatBytes(totalBytes)}`;
          state.receiveStep = 'completed';
          appendHistoryEntry({
            direction: 'received',
            peerName: state.senderName,
            fileCount: state.results.length,
            totalBytes,
            fileNames: state.results.map((r) => r.file.name),
            sha256Preview: state.results[0]?.computedSha256,
            timestampMs: Date.now(),
            verified: true
          });
          render();
        },
        onError: (msg) => {
          state.errorMsg = msg;
          if (state.receiveStep === 'downloading' || state.receiveStep === 'waiting') {
            state.receiveStep = 'connect';
          }
          render();
        }
      },
      (meta) =>
        dynamicBatchOpenWriter
          ? dynamicBatchOpenWriter(meta)
          : Promise.resolve(preopenedWriters.get(meta.index) ?? null)
    );
    webrtcRxPeer = rxPeer;
    try {
      const joined = await rxPeer.connectViaSignaling({
        sixDigitCode: codeOnly,
        peerName: state.peerName,
        signalingClient: getActiveSignalingClient(),
        broadcastSignaling
      });
      state.senderName = joined.senderName;
      state.sessionId = joined.sessionId;
      state.receiveStep = 'waiting';
      state.infoMsg = `Connected to ${joined.senderName}. Waiting for sender approval…`;
      render();
    } catch (err) {
      clearWebRtcReceivePeer();
      state.errorMsg =
        err instanceof Error
          ? err.message
          : 'Could not find a live Send session with that 6-digit code.';
      render();
    }
    return;
  }

  const parsedEndpoint = parseManualEndpointInput(getCombinedEndpointInput());
  if (!parsedEndpoint.target || !parsedEndpoint.hostPort) {
    state.errorMsg =
      parsedEndpoint.rejectedReason ?? 'Scan the Sender QR code, enter the 6-digit code, or enter Android Sender IP.';
    render();
    return;
  }
  state.hostAddress = parsedEndpoint.target.host;
  state.portInput = String(parsedEndpoint.target.port);
  if (parsedEndpoint.target.code && !state.codeInput.trim()) {
    state.codeInput = parsedEndpoint.target.code;
  }

  const code = state.codeInput.trim();
  if (!/^\d{6}$/.test(code)) {
    state.errorMsg = 'Enter the 6-digit transfer code.';
    render();
    return;
  }

  localStorage.setItem(LAST_HOST_STORAGE_KEY, parsedEndpoint.hostPort);

  const probe = await probeLocalNetworkConnection(parsedEndpoint.hostPort, window.location.protocol);
  state.localNetState = probe.state;
  state.localNetMessage = probe.message;

  if (probe.state === 'blocked') {
    openDirectLocalPage(parsedEndpoint.target.baseUrl, 'send');
    return;
  }

  try {
    client.setConnection(parsedEndpoint.target.baseUrl);
    const info = probe.peerInfo ?? (await client.getInfo());
    if (!info.active) {
      state.connectedPeer = null;
      state.errorMsg = 'The sender session is inactive or expired.';
      render();
      return;
    }
    state.connectedPeer = info;
    state.senderName = info.deviceName;
    if (info.sessionId) state.sessionId = info.sessionId;
    state.localNetState = 'connected';
    setSessionRemainingSeconds(info.remainingSec);

    await client.authenticate(
      code,
      state.peerName,
      detectBrowserPlatform(),
      state.sessionId || parsedEndpoint.target.sessionId
    );
    state.receiveStep = 'waiting';
    render();
    scheduleReceiveSessionPoll();
  } catch (err) {
    state.localNetState = 'unavailable';
    state.errorMsg =
      err instanceof Error ? err.message : 'Could not reach sender on your local Wi-Fi network.';
    render();
  }
}

function scheduleReceiveSessionPoll(): void {
  stopPolling();
  const tick = async () => {
    if (state.screen !== 'receive' || state.receiveStep !== 'waiting') return;
    try {
      const session = await client.pollSession();
      state.senderName = session.deviceName || state.senderName;
      if (typeof session.remainingSec === 'number') {
        setSessionRemainingSeconds(session.remainingSec);
      }
      if (
        session.status === 'rejected' ||
        session.status === 'cancelled' ||
        isSessionExpiredState(session.remainingSec ?? null, session.status)
      ) {
        state.receiveStep = 'connect';
        state.errorMsg =
          session.status === 'expired'
            ? 'Sender session expired. Ask the sender for a fresh QR/code.'
            : `Sender ${session.status} the transfer request.`;
        clearPeerSessionState();
        render();
        return;
      }
      if (session.approved) {
        const uniqueNames = deduplicateBatchFileNames(session.files.map((f) => f.name));
        state.files = session.files.map((f, idx) => ({ ...f, name: uniqueNames[idx] }));
        const storageCap = await checkDownloadStorageCapability(state.files);
        state.storageWarning = storageCap.warning ?? '';
        state.storageBlockedError = storageCap.ok
          ? ''
          : (storageCap.error ?? 'Browser cannot store this transfer.');
        state.receiveStep = 'preview';
        void notifyTransferEvent(
          'Incoming DropLink Files',
          `${state.senderName} wants to send ${state.files.length} file(s).`
        );
        render();
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (isSessionExpiredState(null, msg)) {
        state.receiveStep = 'connect';
        state.errorMsg = msg;
        clearPeerSessionState();
        render();
        return;
      }
    }
    pollTimer = window.setTimeout(tick, 950);
  };
  pollTimer = window.setTimeout(tick, 600);
}

async function handleAcceptAndDownload(): Promise<void> {
  if (state.storageBlockedError) {
    state.errorMsg = state.storageBlockedError;
    render();
    return;
  }

  if (state.incomingViaReceiveHost && webrtcRxHost) {
    try {
      await prepareBatchStreamWriters(state.files);
    } catch (err) {
      state.errorMsg = err instanceof Error ? err.message : 'Save location cancelled.';
      render();
      return;
    }
    for (const [idx, writer] of preopenedWriters.entries()) {
      webrtcRxHost.setPreopenedWriter(idx, writer);
    }
    state.errorMsg = '';
    state.receiveStep = 'downloading';
    state.progressPct = 0;
    state.progressLabel = 'Receiving from sender…';
    state.progressStats = '';
    state.isPaused = false;
    state.results = [];
    render();
    webrtcRxHost.approveIncoming();
    return;
  }

  if (state.p2pActive && webrtcRxPeer) {
    try {
      await prepareBatchStreamWriters(state.files);
    } catch (err) {
      state.errorMsg = err instanceof Error ? err.message : 'Save location cancelled.';
      render();
      return;
    }
    for (const [idx, writer] of preopenedWriters.entries()) {
      webrtcRxPeer.setPreopenedWriter(idx, writer);
    }
    state.errorMsg = '';
    state.receiveStep = 'downloading';
    state.progressPct = 0;
    state.progressLabel = 'Requesting files from sender…';
    state.progressStats = '';
    state.isPaused = false;
    state.results = [];
    render();
    webrtcRxPeer.acceptFiles();
    return;
  }

  resetPreopenedWriters();
  state.errorMsg = '';
  state.receiveStep = 'downloading';
  state.progressPct = 0;
  state.progressLabel = 'Starting local transfer…';
  state.progressStats = '';
  state.isPaused = false;
  state.results = [];
  render();

  await client.sendReceiverAction('accept');
  const totalBytes = state.files.reduce((acc, f) => acc + f.sizeBytes, 0);
  let bytesCompleted = 0;
  const startedAt = Date.now();

  try {
    for (const file of state.files) {
      state.progressLabel = `Downloading ${file.name}`;
      updateProgressDom(
        totalBytes > 0 ? Math.round((bytesCompleted / totalBytes) * 100) : 100,
        state.progressLabel,
        `${formatBytes(bytesCompleted)} / ${formatBytes(totalBytes)}`
      );

      const result = await client.downloadFile(file, totalBytes, bytesCompleted, startedAt, (p) => {
        const pct =
          p.totalBytes > 0 ? Math.min(100, Math.round((p.bytesDone / p.totalBytes) * 100)) : 100;
        const stats = `${formatBytes(p.bytesDone)} / ${formatBytes(p.totalBytes)} · ${formatBytes(p.speedBps)}/s · ~${formatDuration(p.etaSeconds)} left`;
        state.progressPct = pct;
        state.progressLabel = `Downloading ${p.fileName}`;
        state.progressStats = stats;
        updateProgressDom(pct, state.progressLabel, stats);
      });

      bytesCompleted += file.sizeBytes;
      state.results.push(result);

      if (result.blob) {
        triggerBlobDownload(result.blob, file.name);
      }
    }

    await client.sendReceiverAction('complete');
    state.progressPct = 100;
    state.progressLabel = 'Transfer Verified';
    state.progressStats = `${formatBytes(totalBytes)} / ${formatBytes(totalBytes)}`;
    state.receiveStep = 'completed';
    appendHistoryEntry({
      direction: 'received',
      peerName: state.senderName,
      fileCount: state.results.length,
      totalBytes,
      fileNames: state.results.map((r) => r.file.name),
      sha256Preview: state.results[0]?.computedSha256,
      timestampMs: Date.now(),
      verified: state.results.every((r) => r.sha256Verified)
    });
    void notifyTransferEvent(
      'DropLink Receive Complete',
      `Verified & saved ${state.results.length} file(s) from ${state.senderName}.`
    );
    render();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Transfer interrupted';
    state.receiveStep = 'preview';
    render();
  }
}

function renderReceiveScreen(): HTMLElement {
  const shell = el('div', { className: 'android-shell col-gap-16' });

  // Matches ReceiveScreen.kt lines 171-204: Back + Receive Files, WifiStatusPill directly underneath
  shell.append(
    el(
      'header',
      { className: 'col-gap-12', style: 'gap:10px;' },
      el(
        'div',
        { className: 'subscreen-title-group' },
        renderCircleBackButton(() => {
          clearPeerSessionState();
          state.receiveStep = 'connect';
          navigateTo('home');
        }),
        el('h1', { className: 'screen-title' }, 'Receive Files')
      ),
      el('div', undefined, renderWifiStatusPill())
    )
  );

  if (state.errorMsg) {
    shell.append(
      el(
        'div',
        { className: 'glass-card tint-error compact' },
        el('p', { className: 'body-medium', style: 'color:var(--error);' }, state.errorMsg)
      )
    );
  }
  if (state.infoMsg) {
    shell.append(
      el(
        'div',
        { className: 'glass-card tint-ok compact' },
        el('p', { className: 'body-medium', style: 'color:var(--success);' }, state.infoMsg)
      )
    );
  }

  const parsedManual = parseManualEndpointInput(getCombinedEndpointInput());
  const caps = getBrowserCapabilities();
  const savedHost = localStorage.getItem(LAST_HOST_STORAGE_KEY);

  if (state.receiveStep === 'waiting') {
    shell.append(
      el(
        'section',
        { className: 'glass-card elevated col-gap-12', 'aria-live': 'polite' },
        el(
          'div',
          { className: 'row-center', style: 'gap:14px;' },
          el('div', { className: 'spinner' }),
          el(
            'div',
            undefined,
            el('h2', { className: 'card-title' }, 'Waiting for Sender Approval'),
            el(
              'p',
              { className: 'body-medium' },
              `Connected to ${state.senderName}. Ask sender to tap Approve.`
            )
          )
        ),
        el(
          'button',
          {
            className: 'm3-btn m3-btn-outlined full',
            onClick: async () => {
              stopPolling();
              if (webrtcRxPeer) {
                webrtcRxPeer.cancel();
              } else {
                await client.sendReceiverAction('cancel');
              }
              clearPeerSessionState();
              state.receiveStep = 'connect';
              render();
              void handleCreateWebReceiveSession();
            }
          },
          'Cancel'
        )
      )
    );
  } else if (state.receiveStep === 'preview') {
    const total = state.files.reduce((acc, f) => acc + f.sizeBytes, 0);
    shell.append(
      el(
        'section',
        { className: 'glass-card elevated col-gap-12' },
        el(
          'div',
          undefined,
          el('h2', { className: 'card-title' }, `Incoming from ${state.senderName}`),
          el('div', { style: 'height:4px;' }),
          el(
            'div',
            { className: 'label-large', style: 'color:var(--accent);' },
            `${state.files.length} file(s) · ${formatBytes(total)}`
          )
        ),
        state.storageBlockedError
          ? el(
              'div',
              { className: 'glass-card tint-error compact' },
              el('p', { className: 'body-medium', style: 'color:var(--error);' }, state.storageBlockedError)
            )
          : null,
        state.storageWarning
          ? el(
              'div',
              { className: 'glass-card tint-warn compact' },
              el('p', { className: 'body-medium' }, state.storageWarning)
            )
          : null,
        el(
          'div',
          { className: 'col-gap-8' },
          ...state.files.map((f) => {
            const { kind } = getFileKindAndExtension(f.name, f.mimeType);
            return el(
              'div',
              { className: 'selected-row' },
              el('div', { className: 'file-type-badge' }, createUiIcon(kind, 22)),
              el(
                'div',
                { className: 'file-row-text' },
                el('div', { className: 'file-row-name' }, f.name),
                el('div', { className: 'file-row-meta' }, `${formatBytes(f.sizeBytes)} · ${f.mimeType}`)
              )
            );
          })
        ),
        el(
          'div',
          { className: 'btn-pair' },
          el(
            'button',
            {
              className: 'm3-btn m3-btn-error-outlined',
              onClick: async () => {
                if (state.incomingViaReceiveHost && webrtcRxHost) {
                  webrtcRxHost.rejectIncoming();
                } else if (state.p2pActive && webrtcRxPeer) {
                  webrtcRxPeer.rejectFiles();
                } else {
                  await client.sendReceiverAction('reject');
                }
                clearPeerSessionState();
                state.receiveStep = 'connect';
                render();
                void handleCreateWebReceiveSession();
              }
            },
            'Reject'
          ),
          el(
            'button',
            {
              id: 'acceptAndSaveBtn',
              className: 'm3-btn m3-btn-filled',
              disabled: Boolean(state.storageBlockedError),
              onClick: () => void handleAcceptAndDownload()
            },
            'Accept & Save'
          )
        )
      )
    );
  } else if (state.receiveStep === 'downloading') {
    shell.append(
      renderTransferProgressCard({
        phaseLabel: state.isPaused ? 'Paused' : state.progressLabel || 'Transferring…',
        phaseTone: state.isPaused ? 'warn' : 'accent',
        pct: state.progressPct,
        statusMessage: state.progressLabel,
        statsText: state.progressStats,
        active: true,
        isPaused: state.isPaused,
        completed: false,
        onTogglePause: async () => {
          state.isPaused = !state.isPaused;
          if (state.incomingViaReceiveHost && webrtcRxHost) {
            webrtcRxHost.setPaused(state.isPaused);
          } else if (state.p2pActive && webrtcRxPeer) {
            webrtcRxPeer.setPaused(state.isPaused);
          } else {
            client.setPaused(state.isPaused);
            await client.sendReceiverAction(state.isPaused ? 'pause' : 'resume');
          }
          render();
        },
        onCancel: async () => {
          if (state.incomingViaReceiveHost && webrtcRxHost) {
            webrtcRxHost.cancel();
          } else if (state.p2pActive && webrtcRxPeer) {
            webrtcRxPeer.cancel();
          } else {
            client.cancelActive();
            await client.sendReceiverAction('cancel');
          }
          clearPeerSessionState();
          state.receiveStep = 'connect';
          render();
          void handleCreateWebReceiveSession();
        }
      })
    );
  } else if (state.receiveStep === 'completed') {
    shell.append(
      renderTransferProgressCard({
        phaseLabel: 'Transfer Verified',
        phaseTone: 'ok',
        pct: 100,
        statusMessage: 'All files verified & saved',
        statsText: state.progressStats,
        active: false,
        isPaused: false,
        completed: true
      }),
      el(
        'section',
        { className: 'glass-card col-gap-12' },
        el('h2', { className: 'card-title' }, 'Received Files'),
        el(
          'div',
          { className: 'col-gap-8' },
          ...state.results.map((r, idx) => {
            const { kind } = getFileKindAndExtension(r.file.name, r.file.mimeType);
            return el(
              'div',
              { className: 'selected-row' },
              el('div', { className: 'file-type-badge' }, createUiIcon(kind, 22)),
              el(
                'div',
                { className: 'file-row-text' },
                el('div', { className: 'file-row-name' }, r.file.name),
                el(
                  'div',
                  { className: 'file-row-meta', style: 'color:var(--success);' },
                  `${formatBytes(r.file.sizeBytes)} · SHA-256 Verified`
                )
              ),
              r.blob
                ? el(
                    'button',
                    {
                      id: `downloadReceivedFileBtn-${idx}`,
                      className: 'm3-btn m3-btn-filled sm',
                      style: 'min-height:48px;flex-shrink:0;',
                      onClick: () => {
                        if (r.blob) {
                          triggerBlobDownload(r.blob, r.file.name);
                          showToast(`Downloading ${r.file.name}`);
                        }
                      }
                    },
                    createUiIcon('receive', 16),
                    'Download File'
                  )
                : el('span', { className: 'status-chip' }, 'Saved to Disk')
            );
          })
        )
      ),
      el(
        'button',
        {
          className: 'm3-btn m3-btn-filled full',
          onClick: () => {
            clearPeerSessionState();
            state.receiveStep = 'connect';
            state.codeInput = '';
            state.results = [];
            render();
            void handleCreateWebReceiveSession();
          }
        },
        'Receive More Files'
      )
    );
  } else {
    // 1. Live Receive Session Card (QR + unique 6-digit Receive Code + honest Session URL, ZERO fake IP:Port)
    const activeRxHost = webrtcRxHost?.state;
    const remRxSession = getRemainingSessionSec();
    const rxSessionCard = el('section', { id: 'receiveSessionReadyCard', className: 'glass-card elevated col-gap-12' });

    if (state.creatingReceiveSession) {
      rxSessionCard.append(
        el(
          'div',
          { className: 'row-center', style: 'gap:12px;' },
          el('div', { className: 'spinner' }),
          el(
            'div',
            undefined,
            el('h2', { className: 'card-title' }, 'Creating Receive Session…'),
            el('p', { className: 'body-medium' }, 'Generating Receive QR code, 6-digit Receive Code, and P2P channel.')
          )
        )
      );
    } else if (!activeRxHost) {
      rxSessionCard.append(
        el('h2', { className: 'card-title' }, 'Receive Session Ready'),
        el('p', { className: 'body-medium' }, 'Generate a Receive QR code & 6-digit Receive Code for a sender to push files to you.'),
        el(
          'button',
          {
            id: 'retryGenerateReceiveQrBtn',
            className: 'm3-btn m3-btn-filled full',
            onClick: () => void handleCreateWebReceiveSession()
          },
          'Generate Receive QR & Code'
        )
      );
    } else {
      const rxReplyInput = el('input', {
        id: 'rxSenderReplyInput',
        className: 'm3-input mono',
        type: 'text',
        placeholder: 'Paste sender reply token (dla1:...)',
        value: state.rxSenderReplyInput,
        'aria-label': 'Sender Reply Token'
      }) as HTMLInputElement;
      rxReplyInput.addEventListener('input', () => {
        state.rxSenderReplyInput = rxReplyInput.value;
      });

      const manualRxReplyDetails = el('details', { className: 'secondary-details' });
      manualRxReplyDetails.append(
        el('summary', { className: 'label-medium' }, 'Offline / Manual Sender Reply QR (optional fallback)'),
        el(
          'div',
          { className: 'col-gap-8', style: 'margin-top:10px;' },
          el(
            'button',
            {
              id: 'scanRxReplyQrBtn',
              className: 'm3-btn m3-btn-outlined sm full',
              onClick: () => void startQrFor('rx-reply')
            },
            createUiIcon('qr', 17),
            state.scannerActive && state.scannerTarget === 'receive' ? 'Stop Camera' : 'Scan Sender Reply QR'
          ),
          rxReplyInput,
          el(
            'button',
            {
              id: 'acceptSenderReplyBtn',
              className: 'm3-btn m3-btn-outlined sm full',
              onClick: async () => {
                if (!webrtcRxHost) return;
                try {
                  await webrtcRxHost.acceptSenderReplyToken(state.rxSenderReplyInput);
                  state.rxSenderReplyInput = '';
                  state.infoMsg = 'Sender paired! Waiting for file list…';
                  render();
                } catch (err) {
                  state.errorMsg = err instanceof Error ? err.message : 'Invalid sender reply token.';
                  render();
                }
              }
            },
            'Pair Sender'
          )
        )
      );

      rxSessionCard.append(
        el(
          'div',
          { className: 'row-between' },
          el('h2', { className: 'card-title' }, 'Receive Session Ready'),
          el(
            'div',
            { className: 'row-center', style: 'gap:8px;' },
            remRxSession !== null
              ? el(
                  'div',
                  { className: 'row-center', style: 'gap:4px;color:var(--accent);' },
                  createUiIcon('timer', 15),
                  el('span', { id: 'sessionExpiryText', className: 'mono', style: 'font-size:12.5px;font-weight:600;' }, formatDuration(remRxSession))
                )
              : null,
            el('span', { className: 'status-chip' }, activeRxHost.signalingMode === 'http+local' ? 'Signaling Ready' : 'WebRTC P2P')
          )
        ),
        el(
          'div',
          { className: 'qr-frame' },
          el('img', {
            id: 'generatedReceiveQrImg',
            className: 'generated-qr-img',
            src: activeRxHost.qrDataUrl,
            alt: `DropLink receive QR code for code ${activeRxHost.secretCode}`,
            width: '216',
            height: '216'
          })
        ),
        el(
          'p',
          { className: 'label-medium', style: 'text-align:center;' },
          'Ask the sender to scan this Receive QR or enter your 6-digit Receive Code.'
        ),
        el('div', { className: 'label-large', style: 'text-align:center;' }, 'Generated 6-Digit Receive Code'),
        renderReadOnlySixDigitCode(activeRxHost.secretCode),
        el(
          'div',
          { className: 'network-ip-panel' },
          el('div', { className: 'label-medium' }, 'Session ID & URL (WebRTC Peer Session)'),
          el(
            'div',
            { id: 'receiveSessionIdValue', className: 'mono session-url-text' },
            `ID: ${activeRxHost.sessionId}`
          ),
          el(
            'div',
            { id: 'receiveSessionUrlValue', className: 'mono session-url-text', style: 'color:var(--text-secondary);' },
            activeRxHost.shareUrl.length > 96
              ? `${activeRxHost.shareUrl.slice(0, 96)}…`
              : activeRxHost.shareUrl
          ),
          el('div', { className: 'label-medium', style: 'color:var(--accent);margin-top:2px;' }, activeRxHost.signalingStatus)
        ),
        el(
          'div',
          { className: 'btn-pair' },
          el(
            'button',
            {
              id: 'copyReceiveCodeBtn',
              className: 'm3-btn m3-btn-outlined sm',
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(activeRxHost.secretCode);
                  showToast(`Copied Receive Code ${activeRxHost.secretCode}`);
                } catch {
                  state.infoMsg = `6-digit Receive Code: ${activeRxHost.secretCode}`;
                  render();
                }
              }
            },
            createUiIcon('copy', 15),
            'Copy Code'
          ),
          el(
            'button',
            {
              id: 'regenerateReceiveSessionBtn',
              className: 'm3-btn m3-btn-outlined sm',
              onClick: () => void handleCreateWebReceiveSession()
            },
            createUiIcon('refresh', 15),
            'New Code & QR'
          )
        ),
        manualRxReplyDetails
      );
    }

    shell.append(
      rxSessionCard,
      el(
        'button',
        {
          id: 'getFileBtn',
          className: 'm3-btn m3-btn-filled lg full get-file-cta',
          onClick: () => void handleGetFileAction()
        },
        createUiIcon('receive', 22),
        'GET FILE'
      ),
      el(
        'button',
        {
          id: 'scanSenderQrBtn',
          className: 'm3-btn m3-btn-outlined lg full',
          onClick: () => void startQrFor('receive')
        },
        createUiIcon('qr', 20),
        state.scannerActive && state.scannerTarget === 'receive' ? 'Stop Camera' : 'Scan QR Code'
      )
    );

    if (state.scannerActive && state.scannerTarget === 'receive') {
      shell.append(
        el(
          'div',
          { className: 'glass-card elevated col-gap-12' },
          el(
            'div',
            { className: 'scanner-box' },
            el('video', {
              id: 'qrVideo',
              className: 'scanner-video',
              muted: true,
              playsinline: true,
              autoplay: true
            })
          ),
          el(
            'button',
            {
              className: 'm3-btn m3-btn-error-outlined full sm',
              onClick: () => {
                stopScanner();
                render();
              }
            },
            'Stop Camera'
          )
        )
      );
    }

    if (state.cameraPerm === 'denied') {
      shell.append(
        el(
          'div',
          { className: 'glass-card tint-warn compact' },
          el(
            'p',
            { className: 'label-medium' },
            'Camera blocked: allow Camera in browser site settings (padlock or "aA"), or enter the 6-digit code and IP below.'
          )
        )
      );
    }

    if (state.rxOfferTokenInput.trim()) {
      const remRx = getRemainingSessionSec();
      const offerCard = el(
        'section',
        { id: 'rxOfferCard', className: 'glass-card elevated col-gap-12' },
        el(
          'div',
          { className: 'row-between' },
          el(
            'div',
            undefined,
            el('h2', { className: 'card-title' }, `Incoming Offer · ${state.rxOfferedSenderName || 'Web Sender'}`),
            el(
              'p',
              { className: 'label-medium mono', style: 'margin-top:2px;' },
              state.rxOfferedHostIp ? `Sender Wi-Fi IP: ${state.rxOfferedHostIp}` : 'Direct Local Wi-Fi WebRTC'
            )
          ),
          remRx !== null
            ? el(
                'span',
                { id: 'sessionExpiryText', className: 'mono', style: 'font-size:12.5px;color:var(--accent);font-weight:600;' },
                formatDuration(remRx)
              )
            : null
        ),
        el('div', { className: 'label-large' }, 'Enter 6-Digit Code from Sender'),
        renderSixDigitCodeInput('receiveCodeInput'),
        el(
          'button',
          {
            id: 'generateReplyBtn',
            className: 'm3-btn m3-btn-filled full',
            disabled: state.rxCreatingReply,
            onClick: () => void handleGenerateWebRtcReply()
          },
          state.rxCreatingReply ? 'Generating Reply QR…' : 'Generate Reply & Connect'
        )
      );

      if (state.rxGeneratedReplyToken) {
        offerCard.append(
          el(
            'div',
            { className: 'qr-frame' },
            el('img', {
              id: 'rxReplyQrImg',
              className: 'generated-qr-img',
              src: state.rxGeneratedReplyQr,
              alt: 'DropLink Receiver Reply QR',
              width: '216',
              height: '216'
            })
          ),
          el(
            'p',
            { className: 'label-medium', style: 'text-align:center;' },
            'Show this Reply QR to the sender (tap Scan Receiver Reply QR on Sender), or copy the reply code below:'
          ),
          el(
            'button',
            {
              className: 'm3-btn m3-btn-outlined sm full',
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(state.rxGeneratedReplyToken);
                  showToast('Copied receiver reply code');
                } catch {
                  state.infoMsg = state.rxGeneratedReplyToken;
                  render();
                }
              }
            },
            createUiIcon('copy', 15),
            'Copy Reply Code'
          )
        );
      }

      offerCard.append(
        el(
          'button',
          {
            className: 'text-btn',
            onClick: () => {
              clearWebRtcReceivePeer();
              state.rxOfferTokenInput = '';
              state.rxOfferedSenderName = '';
              state.rxOfferedHostIp = '';
              render();
            }
          },
          'Clear Web Offer'
        )
      );

      shell.append(offerCard);
    }

    // Nearby on Wi-Fi Card (honest browser discovery note + quick-select last host if any)
    const nearbyCard = el(
      'section',
      { className: 'glass-card col-gap-12' },
      el(
        'div',
        { className: 'row-between' },
        el(
          'div',
          undefined,
          el('h2', { className: 'card-title' }, 'Direct P2P Pairing'),
          el(
            'p',
            { className: 'label-medium' },
            'Website-to-Website transfers pair directly via QR or 6-digit code — no IP required. Optional Android LAN IP below.'
          )
        ),
        el(
          'button',
          {
            className: 'row-icon-btn',
            'aria-label': 'Check nearby Wi-Fi host',
            onClick: () => {
              if (getCombinedEndpointInput()) {
                void runConnectionCheck('send');
              } else {
                showToast('Enter sender IP below to check connection');
              }
            }
          },
          el('span', { style: 'color:var(--accent);display:grid;place-items:center;' }, createUiIcon('refresh', 20))
        )
      )
    );

    if (savedHost) {
      const parsedSaved = splitStoredHostPort(savedHost);
      const isSelected =
        state.hostAddress.trim() === parsedSaved.host &&
        state.portInput.trim() === parsedSaved.port;
      nearbyCard.append(
        el(
          'button',
          {
            className: 'selected-row',
            style: isSelected
              ? 'border-color:var(--accent);background:var(--accent-soft);cursor:pointer;text-align:left;width:100%;'
              : 'cursor:pointer;text-align:left;width:100%;',
            onClick: () => {
              state.hostAddress = parsedSaved.host;
              state.portInput = parsedSaved.port;
              render();
            }
          },
          el('span', { style: 'color:var(--accent);display:grid;place-items:center;' }, createUiIcon('devices', 22)),
          el(
            'div',
            { className: 'file-row-text' },
            el('div', { className: 'file-row-name' }, 'Recent DropLink Host'),
            el('div', { className: 'file-row-meta' }, `${parsedSaved.host}:${parsedSaved.port}`)
          ),
          isSelected
            ? el('span', { className: 'label-medium', style: 'color:var(--accent);' }, 'Selected')
            : null
        )
      );
    }

    shell.append(nearbyCard);

    // Enter 6-Digit Code Card
    const hostInputEl = el('input', {
      className: 'm3-input',
      type: 'text',
      placeholder: '192.168.1.x or Offer Link (dlo1:...)',
      value: state.hostAddress,
      'aria-label': 'Sender Local IP or Offer Link'
    }) as HTMLInputElement;
    hostInputEl.addEventListener('input', () => {
      const val = hostInputEl.value;
      const offerTok = extractTokenFromInput(val, OFFER_TOKEN_PREFIX, 'o');
      if (offerTok) {
        state.hostAddress = '';
        void loadWebRtcOfferIntoReceive(offerTok);
        return;
      }
      const parsed = parseDropLinkUrl(val.trim());
      if (parsed) {
        state.hostAddress = parsed.host;
        state.portInput = String(parsed.port);
        if (parsed.code) state.codeInput = parsed.code;
        render();
        return;
      }
      state.hostAddress = val;
    });

    const portInputEl = el('input', {
      className: 'm3-input',
      type: 'tel',
      inputmode: 'numeric',
      maxlength: '5',
      value: state.portInput,
      'aria-label': 'Port'
    }) as HTMLInputElement;
    portInputEl.addEventListener('input', () => {
      const digits = portInputEl.value.replace(/\D/g, '').slice(0, 5);
      portInputEl.value = digits;
      state.portInput = digits;
    });

    const androidRxEndpointDetails = el('details', { className: 'secondary-details' });
    androidRxEndpointDetails.append(
      el('summary', { className: 'label-medium' }, 'Android Sender IP & Port (optional for LAN APK)'),
      el(
        'div',
        { className: 'm3-field-grid', style: 'margin-top:10px;' },
        el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Sender IP or Offer Link'), hostInputEl),
        el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Port'), portInputEl)
      )
    );

    const manualCard = el(
      'section',
      { id: 'connectToSenderCard', className: 'glass-card elevated col-gap-12' },
      el('h2', { className: 'card-title' }, 'Enter 6-Digit Code'),
      el('p', { className: 'label-medium' }, 'Enter the 6-digit Sender code to connect over P2P WebRTC or local Wi-Fi.'),
      renderSixDigitCodeInput('receiveCodeInput'),
      androidRxEndpointDetails,
      el(
        'button',
        {
          id: 'connectAndReceiveBtn',
          className: 'm3-btn m3-btn-filled full',
          onClick: () => void handleReceiveConnect()
        },
        'Connect & Receive'
      )
    );

    shell.append(manualCard);

    // Browser Receive Mode Info Card
    shell.append(
      el(
        'section',
        { className: 'glass-card col-gap-8' },
        el('h2', { className: 'card-title' }, 'Local Wi-Fi Receive Mode'),
        el(
          'p',
          { className: 'label-medium' },
          'Supports direct Android-to-Web Wi-Fi transfers as well as Browser-to-Browser WebRTC QR & 6-digit code pairing.'
        ),
        el(
          'div',
          { className: 'perm-status-row', style: 'margin-top:4px;' },
          el('span', { className: 'label-medium' }, 'Save Method'),
          el(
            'span',
            {
              className: 'label-large',
              style: caps.fileSystemSaveAvailable ? 'color:var(--success);' : 'color:var(--accent);'
            },
            caps.fileSystemSaveAvailable ? 'Direct Disk Streaming' : 'Browser Download (250 MB cap)'
          )
        ),
        el(
          'p',
          { className: 'label-medium' },
          'iPhone Safari: keep this tab open and screen awake while files are transferring.'
        )
      )
    );
  }

  return shell;
}

/* ==================== 4. HISTORY SCREEN (1:1 Android HistoryScreen.kt) ==================== */

function renderHistoryScreen(): HTMLElement {
  const shell = el('div', { className: 'android-shell col-gap-16' });

  const filtered = state.history.filter((rec) => {
    if (state.historyFilter === 1) return rec.direction === 'sent';
    if (state.historyFilter === 2) return rec.direction === 'received';
    return true;
  });

  if (state.confirmClearHistory) {
    shell.append(
      el(
        'div',
        { className: 'dialog-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Clear Transfer History' },
        el(
          'div',
          { className: 'dialog-surface' },
          el('h2', { className: 'card-title', style: 'font-size:18px;' }, 'Clear Transfer History'),
          el(
            'p',
            { className: 'body-medium' },
            'Remove all transfer log entries from this browser? Downloaded files on your device are not deleted.'
          ),
          el(
            'div',
            { className: 'dialog-actions' },
            el(
              'button',
              {
                className: 'text-btn',
                onClick: () => {
                  state.confirmClearHistory = false;
                  render();
                }
              },
              'Cancel'
            ),
            el(
              'button',
              {
                className: 'text-btn error',
                onClick: () => {
                  state.history = [];
                  state.confirmClearHistory = false;
                  localStorage.removeItem(HISTORY_STORAGE_KEY);
                  showToast('Transfer history cleared');
                }
              },
              'Clear All'
            )
          )
        )
      )
    );
  }

  shell.append(
    el(
      'header',
      { className: 'subscreen-header-row' },
      el(
        'div',
        { className: 'subscreen-title-group' },
        renderCircleBackButton(() => navigateTo('home')),
        el('h1', { className: 'screen-title' }, 'Transfer History')
      ),
      state.history.length > 0
        ? el(
            'button',
            {
              className: 'circle-glass-btn danger',
              'aria-label': 'Clear history',
              onClick: () => {
                state.confirmClearHistory = true;
                render();
              }
            },
            createUiIcon('trash', 20)
          )
        : null
    )
  );

  // Storage pill card matching HistoryScreen.kt lines 150-166
  shell.append(
    el(
      'section',
      { className: 'glass-card compact' },
      el(
        'div',
        { className: 'row-between' },
        el(
          'div',
          { className: 'row-center', style: 'gap:8px;' },
          el('span', { style: 'color:var(--accent);display:grid;place-items:center;' }, createUiIcon('storage', 18)),
          el('span', { className: 'label-large' }, 'Browser Free Storage')
        ),
        el('span', { className: 'label-large', style: 'color:var(--accent);' }, state.storageEstimateText)
      )
    )
  );

  // Segmented Filter Pills ("All", "Sent", "Received")
  shell.append(
    el(
      'div',
      { className: 'segmented-pill', role: 'tablist', 'aria-label': 'Filter transfer history' },
      ...(['All', 'Sent', 'Received'] as const).map((label, idx) =>
        el(
          'button',
          {
            className: state.historyFilter === idx ? 'segmented-item active' : 'segmented-item',
            role: 'tab',
            'aria-selected': state.historyFilter === idx ? 'true' : 'false',
            onClick: () => {
              state.historyFilter = idx as 0 | 1 | 2;
              render();
            }
          },
          label
        )
      )
    )
  );

  if (filtered.length === 0) {
    shell.append(
      el(
        'section',
        { className: 'glass-card' },
        el(
          'div',
          { style: 'display:flex;flex-direction:column;align-items:center;text-align:center;padding:28px 8px;' },
          el('span', { style: 'color:var(--text-secondary);opacity:0.5;display:grid;place-items:center;' }, createUiIcon('history', 44)),
          el('div', { style: 'height:10px;' }),
          el('h2', { className: 'card-title' }, 'No Transfers Yet'),
          el('div', { style: 'height:4px;' }),
          el('p', { className: 'body-medium' }, 'Completed local Wi-Fi sends and receives will appear here.')
        )
      )
    );
  } else {
    const list = el('div', { className: 'col-gap-12', style: 'gap:10px;' });
    for (const rec of filtered) {
      const dateStr = new Date(rec.timestampMs).toLocaleString(undefined, {
        dateStyle: 'short',
        timeStyle: 'short'
      });
      const titleText =
        rec.fileNames.length === 1
          ? rec.fileNames[0]
          : rec.fileNames.length > 1
            ? `${rec.fileNames[0]} +${rec.fileNames.length - 1} more`
            : `${rec.fileCount} file(s)`;

      list.append(
        el(
          'article',
          { className: 'glass-card compact' },
          el(
            'div',
            { className: 'row-between' },
            el(
              'div',
              { className: 'row-center', style: 'gap:12px;flex:1;min-width:0;' },
              el(
                'div',
                { className: rec.direction === 'sent' ? 'history-dir-tile sent' : 'history-dir-tile received' },
                createUiIcon(rec.direction === 'sent' ? 'send' : 'receive', 20)
              ),
              el(
                'div',
                { className: 'file-row-text' },
                el('div', { className: 'file-row-name', style: 'font-size:16px;font-weight:600;' }, titleText),
                el(
                  'div',
                  { className: 'file-row-meta' },
                  `${formatBytes(rec.totalBytes)} · ${rec.peerName} · ${dateStr}`
                ),
                rec.sha256Preview
                  ? el(
                      'div',
                      {
                        className: 'mono',
                        style: `font-size:11px;margin-top:2px;color:${rec.verified ? 'var(--success)' : 'var(--text-secondary)'};`
                      },
                      `SHA-256: ${rec.sha256Preview.slice(0, 12)}…`
                    )
                  : null
              )
            ),
            el(
              'button',
              {
                className: 'row-icon-btn',
                'aria-label': 'Delete entry',
                onClick: () => {
                  state.history = state.history.filter((x) => x.id !== rec.id);
                  persistHistory(state.history);
                  render();
                }
              },
              el('span', { style: 'color:var(--error);display:grid;place-items:center;' }, createUiIcon('trash', 19))
            )
          )
        )
      );
    }
    shell.append(list);
  }

  return shell;
}

/* ==================== 5. SETTINGS SCREEN (1:1 Android SettingsScreen.kt) ==================== */

function buildSettingsReleaseContent(): HTMLElement {
  const rel = state.androidRelease;
  const wrap = el(
    'div',
    { className: 'col-gap-8' },
    el('div', { className: 'label-large' }, 'Android Companion App'),
    el('p', { className: 'label-medium' }, rel.message),
    rel.sha256
      ? el(
          'div',
          { className: 'mono', style: 'font-size:11px;color:var(--success);overflow-wrap:anywhere;' },
          `SHA-256: ${rel.sha256.slice(0, 24)}…`
        )
      : null,
    el(
      'div',
      { className: 'btn-pair', style: 'margin-top:4px;' },
      rel.status === 'available' && rel.apkUrl
        ? el(
            'a',
            {
              className: 'm3-btn m3-btn-filled sm',
              href: rel.apkUrl,
              download: rel.apkName ?? 'DropLink.apk',
              rel: 'noopener noreferrer'
            },
            createUiIcon('download', 17),
            `Download APK (${rel.tagName ?? 'Latest'})`
          )
        : el(
            'a',
            {
              className: 'm3-btn m3-btn-outlined sm',
              href: rel.releaseUrl,
              target: '_blank',
              rel: 'noopener noreferrer'
            },
            createUiIcon('download', 17),
            'GitHub Releases'
          ),
      el(
        'button',
        {
          className: 'm3-btn m3-btn-outlined sm',
          onClick: () => void refreshAndroidReleaseStatus(true)
        },
        createUiIcon('refresh', 16),
        'Refresh'
      )
    )
  );
  return wrap;
}

function renderSettingsScreen(): HTMLElement {
  const shell = el('div', { className: 'android-shell col-gap-16' });

  shell.append(
    el(
      'header',
      { className: 'subscreen-title-group' },
      renderCircleBackButton(() => navigateTo('home')),
      el('h1', { className: 'screen-title' }, 'Settings')
    )
  );

  if (state.errorMsg) {
    shell.append(
      el(
        'div',
        { className: 'glass-card tint-error compact' },
        el('p', { className: 'body-medium', style: 'color:var(--error);' }, state.errorMsg)
      )
    );
  }
  if (state.infoMsg) {
    shell.append(
      el(
        'div',
        { className: 'glass-card tint-ok compact' },
        el('p', { className: 'body-medium', style: 'color:var(--success);' }, state.infoMsg)
      )
    );
  }

  // 1. Device Identity Card (Matches SettingsScreen.kt lines 116-150)
  const nameInput = el('input', {
    className: 'm3-input',
    type: 'text',
    maxlength: '32',
    value: state.peerNameDraft,
    'aria-label': 'Device Name'
  }) as HTMLInputElement;
  nameInput.addEventListener('input', () => {
    state.peerNameDraft = nameInput.value.slice(0, 32);
  });

  shell.append(
    el(
      'section',
      { className: 'glass-card elevated col-gap-8' },
      el('h2', { className: 'card-title' }, 'Device Identity'),
      el('p', { className: 'body-medium' }, 'Uses your device name on local Wi-Fi.'),
      el(
        'div',
        { className: 'row-center', style: 'margin-top:4px;align-items:flex-end;' },
        el(
          'div',
          { className: 'm3-field', style: 'flex:1;' },
          el('label', { className: 'm3-field-label' }, 'Device Name'),
          nameInput
        ),
        el(
          'button',
          {
            className: 'm3-btn m3-btn-filled',
            style: 'height:52px;border-radius:16px;',
            onClick: () => {
              const clean = state.peerNameDraft.trim() || detectBrowserPlatform();
              state.peerName = clean;
              state.peerNameDraft = clean;
              localStorage.setItem(PEER_NAME_STORAGE_KEY, clean);
              showToast('Device name saved');
            }
          },
          'Save'
        )
      )
    )
  );

  // 2. Appearance Card (Matches SettingsScreen.kt: Auto / Light / Dark)
  const themeOptions: Array<{ pref: ThemeMode; label: string }> = [
    { pref: 'system', label: 'Auto' },
    { pref: 'light', label: 'Light' },
    { pref: 'dark', label: 'Dark' }
  ];
  shell.append(
    el(
      'section',
      { className: 'glass-card col-gap-12' },
      el('h2', { className: 'card-title' }, 'Appearance'),
      el(
        'div',
        { className: 'segmented-pill', role: 'radiogroup', 'aria-label': 'Appearance theme' },
        ...themeOptions.map((opt) =>
          el(
            'button',
            {
              className: state.theme === opt.pref ? 'segmented-item active' : 'segmented-item',
              role: 'radio',
              'aria-checked': state.theme === opt.pref ? 'true' : 'false',
              onClick: () => {
                state.theme = opt.pref;
                localStorage.setItem(THEME_STORAGE_KEY, opt.pref);
                applyTheme(opt.pref);
                render();
              }
            },
            opt.label
          )
        )
      )
    )
  );

  // 3. Permissions Status Card (Matches SettingsScreen.kt lines 192-201)
  const netOk = state.localNetState === 'connected' || state.localNetState === 'idle';
  const netStatusLabel =
    state.localNetState === 'connected'
      ? 'Connected'
      : state.localNetState === 'blocked'
        ? 'Direct Link'
        : state.localNetState === 'unavailable'
          ? 'Offline'
          : 'Ready';

  const camOk = state.cameraPerm === 'granted';
  const camLabel =
    state.cameraPerm === 'granted'
      ? 'Granted'
      : state.cameraPerm === 'denied'
        ? 'Blocked'
        : state.cameraPerm === 'unavailable'
          ? 'Unavailable'
          : 'Asked on scan';

  const notifOk = state.notifPerm === 'granted';
  const notifLabel =
    state.notifPerm === 'granted'
      ? 'Granted'
      : state.notifPerm === 'denied'
        ? 'Blocked'
        : state.notifPerm === 'unsupported'
          ? 'Unsupported'
          : 'Not granted';

  const permRow = (label: string, status: string, ok: boolean) =>
    el(
      'div',
      { className: 'perm-status-row' },
      el('span', { className: 'body-medium', style: 'color:var(--text-primary);' }, label),
      el(
        'span',
        {
          className: 'label-large',
          style: `color:${ok ? 'var(--success)' : 'var(--warning)'};`
        },
        status
      )
    );

  const permCard = el(
    'section',
    { className: 'glass-card col-gap-8' },
    el(
      'div',
      { className: 'row-center', style: 'gap:8px;' },
      el('span', { style: 'color:var(--accent);display:grid;place-items:center;' }, createUiIcon('security', 20)),
      el('h2', { className: 'card-title' }, 'Permissions Status')
    ),
    el('div', { style: 'height:2px;' }),
    permRow('Local Wi-Fi / LAN', netStatusLabel, netOk),
    permRow('Camera (QR Scanner)', camLabel, camOk),
    permRow('Notifications', notifLabel, notifOk),
    el(
      'div',
      { className: 'btn-pair', style: 'margin-top:8px;' },
      el(
        'button',
        {
          className: 'm3-btn m3-btn-outlined sm',
          disabled: state.notifPerm === 'unsupported' || state.notifPerm === 'granted',
          onClick: async () => {
            state.notifPerm = await requestTransferNotifications();
            if (state.notifPerm === 'granted') {
              showToast('Notifications enabled');
            } else {
              render();
            }
          }
        },
        state.notifPerm === 'granted' ? 'Notifications On' : 'Enable Alerts'
      ),
      el(
        'button',
        {
          className: 'm3-btn m3-btn-outlined sm',
          onClick: () => {
            state.permissionHelpOpen = !state.permissionHelpOpen;
            render();
          }
        },
        state.permissionHelpOpen ? 'Hide Help' : 'Permission Help'
      )
    )
  );

  if (state.permissionHelpOpen) {
    permCard.append(
      el(
        'div',
        { className: 'glass-card tint-accent compact col-gap-8', style: 'margin-top:4px;' },
        el('p', { className: 'label-medium' }, '• Chrome/Edge: Tap the padlock icon → Site settings → Allow Camera or Local network.'),
        el('p', { className: 'label-medium' }, '• iPhone Safari: Tap "aA" → Website Settings → Camera → Allow.'),
        el('p', { className: 'label-medium' }, '• Install PWA: Safari Share → Add to Home Screen, or Chrome Install.')
      )
    );
  }

  shell.append(permCard);

  // 4. Manage Transfer History Shortcut (Matches SettingsScreen.kt lines 204-218)
  shell.append(
    el(
      'button',
      {
        className: 'glass-interactive-card',
        style: 'padding:20px;',
        onClick: () => navigateTo('history')
      },
      el('span', { style: 'color:var(--accent);display:grid;place-items:center;flex-shrink:0;' }, createUiIcon('history', 24)),
      el(
        'div',
        { style: 'flex:1;min-width:0;' },
        el('div', { className: 'card-title' }, 'Manage Transfer History'),
        el('div', { className: 'body-medium' }, 'View or clear saved logs')
      )
    )
  );

  // 5. Android APK Companion Release Card (Discreet, Liquid Glass)
  shell.append(
    el(
      'section',
      { id: 'settingsReleaseSlot', className: 'glass-card info-pad' },
      buildSettingsReleaseContent()
    )
  );

  // 6. Optional Cross-Device Signaling Server (ephemeral SDP pairing only, zero file storage)
  const sigInput = el('input', {
    id: 'signalingUrlInput',
    className: 'm3-input mono',
    type: 'url',
    placeholder: 'https://your-signaling-server.example',
    value: state.signalingUrlDraft,
    'aria-label': 'Signaling Server URL'
  }) as HTMLInputElement;
  sigInput.addEventListener('input', () => {
    state.signalingUrlDraft = sigInput.value;
  });

  shell.append(
    el(
      'section',
      { id: 'signalingSettingsCard', className: 'glass-card col-gap-8' },
      el('h2', { className: 'card-title' }, 'Cross-Device Signaling (Optional)'),
      el(
        'p',
        { className: 'label-medium' },
        'Used only to exchange WebRTC pairing codes between browsers. Same-browser tabs pair automatically; files always transfer P2P with zero cloud storage.'
      ),
      el('div', { className: 'm3-field', style: 'margin-top:4px;' }, el('label', { className: 'm3-field-label' }, 'Signaling Server URL'), sigInput),
      el(
        'div',
        { className: 'btn-pair', style: 'margin-top:4px;' },
        el(
          'button',
          {
            id: 'saveSignalingUrlBtn',
            className: 'm3-btn m3-btn-filled sm',
            onClick: async () => {
              state.errorMsg = '';
              state.infoMsg = '';
              const raw = state.signalingUrlDraft.trim();
              if (!raw) {
                state.signalingUrl = '';
                localStorage.removeItem(SIGNALING_URL_STORAGE_KEY);
                showToast('Signaling URL cleared');
                return;
              }
              const valid = validateSignalingBaseUrl(raw);
              if (!valid.ok) {
                state.errorMsg = valid.error;
                render();
                return;
              }
              const testClient = new HttpSignalingClient(valid.baseUrl);
              const [httpHealthy, wsHealthy] = await Promise.all([
                testClient.checkHealth(),
                testClient.checkWebSocketHealth()
              ]);
              state.signalingUrl = valid.baseUrl;
              state.signalingUrlDraft = valid.baseUrl;
              localStorage.setItem(SIGNALING_URL_STORAGE_KEY, valid.baseUrl);
              if (wsHealthy && httpHealthy) {
                state.infoMsg = `Signaling connected (WebSocket + HTTP): ${valid.baseUrl}`;
              } else if (httpHealthy) {
                state.infoMsg = `HTTP signaling connected (${valid.baseUrl}); WebSocket upgrade unavailable, using HTTP fallback.`;
              } else {
                state.infoMsg = `Saved ${valid.baseUrl} (health endpoint did not respond yet).`;
              }
              render();
            }
          },
          'Save & Test'
        ),
        el(
          'button',
          {
            id: 'clearSignalingUrlBtn',
            className: 'm3-btn m3-btn-outlined sm',
            onClick: () => {
              state.signalingUrl = '';
              state.signalingUrlDraft = '';
              localStorage.removeItem(SIGNALING_URL_STORAGE_KEY);
              showToast('Signaling URL cleared');
            }
          },
          'Clear'
        )
      )
    )
  );

  // 6b. WebRTC ICE / STUN & Optional TURN Configuration (TURN password stays strictly in memory)
  const iceSummary = getIceTraversalSummary();
  const stunInput = el('input', {
    id: 'stunUrlsInput',
    className: 'm3-input mono',
    type: 'text',
    placeholder: 'stun:stun.l.google.com:19302, stun:stun1.l.google.com:19302',
    value: state.stunUrlsDraft,
    'aria-label': 'STUN Server URLs'
  }) as HTMLInputElement;
  stunInput.addEventListener('input', () => {
    state.stunUrlsDraft = stunInput.value;
  });

  const turnUrlInput = el('input', {
    id: 'turnUrlInput',
    className: 'm3-input mono',
    type: 'text',
    placeholder: 'turns:turn.example.com:5349 (optional)',
    value: state.turnUrlDraft,
    'aria-label': 'Optional TURN Server URL'
  }) as HTMLInputElement;
  turnUrlInput.addEventListener('input', () => {
    state.turnUrlDraft = turnUrlInput.value;
  });

  const turnUserInput = el('input', {
    id: 'turnUsernameInput',
    className: 'm3-input mono',
    type: 'text',
    placeholder: 'TURN username (optional)',
    value: state.turnUsernameDraft,
    'aria-label': 'Optional TURN Username'
  }) as HTMLInputElement;
  turnUserInput.addEventListener('input', () => {
    state.turnUsernameDraft = turnUserInput.value;
  });

  const turnCredInput = el('input', {
    id: 'turnCredentialInput',
    className: 'm3-input mono',
    type: 'password',
    placeholder: 'TURN credential (session memory only)',
    value: state.turnCredentialDraft,
    'aria-label': 'Optional TURN Credential'
  }) as HTMLInputElement;
  turnCredInput.addEventListener('input', () => {
    state.turnCredentialDraft = turnCredInput.value;
  });

  shell.append(
    el(
      'section',
      { id: 'iceSettingsCard', className: 'glass-card col-gap-8' },
      el('h2', { className: 'card-title' }, 'WebRTC ICE / STUN & Optional TURN'),
      el('p', { className: 'label-medium' }, iceSummary.disclosure),
      el('div', { className: 'm3-field', style: 'margin-top:4px;' }, el('label', { className: 'm3-field-label' }, 'STUN Servers (comma-separated)'), stunInput),
      el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Optional TURN Relay URL'), turnUrlInput),
      el(
        'div',
        { className: 'm3-field-grid' },
        el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'TURN Username'), turnUserInput),
        el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'TURN Credential (not persisted)'), turnCredInput)
      ),
      el(
        'div',
        { className: 'btn-pair', style: 'margin-top:4px;' },
        el(
          'button',
          {
            id: 'saveIceConfigBtn',
            className: 'm3-btn m3-btn-filled sm',
            onClick: () => {
              state.errorMsg = '';
              state.infoMsg = '';
              const rawStun = state.stunUrlsDraft.trim();
              if (rawStun && parseStunUrlsList(rawStun).length === 0) {
                state.errorMsg = 'Enter valid stun: URLs (for example stun:stun.l.google.com:19302).';
                render();
                return;
              }
              try {
                const saved = saveStoredIcePreferences(
                  {
                    stunUrls: rawStun,
                    turnUrl: state.turnUrlDraft,
                    turnUsername: state.turnUsernameDraft
                  },
                  state.turnCredentialDraft
                );
                state.stunUrlsDraft = saved.stunUrls;
                state.turnUrlDraft = saved.turnUrl;
                state.turnUsernameDraft = saved.turnUsername;
                state.infoMsg = saved.turnUrl
                  ? 'Saved STUN + TURN settings (TURN credential kept in session memory only).'
                  : 'Saved STUN server configuration.';
                render();
              } catch (err) {
                state.errorMsg = err instanceof Error ? err.message : 'Invalid ICE configuration.';
                render();
              }
            }
          },
          'Save ICE Config'
        ),
        el(
          'button',
          {
            id: 'resetIceConfigBtn',
            className: 'm3-btn m3-btn-outlined sm',
            onClick: () => {
              clearStoredIcePreferences();
              setRuntimeTurnCredential('');
              const reset = readStoredIcePreferences();
              state.stunUrlsDraft = reset.stunUrls;
              state.turnUrlDraft = reset.turnUrl;
              state.turnUsernameDraft = reset.turnUsername;
              state.turnCredentialDraft = '';
              showToast('Reset STUN/TURN defaults');
            }
          },
          'Reset Defaults'
        )
      )
    )
  );

  // 7. App Info Card (Matches SettingsScreen.kt lines 221-233)
  shell.append(
    el(
      'section',
      { className: 'glass-card info-pad' },
      el(
        'div',
        { className: 'row-center', style: 'gap:10px;' },
        el('span', { style: 'color:var(--accent);display:grid;place-items:center;flex-shrink:0;' }, createUiIcon('info', 22)),
        el(
          'div',
          undefined,
          el('div', { className: 'card-title' }, `DropLink v${APP_VERSION}`),
          el(
            'div',
            { className: 'label-medium' },
            `Same Wi-Fi Only · Zero Cloud · Protocol v${PROTOCOL_VERSION} · SHA-256 Verified`
          ),
          el(
            'a',
            { className: 'support-link', href: `mailto:${SUPPORT_EMAIL}` },
            `Support: ${SUPPORT_EMAIL}`
          )
        )
      )
    )
  );

  return shell;
}

/* ==================== RENDER & ROUTING ==================== */

function render(): void {
  const root = document.getElementById('app');
  if (!root) return;
  root.replaceChildren();

  let screenNode: HTMLElement;
  if (state.screen === 'home') screenNode = renderHomeScreen();
  else if (state.screen === 'send') screenNode = renderSendScreen();
  else if (state.screen === 'receive') screenNode = renderReceiveScreen();
  else if (state.screen === 'history') screenNode = renderHistoryScreen();
  else screenNode = renderSettingsScreen();

  root.append(screenNode);

  if (state.toastMsg) {
    root.append(el('div', { className: 'toast-pill', role: 'status' }, state.toastMsg));
  }
}

function hydrateFromLocation(): void {
  const rawHash = window.location.hash.replace(/^#\/?/, '');
  const qIndex = rawHash.indexOf('?');
  const routePart = (qIndex >= 0 ? rawHash.slice(0, qIndex) : rawHash).toLowerCase();
  const hashQuery = qIndex >= 0 ? rawHash.slice(qIndex + 1) : '';

  if (routePart === 'send') state.screen = 'send';
  else if (routePart === 'receive') state.screen = 'receive';
  else if (routePart === 'history') state.screen = 'history';
  else if (routePart === 'settings') state.screen = 'settings';

  const params = new URLSearchParams(window.location.search);
  if (hashQuery) {
    const hashParams = new URLSearchParams(hashQuery);
    hashParams.forEach((v, k) => {
      if (!params.has(k)) params.set(k, v);
    });
  }

  const offerParam = params.get('o')?.trim() ?? '';
  const rxOfferParam = params.get('r')?.trim() ?? '';
  const code = params.get('code')?.trim() ?? '';
  const host = params.get('host')?.trim() ?? '';
  const mode = params.get('mode')?.trim() ?? '';
  const sid = params.get('sid')?.trim() ?? '';
  const expRaw = params.get('exp')?.trim() ?? '';

  if (window.history?.replaceState && (window.location.search || hashQuery)) {
    const cleanHash = routePart ? `#/${routePart}` : '#/';
    window.history.replaceState({}, document.title, `${window.location.pathname}${cleanHash}`);
  }

  if (expRaw && /^\d+$/.test(expRaw) && Number(expRaw) <= Date.now()) {
    state.errorMsg = 'This DropLink QR session has expired. Ask the other device for a fresh QR code.';
    return;
  }
  if (expRaw && /^\d+$/.test(expRaw)) {
    const remSec = Math.ceil((Number(expRaw) - Date.now()) / 1000);
    if (remSec > 0) setSessionRemainingSeconds(remSec);
  }
  if (sid) {
    state.sessionId = sid;
  }

  if (rxOfferParam) {
    const extracted = extractTokenFromInput(rxOfferParam, RECEIVE_TOKEN_PREFIX, 'r') ?? rxOfferParam;
    state.screen = 'send';
    void loadWebRtcReceiveOfferIntoSend(extracted, /^\d{6}$/.test(code) ? code : undefined);
    return;
  }

  if (offerParam) {
    const extracted = extractTokenFromInput(offerParam, OFFER_TOKEN_PREFIX, 'o') ?? offerParam;
    state.screen = 'receive';
    state.receiveStep = 'connect';
    void loadWebRtcOfferIntoReceive(extracted);
    return;
  }

  if (/^\d{6}$/.test(code)) {
    state.codeInput = code;
    state.screen = mode === 'receive' ? 'send' : 'receive';
  }
  if (host && parseHostPort(host)) {
    const parsed = parseHostPort(host)!;
    state.hostAddress = parsed.host;
    state.portInput = String(parsed.port);
    state.editingReceiverHost = false;
    state.screen = mode === 'receive' ? 'send' : 'receive';
  }
  if (!state.hostAddress && parseHostPort(window.location.host)) {
    const parsed = parseHostPort(window.location.host)!;
    state.hostAddress = parsed.host;
    state.portInput = String(parsed.port);
    state.editingReceiverHost = false;
  }

  if (state.screen === 'receive' && state.receiveStep === 'connect' && !webrtcRxHost && !state.rxOfferTokenInput.trim()) {
    void handleCreateWebReceiveSession();
  }
}

applyTheme(state.theme);
hydrateFromLocation();
render();
void refreshPassivePermissions();
void refreshAndroidReleaseStatus();

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.theme === 'system') applyTheme('system');
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.scannerActive) {
      stopScanner();
      render();
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (state.scannerActive) {
      stopScanner();
    }
  });
  window.addEventListener('online', () => {
    void webrtcSendHost?.refreshNetworkIp();
  });
  const navConn = (navigator as Navigator & { connection?: EventTarget }).connection;
  if (navConn && typeof navConn.addEventListener === 'function') {
    navConn.addEventListener('change', () => {
      void webrtcSendHost?.refreshNetworkIp();
    });
  }
  window.addEventListener('hashchange', () => {
    const rawHash = window.location.hash.replace(/^#\/?/, '');
    const qIdx = rawHash.indexOf('?');
    const route = (qIdx >= 0 ? rawHash.slice(0, qIdx) : rawHash).toLowerCase();
    if (qIdx >= 0) {
      hydrateFromLocation();
      render();
      return;
    }
    const target: Screen =
      route === 'send' || route === 'receive' || route === 'history' || route === 'settings'
        ? route
        : 'home';
    if (state.screen !== target) {
      navigateTo(target, false);
    }
  });
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
