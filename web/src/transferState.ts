import { deduplicateBatchFileNames } from './permissions';
import { ParsedConnectionTarget, parseDropLinkUrl, parseHostPort } from './protocol';

export type SendStep = 'files' | 'pair' | 'waiting' | 'uploading' | 'completed';
export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'archive' | 'code' | 'doc' | 'file';

export interface FileLikeInput {
  name: string;
  size: number;
  type?: string;
  lastModified?: number;
}

export interface QueuedFileItem<T extends FileLikeInput = File> {
  id: string;
  file: T;
  safeName: string;
  extension: string;
  mimeType: string;
  kind: FileKind;
}

export interface QueueSummary {
  fileCount: number;
  totalBytes: number;
}

export const MAX_BATCH_FILES = 64;

export function getFileKindAndExtension(name: string, mimeType = ''): { kind: FileKind; extension: string } {
  const leaf = name.split('/').pop()?.split('\\').pop() ?? name;
  const dot = leaf.lastIndexOf('.');
  const ext = dot > 0 ? leaf.slice(dot + 1).toLowerCase() : '';
  const mime = mimeType.toLowerCase();

  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'svg', 'avif'].includes(ext)) {
    return { kind: 'image', extension: ext || 'IMG' };
  }
  if (mime.startsWith('video/') || ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'].includes(ext)) {
    return { kind: 'video', extension: ext || 'VID' };
  }
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg'].includes(ext)) {
    return { kind: 'audio', extension: ext || 'AUD' };
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return { kind: 'pdf', extension: 'pdf' };
  }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'apk'].includes(ext)) {
    return { kind: 'archive', extension: ext };
  }
  if (['ts', 'tsx', 'js', 'jsx', 'kt', 'java', 'py', 'json', 'xml', 'html', 'css', 'yml', 'yaml', 'md', 'sh'].includes(ext)) {
    return { kind: 'code', extension: ext };
  }
  if (['doc', 'docx', 'txt', 'rtf', 'csv', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext)) {
    return { kind: 'doc', extension: ext };
  }
  return { kind: 'file', extension: ext || 'FILE' };
}

export function addFilesToQueue<T extends FileLikeInput>(
  existing: QueuedFileItem<T>[],
  incoming: Iterable<T>,
  idFactory: (idx: number) => string = (idx) => `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`
): { items: QueuedFileItem<T>[]; limitExceeded: boolean } {
  const next = [...existing];
  const seen = new Set(
    existing.map((item) => `${item.file.name}:${item.file.size}:${item.file.lastModified ?? 0}`)
  );
  let limitExceeded = false;
  let counter = 0;

  for (const file of incoming) {
    if (next.length >= MAX_BATCH_FILES) {
      limitExceeded = true;
      break;
    }
    const dedupKey = `${file.name}:${file.size}:${file.lastModified ?? 0}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const mimeType = file.type || 'application/octet-stream';
    const { kind, extension } = getFileKindAndExtension(file.name, mimeType);
    next.push({
      id: idFactory(counter++),
      file,
      safeName: file.name,
      extension: extension.toUpperCase(),
      mimeType,
      kind
    });
  }

  const uniqueNames = deduplicateBatchFileNames(next.map((item) => item.file.name));
  const normalized = next.map((item, idx) => {
    const { kind, extension } = getFileKindAndExtension(uniqueNames[idx], item.mimeType);
    return {
      ...item,
      safeName: uniqueNames[idx],
      extension: extension.toUpperCase(),
      kind
    };
  });

  return { items: normalized, limitExceeded };
}

export function removeFileFromQueue<T extends FileLikeInput>(
  existing: QueuedFileItem<T>[],
  idToRemove: string
): QueuedFileItem<T>[] {
  const remaining = existing.filter((item) => item.id !== idToRemove);
  const uniqueNames = deduplicateBatchFileNames(remaining.map((item) => item.file.name));
  return remaining.map((item, idx) => ({
    ...item,
    safeName: uniqueNames[idx]
  }));
}

export function summarizeQueue<T extends FileLikeInput>(items: QueuedFileItem<T>[]): QueueSummary {
  return {
    fileCount: items.length,
    totalBytes: items.reduce((acc, item) => acc + Math.max(0, Number(item.file.size) || 0), 0)
  };
}

export function canTransitionToSendPairing<T extends FileLikeInput>(items: QueuedFileItem<T>[]): boolean {
  return items.length > 0;
}

export function nextSendStepAfterQueueChange<T extends FileLikeInput>(
  currentStep: SendStep,
  items: QueuedFileItem<T>[]
): SendStep {
  if (items.length === 0 && (currentStep === 'pair' || currentStep === 'waiting')) {
    return 'files';
  }
  return currentStep;
}

export function parseManualEndpointInput(rawInput: string): {
  hostPort: string;
  target: ParsedConnectionTarget;
  rejectedReason?: string;
} | {
  hostPort: null;
  target: null;
  rejectedReason: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      hostPort: null,
      target: null,
      rejectedReason: 'Enter a private local Wi-Fi IP (e.g. 192.168.1.24:53318) or paste a DropLink QR URL.'
    };
  }

  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('?') || trimmed.includes('/')) {
    const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    const parsedUrl = parseDropLinkUrl(normalizedUrl);
    if (!parsedUrl) {
      return {
        hostPort: null,
        target: null,
        rejectedReason:
          'Only private local Wi-Fi URLs (192.168.x.x, 10.x.x.x, 172.16-31.x.x, 127.0.0.1) are permitted. Public remote addresses are rejected.'
      };
    }
    return {
      hostPort: `${parsedUrl.host}:${parsedUrl.port}`,
      target: parsedUrl
    };
  }

  const parsedHost = parseHostPort(trimmed);
  if (!parsedHost) {
    return {
      hostPort: null,
      target: null,
      rejectedReason:
        'Invalid or non-local address. DropLink rejects public Internet IPs and domains—use a private Wi-Fi IPv4 address.'
    };
  }

  return {
    hostPort: `${parsedHost.host}:${parsedHost.port}`,
    target: {
      host: parsedHost.host,
      port: parsedHost.port,
      baseUrl: parsedHost.baseUrl
    }
  };
}

export function isSessionExpiredState(remainingSec: number | null, message = ''): boolean {
  if (remainingSec !== null && remainingSec <= 0) return true;
  return /expired/i.test(message);
}
