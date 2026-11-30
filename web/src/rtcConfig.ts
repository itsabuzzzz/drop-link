export const ICE_CONFIG_STORAGE_KEY = 'droplink_ice_config';

export const DEFAULT_PUBLIC_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302'
] as const;

export interface TurnRuntimeConfig {
  turnUrl: string;
  turnUsername: string;
  turnCredential: string;
}

export interface StoredIcePreferences {
  stunUrls: string;
  turnUrl: string;
  turnUsername: string;
}

let memoryTurnCredential = '';

export function isValidStunUrl(raw: string): boolean {
  return /^stun:[a-zA-Z0-9.-]+(:\d{1,5})?$/i.test(raw.trim());
}

export function isValidTurnUrl(raw: string): boolean {
  return /^turns?:[a-zA-Z0-9.-]+(:\d{1,5})?(\?transport=(udp|tcp))?$/i.test(raw.trim());
}

export function parseStunUrlsList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && isValidStunUrl(s));
}

function readViteEnv(key: string): string {
  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    return String(meta?.env?.[key] ?? '').trim();
  } catch {
    return '';
  }
}

export function setRuntimeTurnCredential(credential: string): void {
  memoryTurnCredential = credential.trim();
}

export function getRuntimeTurnCredential(): string {
  return memoryTurnCredential || readViteEnv('VITE_TURN_CREDENTIAL');
}

export function readStoredIcePreferences(): StoredIcePreferences {
  const defaultStun = readViteEnv('VITE_STUN_URLS') || DEFAULT_PUBLIC_STUN_URLS.join(', ');
  const envTurnUrl = readViteEnv('VITE_TURN_URL');
  const envTurnUser = readViteEnv('VITE_TURN_USERNAME');

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(ICE_CONFIG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredIcePreferences>;
        return {
          stunUrls: typeof parsed.stunUrls === 'string' && parsed.stunUrls.trim() ? parsed.stunUrls : defaultStun,
          turnUrl: typeof parsed.turnUrl === 'string' ? parsed.turnUrl.trim() : envTurnUrl,
          turnUsername: typeof parsed.turnUsername === 'string' ? parsed.turnUsername.trim() : envTurnUser
        };
      }
    }
  } catch {
    // Ignore storage read failures
  }

  return {
    stunUrls: defaultStun,
    turnUrl: envTurnUrl,
    turnUsername: envTurnUser
  };
}

export function saveStoredIcePreferences(prefs: Partial<StoredIcePreferences>, runtimeCredential?: string): StoredIcePreferences {
  const cleanStun = parseStunUrlsList(prefs.stunUrls ?? '').join(', ');
  const rawTurn = (prefs.turnUrl ?? '').trim();
  if (rawTurn && !isValidTurnUrl(rawTurn)) {
    throw new Error('TURN URL must start with turn: or turns: (e.g. turns:turn.example.com:5349).');
  }

  const next: StoredIcePreferences = {
    stunUrls: cleanStun,
    turnUrl: rawTurn,
    turnUsername: (prefs.turnUsername ?? '').trim()
  };

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ICE_CONFIG_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage write failures
  }

  if (typeof runtimeCredential === 'string') {
    setRuntimeTurnCredential(runtimeCredential);
  }
  return next;
}

export function clearStoredIcePreferences(): void {
  memoryTurnCredential = '';
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ICE_CONFIG_STORAGE_KEY);
    }
  } catch {
    // Ignore storage removal errors
  }
}

export function buildIceServers(overrides?: {
  stunUrls?: string[];
  turn?: Partial<TurnRuntimeConfig>;
}): RTCIceServer[] {
  const stored = readStoredIcePreferences();
  const stunList =
    overrides?.stunUrls !== undefined
      ? overrides.stunUrls.filter((s) => isValidStunUrl(s))
      : parseStunUrlsList(stored.stunUrls);

  const servers: RTCIceServer[] = [];
  if (stunList.length > 0) {
    servers.push({ urls: stunList });
  }

  const turnUrl = (overrides?.turn?.turnUrl ?? stored.turnUrl).trim();
  const turnUsername = (overrides?.turn?.turnUsername ?? stored.turnUsername).trim();
  const turnCredential = (overrides?.turn?.turnCredential ?? getRuntimeTurnCredential()).trim();

  if (turnUrl && isValidTurnUrl(turnUrl)) {
    const turnServer: RTCIceServer = { urls: turnUrl };
    if (turnUsername) turnServer.username = turnUsername;
    if (turnCredential) turnServer.credential = turnCredential;
    servers.push(turnServer);
  }

  return servers;
}

export function getRtcConfiguration(overrides?: {
  stunUrls?: string[];
  turn?: Partial<TurnRuntimeConfig>;
}): RTCConfiguration {
  return {
    iceServers: buildIceServers(overrides)
  };
}

export function getIceTraversalSummary(): {
  stunUrls: string[];
  turnConfigured: boolean;
  turnUrl: string | null;
  disclosure: string;
} {
  const stored = readStoredIcePreferences();
  const stunUrls = parseStunUrlsList(stored.stunUrls);
  const turnConfigured = Boolean(stored.turnUrl && isValidTurnUrl(stored.turnUrl));
  return {
    stunUrls,
    turnConfigured,
    turnUrl: turnConfigured ? stored.turnUrl : null,
    disclosure: turnConfigured
      ? 'STUN + explicit TURN relay configured. Direct P2P is preferred first, falling back to your TURN relay across strict NATs.'
      : 'Using STUN-only direct P2P. Same Wi-Fi and standard NATs connect directly; symmetric NATs or strict corporate firewalls require configuring an explicit TURN relay below.'
  };
}
