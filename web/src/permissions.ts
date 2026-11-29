import {
  MAX_MEMORY_FALLBACK_BYTES,
  RemoteFileMeta,
  SenderInfo,
  detectMixedContentRestriction,
  formatBytes,
  parseHostPort,
  sanitizeFileName,
  supportsFileSystemAccess
} from './protocol';

export type CameraPermState = 'not-requested' | 'granted' | 'denied' | 'unavailable';
export type NotificationPermState = 'not-requested' | 'granted' | 'denied' | 'unsupported';
export type LocalNetCheckState = 'idle' | 'checking' | 'connected' | 'blocked' | 'unavailable';

export interface LocalNetworkProbeResult {
  state: LocalNetCheckState;
  message: string;
  baseUrl?: string;
  peerInfo?: SenderInfo;
}

export interface StorageCapabilityCheck {
  ok: boolean;
  streamingAvailable: boolean;
  warning?: string;
  error?: string;
}

export interface BrowserCapabilitySummary {
  filePickerAvailable: boolean;
  dragAndDropAvailable: boolean;
  fileSystemSaveAvailable: boolean;
  cameraApiAvailable: boolean;
  notificationsApiAvailable: boolean;
}

export function getBrowserCapabilities(): BrowserCapabilitySummary {
  const hasWindow = typeof window !== 'undefined';
  const hasNav = typeof navigator !== 'undefined';
  return {
    filePickerAvailable: typeof document !== 'undefined',
    dragAndDropAvailable: hasWindow && 'DataTransfer' in window,
    fileSystemSaveAvailable: supportsFileSystemAccess(),
    cameraApiAvailable:
      hasNav && Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'),
    notificationsApiAvailable: hasWindow && 'Notification' in window
  };
}

export async function queryCameraPermission(): Promise<CameraPermState> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return 'unavailable';
  }
  try {
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      const status = await navigator.permissions.query({ name: 'camera' as PermissionName });
      if (status.state === 'granted') return 'granted';
      if (status.state === 'denied') return 'denied';
      return 'not-requested';
    }
  } catch {
    // Safari & some browsers throw on permissions.query('camera') -> remain honest 'not-requested'
  }
  return 'not-requested';
}

export function getNotificationPermission(): NotificationPermState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  const perm = Notification.permission;
  if (perm === 'granted') return 'granted';
  if (perm === 'denied') return 'denied';
  return 'not-requested';
}

export async function requestTransferNotifications(): Promise<NotificationPermState> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const result = await Notification.requestPermission();
    if (result === 'granted') return 'granted';
    if (result === 'denied') return 'denied';
    return 'not-requested';
  } catch {
    return getNotificationPermission();
  }
}

export async function notifyTransferEvent(title: string, body: string): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, {
          body,
          icon: './droplink-logo-192.png',
          badge: './favicon-64.png',
          tag: 'droplink-transfer'
        });
        return true;
      }
    }
    new Notification(title, { body, icon: './droplink-logo-192.png' });
    return true;
  } catch {
    return false;
  }
}

export async function probeLocalNetworkConnection(
  hostInput: string,
  pageProtocol: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args)
): Promise<LocalNetworkProbeResult> {
  const parsed = parseHostPort(hostInput);
  if (!parsed) {
    return {
      state: 'idle',
      message: 'Enter a private Wi-Fi IPv4 address (e.g. 192.168.1.24:53318) to verify local reachability.'
    };
  }

  const mixed = detectMixedContentRestriction(pageProtocol, parsed.baseUrl);
  if (mixed.blocked) {
    return {
      state: 'blocked',
      baseUrl: parsed.baseUrl,
      message:
        mixed.reason ??
        'HTTPS page cannot fetch plain HTTP on local Wi-Fi. Open the Android host local HTTP page directly.'
    };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && typeof setTimeout === 'function'
      ? setTimeout(() => controller.abort(), 3500)
      : undefined;

  try {
    const res = await fetchImpl(`${parsed.baseUrl}/api/v1/info`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal
    });
    if (!res.ok) {
      return {
        state: 'unavailable',
        baseUrl: parsed.baseUrl,
        message: `Local host responded with HTTP ${res.status}. Verify an active session is running on the Android device.`
      };
    }
    const data = (await res.json()) as Partial<SenderInfo>;
    if (!data.deviceName || typeof data.active !== 'boolean') {
      return {
        state: 'unavailable',
        baseUrl: parsed.baseUrl,
        message: 'Connected to IP, but host did not return a valid DropLink protocol v1.0 response.'
      };
    }
    const info: SenderInfo = {
      protocolVersion: data.protocolVersion ?? '1.0',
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
    if (!info.active) {
      return {
        state: 'unavailable',
        baseUrl: parsed.baseUrl,
        peerInfo: info,
        message: `Reached ${info.deviceName}, but its transfer session is inactive or expired.`
      };
    }
    return {
      state: 'connected',
      baseUrl: parsed.baseUrl,
      peerInfo: info,
      message: `Connected to ${info.deviceName} (${info.mode === 'receive' ? 'Receive mode' : 'Send mode'}) on local Wi-Fi.`
    };
  } catch {
    return {
      state: 'unavailable',
      baseUrl: parsed.baseUrl,
      message:
        'Cannot reach local device. Confirm both devices are on the same Wi-Fi/hotspot, AP isolation is off, and allow Private Network Access if your browser prompts.'
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function checkDownloadStorageCapability(
  files: RemoteFileMeta[],
  estimateStorage: (() => Promise<{ quota?: number; usage?: number }>) | null =
    typeof navigator !== 'undefined' && navigator.storage?.estimate
      ? () => navigator.storage.estimate()
      : null
): Promise<StorageCapabilityCheck> {
  const streamingAvailable = supportsFileSystemAccess();
  const totalBytes = files.reduce((acc, f) => acc + Math.max(0, f.sizeBytes), 0);

  if (!streamingAvailable) {
    const oversized = files.find((f) => f.sizeBytes > MAX_MEMORY_FALLBACK_BYTES);
    if (oversized) {
      return {
        ok: false,
        streamingAvailable: false,
        error: `File "${oversized.name}" (${formatBytes(oversized.sizeBytes)}) exceeds this browser's ${formatBytes(MAX_MEMORY_FALLBACK_BYTES)} in-memory save limit without File System Access streaming. Use the DropLink Android app or desktop Chrome/Edge.`
      };
    }
  }

  if (estimateStorage && totalBytes > 0) {
    try {
      const est = await estimateStorage();
      if (typeof est.quota === 'number' && typeof est.usage === 'number') {
        const available = Math.max(0, est.quota - est.usage);
        if (!streamingAvailable && totalBytes > available) {
          return {
            ok: false,
            streamingAvailable: false,
            error: `Insufficient browser storage quota (~${formatBytes(available)} available, ${formatBytes(totalBytes)} needed). Free space or use a smaller batch.`
          };
        }
        if (totalBytes > available * 0.85) {
          return {
            ok: true,
            streamingAvailable,
            warning: `Low browser storage headroom (~${formatBytes(available)} estimated available).`
          };
        }
      }
    } catch {
      // Ignore storage estimate denial cleanly
    }
  }

  return { ok: true, streamingAvailable };
}

export function deduplicateBatchFileNames(rawNames: string[]): string[] {
  const used = new Set<string>();
  return rawNames.map((raw) => {
    const clean = sanitizeFileName(raw);
    const dot = clean.lastIndexOf('.');
    const base = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';

    let candidate = clean;
    let counter = 1;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base} (${counter})${ext}`;
      counter += 1;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
