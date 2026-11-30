import {
  MAX_MEMORY_FALLBACK_BYTES,
  PROTOCOL_VERSION,
  formatBytes,
  sanitizeFileName
} from './protocol';
import { Sha256 } from './sha256';
import type { QueuedFileItem } from './transferState';

export const P2P_CHUNK_BYTES = 64 * 1024;

export interface FileSystemWritableLike {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface ReceivedManifestFile {
  index: number;
  name: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
}

export interface P2PFileSavedPayload {
  index: number;
  name: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
  savedViaStream: boolean;
  blob?: Blob;
}

export type OpenWritableForFileFn = (
  meta: ReceivedManifestFile
) => Promise<FileSystemWritableLike | null>;

export interface FileSinkCallbacks {
  onProgress: (
    pct: number,
    label: string,
    bytesDone: number,
    totalBytes: number,
    speedBps: number
  ) => void;
  onFileSaved: (saved: P2PFileSavedPayload) => void;
  onCompleted: () => void;
  onError: (msg: string) => void;
}

/**
 * Streaming WebRTC DataChannel file sink:
 * - Writes incoming chunks straight to FileSystemWritableFileStream when provided (0 RAM accumulation).
 * - Enforces MAX_MEMORY_FALLBACK_BYTES (250 MB) when no writable stream is active.
 * - Verifies exact byte length + incremental SHA-256 before committing each file.
 */
export class WebRtcFileSink {
  private files: ReceivedManifestFile[] = [];
  private totalBatchBytes = 0;
  private batchCompletedBytes = 0;
  private startedAt = 0;

  private currentFile: ReceivedManifestFile | null = null;
  private currentWritable: FileSystemWritableLike | null = null;
  private currentChunks: Uint8Array[] = [];
  private currentHasher: Sha256 | null = null;
  private currentReceived = 0;
  private preopenedWriters = new Map<number, FileSystemWritableLike>();
  private aborted = false;
  private processingQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly callbacks: FileSinkCallbacks,
    private readonly openWriter?: OpenWritableForFileFn
  ) {}

  setManifest(files: ReceivedManifestFile[]): void {
    this.files = files.map((f, idx) => ({
      index: typeof f.index === 'number' ? f.index : idx,
      name: sanitizeFileName(String(f.name || `file_${idx}`)),
      sizeBytes: Math.max(0, Number(f.sizeBytes) || 0),
      mimeType: String(f.mimeType || 'application/octet-stream'),
      sha256: String(f.sha256 || '').toLowerCase()
    }));
    this.totalBatchBytes = this.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    this.batchCompletedBytes = 0;
  }

  setPreopenedWriter(fileIndex: number, writer: FileSystemWritableLike): void {
    this.preopenedWriters.set(fileIndex, writer);
  }

  enqueueStart(index: number, fallbackMeta?: Partial<ReceivedManifestFile>): void {
    this.processingQueue = this.processingQueue.then(() => this.handleFileStart(index, fallbackMeta));
  }

  enqueueChunk(data: ArrayBuffer | Uint8Array): void {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.processingQueue = this.processingQueue.then(() => this.handleChunk(bytes));
  }

  enqueueEnd(index: number, declaredSha256?: string): void {
    this.processingQueue = this.processingQueue.then(() => this.handleFileEnd(index, declaredSha256));
  }

  enqueueBatchComplete(): void {
    this.processingQueue = this.processingQueue.then(async () => {
      if (this.aborted) return;
      if (this.currentFile) {
        await this.failAndAbort(`Incomplete file received: ${this.currentFile.name}`);
        return;
      }
      this.callbacks.onCompleted();
    });
  }

  private async handleFileStart(
    index: number,
    fallbackMeta?: Partial<ReceivedManifestFile>
  ): Promise<void> {
    if (this.aborted) return;
    if (this.startedAt === 0) this.startedAt = Date.now();

    const meta = this.files.find((f) => f.index === index) ?? {
      index,
      name: sanitizeFileName(String(fallbackMeta?.name || `file_${index}`)),
      sizeBytes: Math.max(0, Number(fallbackMeta?.sizeBytes) || 0),
      mimeType: String(fallbackMeta?.mimeType || 'application/octet-stream'),
      sha256: String(fallbackMeta?.sha256 || '').toLowerCase()
    };

    let writable: FileSystemWritableLike | null = this.preopenedWriters.get(index) ?? null;
    this.preopenedWriters.delete(index);

    if (!writable && this.openWriter) {
      try {
        writable = await this.openWriter(meta);
      } catch (err) {
        await this.failAndAbort(
          err instanceof Error ? err.message : `Could not open save destination for ${meta.name}.`
        );
        return;
      }
    }

    if (!writable && meta.sizeBytes > MAX_MEMORY_FALLBACK_BYTES) {
      await this.failAndAbort(
        `File "${meta.name}" (${formatBytes(meta.sizeBytes)}) exceeds browser in-memory limit (${formatBytes(MAX_MEMORY_FALLBACK_BYTES)}) without File System Access streaming.`
      );
      return;
    }

    this.currentFile = meta;
    this.currentWritable = writable;
    this.currentChunks = [];
    this.currentHasher = new Sha256();
    this.currentReceived = 0;
  }

  private async handleChunk(chunk: Uint8Array): Promise<void> {
    if (this.aborted || !this.currentFile || !this.currentHasher) return;
    const meta = this.currentFile;
    if (this.currentReceived + chunk.byteLength > meta.sizeBytes) {
      await this.failAndAbort(`Sender sent more bytes than declared for ${meta.name}.`);
      return;
    }
    if (!this.currentWritable && this.currentReceived + chunk.byteLength > MAX_MEMORY_FALLBACK_BYTES) {
      await this.failAndAbort(`File "${meta.name}" exceeded browser in-memory safety limit.`);
      return;
    }

    this.currentHasher.update(chunk);
    if (this.currentWritable) {
      await this.currentWritable.write(chunk);
    } else {
      this.currentChunks.push(chunk);
    }
    this.currentReceived += chunk.byteLength;

    const done = this.batchCompletedBytes + this.currentReceived;
    const pct =
      this.totalBatchBytes > 0 ? Math.min(100, Math.round((done / this.totalBatchBytes) * 100)) : 100;
    const elapsed = Math.max(0.2, (Date.now() - this.startedAt) / 1000);
    const speedBps = Math.round(done / elapsed);
    this.callbacks.onProgress(pct, `Receiving ${meta.name}`, done, this.totalBatchBytes, speedBps);
  }

  private async handleFileEnd(index: number, declaredSha256?: string): Promise<void> {
    if (this.aborted) return;
    const meta = this.currentFile;
    if (!meta || meta.index !== index || !this.currentHasher) {
      await this.failAndAbort('Protocol mismatch while finalizing received file.');
      return;
    }

    if (this.currentReceived !== meta.sizeBytes) {
      await this.failAndAbort(
        `Incomplete transfer for ${meta.name}: received ${this.currentReceived} of ${meta.sizeBytes} bytes.`
      );
      return;
    }

    const digest = this.currentHasher.digestHex().toLowerCase();
    const expected = (meta.sha256 || declaredSha256 || '').toLowerCase();
    if (expected && digest !== expected) {
      await this.failAndAbort(`SHA-256 verification failed for ${meta.name}.`);
      return;
    }

    const savedViaStream = Boolean(this.currentWritable);
    let blob: Blob | undefined;
    if (this.currentWritable) {
      await this.currentWritable.close();
      this.currentWritable = null;
    } else {
      blob = new Blob(this.currentChunks as BlobPart[], {
        type: meta.mimeType || 'application/octet-stream'
      });
    }

    this.batchCompletedBytes += meta.sizeBytes;
    this.currentFile = null;
    this.currentChunks = [];
    this.currentHasher = null;
    this.currentReceived = 0;

    this.callbacks.onFileSaved({
      index: meta.index,
      name: meta.name,
      sizeBytes: meta.sizeBytes,
      mimeType: meta.mimeType,
      sha256: digest,
      savedViaStream,
      blob
    });
  }

  private async failAndAbort(msg: string): Promise<void> {
    if (this.aborted) return;
    this.aborted = true;
    await this.abortCurrentWriters();
    this.callbacks.onError(msg);
  }

  async abortCurrentWriters(): Promise<void> {
    this.aborted = true;
    const w = this.currentWritable;
    this.currentWritable = null;
    this.currentFile = null;
    this.currentChunks = [];
    this.currentHasher = null;
    if (w?.abort) {
      await w.abort().catch(() => undefined);
    }
    for (const pre of this.preopenedWriters.values()) {
      if (pre.abort) {
        await pre.abort().catch(() => undefined);
      }
    }
    this.preopenedWriters.clear();
  }
}

export async function streamQueuedFilesOverDataChannel(opts: {
  dc: RTCDataChannel;
  files: QueuedFileItem<File>[];
  fileShaCache: Map<string, string>;
  isCancelled: () => boolean;
  isPaused: () => boolean;
  onProgress: (pct: number, label: string, stats: string) => void;
  onCompleted: (fileNames: string[], totalBytes: number, firstSha: string) => void;
  onError: (msg: string) => void;
}): Promise<void> {
  const { dc, files, fileShaCache } = opts;
  if (dc.readyState !== 'open') return;

  const totalBytes = files.reduce((sum, f) => sum + f.file.size, 0);
  let bytesSentTotal = 0;
  const startedAt = Date.now();
  try {
    dc.bufferedAmountLowThreshold = 256 * 1024;
  } catch {
    // Ignore read-only bufferedAmountLowThreshold on mock channels
  }

  try {
    for (let i = 0; i < files.length; i += 1) {
      const item = files[i];
      let sha = fileShaCache.get(item.id) ?? '';
      if (!sha) {
        const hasher = new Sha256();
        let off = 0;
        while (off < item.file.size) {
          const slice = item.file.slice(off, Math.min(item.file.size, off + 256 * 1024));
          hasher.update(new Uint8Array(await slice.arrayBuffer()));
          off += slice.size;
        }
        sha = hasher.digestHex();
        fileShaCache.set(item.id, sha);
      }

      dc.send(
        JSON.stringify({
          type: 'file-start',
          index: i,
          name: item.safeName,
          sizeBytes: item.file.size,
          mimeType: item.mimeType,
          sha256: sha
        })
      );

      let offset = 0;
      while (offset < item.file.size) {
        if (opts.isCancelled()) throw new Error('Transfer cancelled.');
        while (opts.isPaused()) {
          await new Promise((r) => setTimeout(r, 120));
          if (opts.isCancelled()) throw new Error('Transfer cancelled.');
        }
        while (dc.bufferedAmount > 1024 * 1024) {
          await new Promise<void>((resolve) => {
            const onLow = () => {
              dc.removeEventListener?.('bufferedamountlow', onLow);
              resolve();
            };
            dc.addEventListener?.('bufferedamountlow', onLow, { once: true });
            setTimeout(resolve, 150);
          });
        }

        const end = Math.min(item.file.size, offset + P2P_CHUNK_BYTES);
        const buf = await item.file.slice(offset, end).arrayBuffer();
        dc.send(buf);
        offset = end;
        const aggregate = bytesSentTotal + offset;
        const pct = totalBytes > 0 ? Math.min(100, Math.round((aggregate / totalBytes) * 100)) : 100;
        const elapsed = Math.max(0.2, (Date.now() - startedAt) / 1000);
        const speed = Math.round(aggregate / elapsed);
        const etaSec = speed > 0 ? Math.ceil(Math.max(0, totalBytes - aggregate) / speed) : 0;
        opts.onProgress(
          pct,
          `Sending ${item.safeName}`,
          `${formatBytes(aggregate)} / ${formatBytes(totalBytes)} · ${formatBytes(speed)}/s · ~${etaSec}s left`
        );
      }

      dc.send(JSON.stringify({ type: 'file-end', index: i, sha256: sha }));
      bytesSentTotal += item.file.size;
    }

    dc.send(JSON.stringify({ type: 'batch-complete' }));
    const firstSha = fileShaCache.get(files[0]?.id ?? '') ?? '';
    opts.onCompleted(
      files.map((f) => f.safeName),
      totalBytes,
      firstSha
    );
  } catch (err) {
    opts.onError(err instanceof Error ? err.message : 'Local WebRTC transfer failed.');
  }
}

export async function buildQueuedFileManifest(
  files: QueuedFileItem<File>[],
  fileShaCache: Map<string, string>
): Promise<ReceivedManifestFile[]> {
  const manifests: ReceivedManifestFile[] = [];
  for (let i = 0; i < files.length; i += 1) {
    const item = files[i];
    let sha = fileShaCache.get(item.id);
    if (!sha) {
      const hasher = new Sha256();
      let off = 0;
      while (off < item.file.size) {
        const slice = item.file.slice(off, Math.min(item.file.size, off + 256 * 1024));
        hasher.update(new Uint8Array(await slice.arrayBuffer()));
        off += slice.size;
      }
      sha = hasher.digestHex();
      fileShaCache.set(item.id, sha);
    }
    manifests.push({
      index: i,
      name: item.safeName,
      sizeBytes: item.file.size,
      mimeType: item.mimeType || 'application/octet-stream',
      sha256: sha
    });
  }
  return manifests;
}

export const DATA_CHANNEL_LABEL = 'droplink-files';
export const DATA_CHANNEL_PROTOCOL_VERSION = PROTOCOL_VERSION;
