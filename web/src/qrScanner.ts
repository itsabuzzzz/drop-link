import jsQR from 'jsqr';
import type { CameraPermState } from './permissions';

export interface QrScannerSession {
  stop: () => void;
}

export interface QrScannerError {
  message: string;
  permissionState: CameraPermState;
}

/**
 * Starts the camera ONLY when explicitly requested by user tap.
 * Requests rear camera when available and stops all media tracks immediately on close/decode/error.
 */
export async function startQrScanner(
  videoEl: HTMLVideoElement,
  onDecoded: (rawText: string) => void,
  onError: (err: QrScannerError) => void,
  onPermissionGranted?: () => void
): Promise<QrScannerSession> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    onError({
      permissionState: 'unavailable',
      message:
        'Camera scanning requires HTTPS or localhost in this browser. Enter the local Wi-Fi IP and 6-digit code manually.'
    });
    return { stop: () => undefined };
  }

  let stream: MediaStream | null = null;
  let stopped = false;
  let rafId = 0;

  const stop = () => {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      stream = null;
    }
    videoEl.srcObject = null;
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
    if (stopped) {
      stop();
      return { stop };
    }

    onPermissionGranted?.();
    videoEl.srcObject = stream;
    videoEl.setAttribute('playsinline', 'true');
    await videoEl.play();

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const tick = () => {
      if (stopped) return;
      if (videoEl.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA && ctx) {
        const w = videoEl.videoWidth;
        const h = videoEl.videoHeight;
        if (w > 0 && h > 0) {
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(videoEl, 0, 0, w, h);
          const imageData = ctx.getImageData(0, 0, w, h);
          const code = jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
          if (code?.data) {
            stop();
            onDecoded(code.data);
            return;
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
  } catch (err) {
    stop();
    const errName = err instanceof Error ? err.name : '';
    if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
      onError({
        permissionState: 'denied',
        message:
          'Camera permission denied. Enable Camera access in your browser site settings (tap the address-bar lock/aA icon) or enter the 6-digit pairing code manually below.'
      });
    } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
      onError({
        permissionState: 'unavailable',
        message: 'No camera was found on this device. Enter the Wi-Fi IP and 6-digit code manually.'
      });
    } else {
      onError({
        permissionState: 'unavailable',
        message: 'Could not open camera right now. Enter the Wi-Fi IP and 6-digit code manually.'
      });
    }
  }

  return { stop };
}
