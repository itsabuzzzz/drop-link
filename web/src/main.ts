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
  PROTOCOL_VERSION,
  RemoteFileMeta,
  SenderInfo,
  UPLOAD_CHUNK_BYTES,
  UploadCompletedResult,
  UploadFileMetadata,
  computeBlobSha256,
  detectBrowserPlatform,
  detectMixedContentRestriction,
  formatBytes,
  formatDuration,
  inspectDropLinkUrl,
  parseDropLinkUrl,
  parseHostPort
} from './protocol';
import { QrScannerSession, startQrScanner } from './qrScanner';
import {
  AndroidReleaseInfo,
  GITHUB_RELEASES_PAGE_URL,
  fetchLatestAndroidRelease
} from './release';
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
type ThemeMode = 'light' | 'dark' | 'system';

const THEME_STORAGE_KEY = 'droplink_theme_mode';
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
  scannerTarget: 'receive' | 'send';
  cameraPerm: CameraPermState;
  notifPerm: NotificationPermState;
  localNetState: LocalNetCheckState;
  localNetMessage: string;
  connectedPeer: SenderInfo | null;
  sessionExpiresAtMs: number | null;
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
let pollTimer: number | null = null;
let expiryTimer: number | null = null;
let toastTimer: number | null = null;
let scannerSession: QrScannerSession | null = null;

function readSavedTheme(): ThemeMode {
  const raw = localStorage.getItem(THEME_STORAGE_KEY);
  // Match Android AppSettings default: ThemePreference.LIGHT ("Liquid Glass")
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'light';
}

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

function applyTheme(mode: ThemeMode): void {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const resolved = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
  document.documentElement.setAttribute('data-theme', resolved);
}

const initialHostPort = splitStoredHostPort(localStorage.getItem(LAST_HOST_STORAGE_KEY));
const initialPeerName = localStorage.getItem(PEER_NAME_STORAGE_KEY) || detectBrowserPlatform();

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
  localNetMessage: 'Browser companion ready · Same Wi-Fi only',
  connectedPeer: null,
  sessionExpiresAtMs: null,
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

function clearPeerSessionState(): void {
  stopPolling();
  stopExpiryTicker();
  client.clearSession();
  state.connectedPeer = null;
  state.sessionExpiresAtMs = null;
  state.sessionId = '';
  state.localNetState = 'idle';
  state.localNetMessage = 'Browser companion ready · Same Wi-Fi only';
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
      label = parsed ? `HTTPS LAN Rule · ${parsed.host}` : 'HTTPS LAN Rule';
      iconClass = 'wifi-icon-warn';
      break;
    case 'unavailable':
      label = 'Wi-Fi Unreachable';
      iconName = 'wifiOff';
      iconClass = 'wifi-icon-err';
      pillClass = 'wifi-pill offline';
      break;
    default:
      label = parsed ? `Wi-Fi Host · ${parsed.host}` : 'Local Wi-Fi Ready';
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
    state.errorMsg = res.message;
  }

  render();
}

function renderMixedContentCard(targetBaseUrl: string, mode: 'send' | 'receive'): HTMLElement | null {
  const mixed = detectMixedContentRestriction(window.location.protocol, targetBaseUrl);
  if (!mixed.blocked) return null;

  const trimmedCode = state.codeInput.trim();
  const params = new URLSearchParams({ v: '1' });
  if (/^\d{6}$/.test(trimmedCode)) params.set('code', trimmedCode);
  if (mode === 'receive') params.set('mode', 'receive');
  const directUrl = `${targetBaseUrl}/?${params.toString()}`;
  const actionLabel = mode === 'receive' ? 'Open Receiver Local Page' : 'Open Sender Local Page';

  return el(
    'div',
    { className: 'glass-card tint-warn compact col-gap-12' },
    el(
      'div',
      { className: 'col-gap-8' },
      el('strong', { style: 'font-size:13.5px;' }, 'HTTPS Browser Rule'),
      el('p', { className: 'label-medium' }, mixed.reason ?? '')
    ),
    el(
      'div',
      { className: 'btn-pair' },
      el(
        'a',
        {
          className: 'm3-btn m3-btn-filled sm',
          href: directUrl,
          rel: 'noopener noreferrer'
        },
        actionLabel
      ),
      el(
        'button',
        {
          className: 'm3-btn m3-btn-outlined sm',
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(directUrl);
              showToast('Local link copied');
            } catch {
              state.infoMsg = `Open on same Wi-Fi: ${directUrl}`;
              render();
            }
          }
        },
        createUiIcon('copy', 15),
        'Copy Link'
      )
    )
  );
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
          : 'Web companion · Scan QR or enter Android local IP'
      )
    )
  );

  const actionCards = el(
    'main',
    { className: 'home-main-stack' },
    el(
      'button',
      {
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
          'Share to Android, iPhone Safari, Mac, or PC on this Wi-Fi'
        )
      )
    ),
    el(
      'button',
      {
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
          'Scan QR code, pick nearby device, or enter 6-digit code'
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

async function startQrFor(target: 'receive' | 'send'): Promise<void> {
  if (state.scannerActive && state.scannerTarget === target) {
    stopScanner();
    render();
    return;
  }
  stopScanner();
  state.errorMsg = '';
  state.infoMsg = '';
  state.scannerTarget = target;
  state.scannerActive = true;
  render();

  const videoEl = document.getElementById('qrVideo') as HTMLVideoElement | null;
  if (!videoEl) return;

  scannerSession = await startQrScanner(
    videoEl,
    (raw) => {
      state.scannerActive = false;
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
        parsed.mode === 'receive' ? 'send' : parsed.mode === 'send' ? 'receive' : target;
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

async function handleSendConnectAndUpload(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  if (state.selectedFiles.length === 0) {
    state.sendStep = 'files';
    state.errorMsg = 'Select at least one file before pairing with a receiver.';
    render();
    return;
  }

  const parsedEndpoint = parseManualEndpointInput(getCombinedEndpointInput());
  if (!parsedEndpoint.target || !parsedEndpoint.hostPort) {
    state.editingReceiverHost = true;
    state.errorMsg =
      parsedEndpoint.rejectedReason ??
      'Scan the receiver QR code or enter the receiver’s local Wi-Fi IP.';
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
    state.errorMsg =
      'HTTPS browser rule blocks direct local Wi-Fi fetches. Tap "Open Receiver Local Page" below on the same Wi-Fi.';
    render();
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
            className: 'm3-btn m3-btn-filled lg full',
            disabled: !canTransitionToSendPairing(state.selectedFiles),
            onClick: () => {
              state.errorMsg = '';
              state.infoMsg = '';
              state.sendStep = 'pair';
              render();
            }
          },
          'Create Transfer'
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

    const pairCard = el(
      'section',
      { className: 'glass-card elevated col-gap-12' },
      el(
        'div',
        { className: 'row-between' },
        el('h2', { className: 'card-title' }, 'Pair with Receiver'),
        el(
          'span',
          { className: 'status-chip' },
          parsedManual.target ? `LAN ${parsedManual.target.host}` : 'Local Wi-Fi'
        )
      ),
      el(
        'p',
        { className: 'body-medium' },
        'Web browsers connect as a peer over Wi-Fi. Open DropLink on the receiving Android phone → Receive Files → Show Receive Code & QR, then scan or enter the 6-digit code below.'
      ),
      el(
        'button',
        {
          className: 'm3-btn m3-btn-filled lg full',
          onClick: () => void startQrFor('send')
        },
        createUiIcon('qr', 20),
        state.scannerActive && state.scannerTarget === 'send' ? 'Stop Camera' : 'Scan Receiver QR Code'
      )
    );

    if (state.scannerActive && state.scannerTarget === 'send') {
      pairCard.append(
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

    if (state.cameraPerm === 'denied') {
      pairCard.append(
        el(
          'div',
          { className: 'glass-card tint-warn compact' },
          el(
            'p',
            { className: 'label-medium' },
            'Camera blocked: allow Camera in browser site settings, or enter the 6-digit pairing code below.'
          )
        )
      );
    }

    pairCard.append(
      el('div', { className: 'label-large', style: 'margin-top:2px;' }, 'Or Enter 6-Digit Pairing Code'),
      renderSixDigitCodeInput('sendCodeInput')
    );

    const savedHost = localStorage.getItem(LAST_HOST_STORAGE_KEY);
    if (parsedManual.target && !state.editingReceiverHost) {
      pairCard.append(
        el(
          'div',
          { className: 'selected-row', style: 'justify-content:space-between;' },
          el(
            'div',
            { className: 'row-center', style: 'min-width:0;flex:1;' },
            el('span', { style: 'color:var(--accent);display:grid;place-items:center;' }, createUiIcon('devices', 20)),
            el(
              'div',
              { className: 'file-row-text' },
              el('div', { className: 'file-row-name' }, state.connectedPeer?.deviceName || 'Detected LAN Receiver'),
              el('div', { className: 'file-row-meta mono' }, `${parsedManual.target.host}:${parsedManual.target.port}`)
            )
          ),
          el(
            'button',
            {
              className: 'text-btn',
              onClick: () => {
                state.editingReceiverHost = true;
                render();
              }
            },
            'Change'
          )
        )
      );
    } else {
      const hostInputEl = el('input', {
        className: 'm3-input',
        type: 'text',
        placeholder: 'Receiver IP (e.g. 192.168.1.24) or QR URL',
        value: state.hostAddress,
        'aria-label': 'Receiver IP or QR URL'
      }) as HTMLInputElement;
      hostInputEl.addEventListener('input', () => {
        const val = hostInputEl.value;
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

      pairCard.append(
        el(
          'div',
          { className: 'm3-field-grid' },
          el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Receiver IP or QR Link'), hostInputEl),
          el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Port'), portInputEl)
        )
      );

      if (savedHost && (!parsedManual.target || `${parsedManual.target.host}:${parsedManual.target.port}` !== savedHost)) {
        const parsedSaved = splitStoredHostPort(savedHost);
        pairCard.append(
          el(
            'button',
            {
              className: 'm3-btn m3-btn-outlined sm',
              onClick: () => {
                state.hostAddress = parsedSaved.host;
                state.portInput = parsedSaved.port;
                state.editingReceiverHost = false;
                render();
              }
            },
            createUiIcon('devices', 16),
            `Use Recent Receiver (${parsedSaved.host}:${parsedSaved.port})`
          )
        );
      }
    }

    if (parsedManual.target) {
      const mixed = renderMixedContentCard(parsedManual.target.baseUrl, 'receive');
      if (mixed) pairCard.append(mixed);
    }

    pairCard.append(
      el(
        'button',
        {
          className: 'm3-btn m3-btn-filled lg full',
          onClick: () => void handleSendConnectAndUpload()
        },
        `Connect & Send ${summary.fileCount} File${summary.fileCount === 1 ? '' : 's'}`
      )
    );

    shell.append(
      pairCard,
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
    const peerSubtitle = state.connectedPeer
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
                `Ask "${state.senderName}" to tap Approve for "${state.peerName}" (${summary.fileCount} file${summary.fileCount === 1 ? '' : 's'} · ${formatBytes(summary.totalBytes)}).`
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
            await client.cancelUpload();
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
          client.setPaused(state.isPaused);
          render();
        },
        onCancel: async () => {
          client.cancelActive();
          await client.cancelUpload();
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

async function handleReceiveConnect(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  state.storageWarning = '';
  state.storageBlockedError = '';

  const parsedEndpoint = parseManualEndpointInput(getCombinedEndpointInput());
  if (!parsedEndpoint.target || !parsedEndpoint.hostPort) {
    state.errorMsg = parsedEndpoint.rejectedReason ?? 'Select a nearby device, scan QR, or enter sender IP.';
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
    state.errorMsg =
      'HTTPS browser rule blocks direct local Wi-Fi fetches. Tap "Open Sender Local Page" below on the same Wi-Fi.';
    render();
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
        const objectUrl = URL.createObjectURL(result.blob);
        const a = document.createElement('a');
        a.href = objectUrl;
        a.download = file.name;
        document.body.append(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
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
              await client.sendReceiverAction('cancel');
              clearPeerSessionState();
              state.receiveStep = 'connect';
              render();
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
                await client.sendReceiverAction('reject');
                clearPeerSessionState();
                state.receiveStep = 'connect';
                render();
              }
            },
            'Reject'
          ),
          el(
            'button',
            {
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
          client.setPaused(state.isPaused);
          await client.sendReceiverAction(state.isPaused ? 'pause' : 'resume');
          render();
        },
        onCancel: async () => {
          client.cancelActive();
          await client.sendReceiverAction('cancel');
          clearPeerSessionState();
          state.receiveStep = 'connect';
          render();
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
        el('h2', { className: 'card-title' }, 'Saved to Browser Downloads'),
        el(
          'div',
          { className: 'col-gap-8' },
          ...state.results.map((r) => {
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
                  `${formatBytes(r.file.sizeBytes)} · Verified`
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
            state.receiveStep = 'connect';
            state.codeInput = '';
            state.results = [];
            render();
          }
        },
        'Receive More Files'
      )
    );
  } else {
    // Default Receive Connect State matching ReceiveScreen.kt lines 338-563
    shell.append(
      el(
        'button',
        {
          className: 'm3-btn m3-btn-filled lg full',
          onClick: () => void startQrFor('receive')
        },
        createUiIcon('qr', 22),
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
          el('h2', { className: 'card-title' }, 'Nearby on Wi-Fi'),
          el(
            'p',
            { className: 'label-medium' },
            'Browsers cannot auto-scan mDNS; scan sender QR or enter IP below'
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
      placeholder: '192.168.1.x',
      value: state.hostAddress,
      'aria-label': 'Sender Local IP'
    }) as HTMLInputElement;
    hostInputEl.addEventListener('input', () => {
      const val = hostInputEl.value;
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

    const manualCard = el(
      'section',
      { className: 'glass-card elevated col-gap-12' },
      el('h2', { className: 'card-title' }, 'Enter 6-Digit Code'),
      renderSixDigitCodeInput('receiveCodeInput'),
      el(
        'div',
        { className: 'm3-field-grid' },
        el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Sender Local IP'), hostInputEl),
        el('div', { className: 'm3-field' }, el('label', { className: 'm3-field-label' }, 'Port'), portInputEl)
      )
    );

    if (parsedManual.target) {
      const mixed = renderMixedContentCard(parsedManual.target.baseUrl, 'send');
      if (mixed) manualCard.append(mixed);
    }

    manualCard.append(
      el(
        'button',
        {
          className: 'm3-btn m3-btn-filled full',
          onClick: () => void handleReceiveConnect()
        },
        'Connect & Receive'
      )
    );

    shell.append(manualCard);

    // Web Browser Limitations & Save Info Card (honest companion to Android's "Receive from Web App" card)
    shell.append(
      el(
        'section',
        { className: 'glass-card col-gap-8' },
        el('h2', { className: 'card-title' }, 'Browser Receive Mode'),
        el(
          'p',
          { className: 'label-medium' },
          'Web browsers cannot host a standalone local server port. Open Send Files on Android/another device and scan or enter its code here.'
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

  // 2. Appearance Card (Matches SettingsScreen.kt lines 153-189)
  const themeOptions: Array<{ pref: ThemeMode; label: string }> = [
    { pref: 'light', label: 'Liquid Glass' },
    { pref: 'dark', label: 'Midnight' },
    { pref: 'system', label: 'System' }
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
        ? 'HTTPS Rule'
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

  // 6. App Info Card (Matches SettingsScreen.kt lines 221-233)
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
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash === 'send') state.screen = 'send';
  else if (hash === 'receive') state.screen = 'receive';
  else if (hash === 'history') state.screen = 'history';
  else if (hash === 'settings') state.screen = 'settings';

  const params = new URLSearchParams(window.location.search);
  const code = params.get('code')?.trim() ?? '';
  const host = params.get('host')?.trim() ?? '';
  const mode = params.get('mode')?.trim() ?? '';
  const sid = params.get('sid')?.trim() ?? '';
  const expRaw = params.get('exp')?.trim() ?? '';

  if (window.history?.replaceState && window.location.search) {
    window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.hash}`);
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
  window.addEventListener('hashchange', () => {
    const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
    const target: Screen =
      hash === 'send' || hash === 'receive' || hash === 'history' || hash === 'settings'
        ? hash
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
