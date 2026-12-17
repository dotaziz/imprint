import { DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { appStorage } from './storage';
import { readCameraPreferences, saveCameraPreferences } from './cameraPreferences';
import { browserFrameReady, browserStreamLive, cameraCancelled, cameraOperation, nativeFrameReady, waitForCamera } from './cameraReadiness';

type CameraMode = 'browser' | 'native' | null;
type CameraStatus = { available: boolean; running: boolean; label?: string; error?: string };

/**
 * useCamera: a browser camera or the IPEVO over the Mac connection, with rotation/mirroring and frame capture.
 * React's refs become setters: the capture view registers its <video>/<img> with setVideo / setNativeImage
 * (primary) or setPreviewVideo / setPreviewImage (a second preview of the same camera). Call in an injection context.
 */
export function injectCamera() {
  let video: HTMLVideoElement | null = null;
  let nativeImage: HTMLImageElement | null = null;
  let previewVideo: HTMLVideoElement | null = null;
  let previewImage: HTMLImageElement | null = null;
  let stream: MediaStream | null = null;
  let requestCounter = 0;
  let nativeStop: Promise<unknown> | null = null;
  let nativeFrameUrlCurrent: string | null = null;
  let nativeFrameFetchedAt = 0;
  let nativeStartedAt = 0;
  let modeCurrent: CameraMode = null;
  let startup: { mode: Exclude<CameraMode, null>; requestId: number; promise: Promise<void>; controller: AbortController } | null = null;

  const nativeFrameUrl = signal<string | null>(null);
  const devices = signal<MediaDeviceInfo[]>([]);
  const deviceId = signal('');
  const deviceLabel = signal('');
  const mode = signal<CameraMode>(null);
  const active = signal(false);
  const starting = signal(false);
  const error = signal('');
  const initialPreferences = readCameraPreferences();
  const rotation = signal(initialPreferences.rotation);
  const mirrored = signal(initialPreferences.mirrored);

  effect(() => saveCameraPreferences({ rotation: rotation(), mirrored: mirrored() }));

  function attachStream() {
    if (modeCurrent !== 'browser' || !untracked(active)) return;
    for (const element of [video, previewVideo]) {
      if (!element || element.srcObject === stream) continue;
      element.srcObject = stream;
      void element.play().catch(() => error.set('Camera preview could not play. Try restarting the camera.'));
    }
  }

  function stop() {
    requestCounter += 1;
    const pending = startup;
    startup = null;
    pending?.controller.abort();
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    for (const element of [video, previewVideo]) if (element) element.srcObject = null;
    if (modeCurrent === 'native' || pending?.mode === 'native') nativeStop = fetch('/api/camera/stop', { method: 'POST', keepalive: true }).catch(() => undefined);
    if (nativeFrameUrlCurrent) URL.revokeObjectURL(nativeFrameUrlCurrent);
    nativeFrameUrlCurrent = null;
    nativeFrameFetchedAt = 0;
    nativeFrameUrl.set(null);
    active.set(false);
    starting.set(false);
    modeCurrent = null;
    mode.set(null);
  }

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const found = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'videoinput');
    devices.set(found);
    return found;
  }

  function beginStart(kind: Exclude<CameraMode, null>, requestedId?: string) {
    stop();
    error.set('');
    starting.set(true);
    const requestId = ++requestCounter;
    const controller = new AbortController();
    const valid = () => requestCounter === requestId && !controller.signal.aborted;
    const check = () => { if (!valid()) throw cameraCancelled(); };
    let localStream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      check();
      if (kind === 'native') {
        await nativeStop;
        check();
        const response = await fetch('/api/camera/start', { method: 'POST', signal: controller.signal });
        const status = await response.json() as CameraStatus;
        check();
        if (!response.ok || !status.available || !status.running) throw new Error(status.error || 'IPEVO is unavailable on this Mac. Check its USB connection.');
        deviceId.set('native-ipevo');
        deviceLabel.set(`${status.label || 'IPEVO V4K'} · Mac connection`);
        nativeStartedAt = Date.now();
      } else {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot access the camera. Use IPEVO on this Mac or upload a photo.');
        const getStream = async (constraints: MediaStreamConstraints) => {
          const next = await navigator.mediaDevices.getUserMedia(constraints);
          if (!valid()) { next.getTracks().forEach(track => track.stop()); throw cameraCancelled(); }
          localStream = next;
          return next;
        };
        let current = await getStream({ audio: false, video: requestedId ? { deviceId: { exact: requestedId }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } } });
        const found = await refreshDevices();
        check();
        const preferred = !requestedId && found.find(device => /ipevo|v4k/i.test(device.label));
        if (preferred && current.getVideoTracks()[0].getSettings().deviceId !== preferred.deviceId) {
          current.getTracks().forEach(track => track.stop());
          current = await getStream({ audio: false, video: { deviceId: { exact: preferred.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
        }
        check();
        stream = current;
        const track = current.getVideoTracks()[0];
        const actualId = track.getSettings().deviceId || requestedId || '';
        deviceId.set(actualId);
        deviceLabel.set(found.find(device => device.deviceId === actualId)?.label || track.label || 'Browser camera');
      }
      check();
      appStorage.setItem('imprint:cameraSource', JSON.stringify({ mode: kind, deviceId: stream?.getVideoTracks()[0]?.getSettings().deviceId }));
      modeCurrent = kind;
      mode.set(kind);
      active.set(true);
      attachStream();
    };
    const promise = Promise.race([
      // Defer until `startup` has been installed, so Stop also cancels startup.
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(kind === 'native'
          ? 'IPEVO took too long to start. Check its USB connection and try again, or upload a photo.'
          : 'Browser camera permission timed out. Use IPEVO on this Mac or upload a photo.')), kind === 'native' ? 40000 : 20000);
        controller.signal.addEventListener('abort', () => reject(cameraCancelled()), { once: true });
      }),
    ]).catch(cause => {
      (localStream as MediaStream | null)?.getTracks().forEach(track => track.stop());
      if (requestCounter === requestId) {
        stop();
        const name = cause instanceof DOMException ? cause.name : '';
        const message = name === 'NotAllowedError' ? 'Camera permission was denied. Use IPEVO on this Mac, type your work, or upload a photo.'
          : name === 'NotFoundError' ? 'No browser camera was found. Use IPEVO on this Mac or upload a photo.'
            : cause instanceof Error ? cause.message : 'Could not start this camera.';
        error.set(message);
        if (name !== 'AbortError') throw new Error(message);
      }
      throw cause;
    }).finally(() => {
      clearTimeout(timer);
      if (startup?.requestId === requestId) {
        startup = null;
        starting.set(false);
      }
    });
    startup = { mode: kind, requestId, promise, controller };
    return promise;
  }

  // Button handlers keep failures in camera.error; captureWhenReady propagates them.
  const start = async (requestedId?: string) => { await beginStart('browser', requestedId).catch(() => undefined); };
  const startNative = async () => { await beginStart('native').catch(() => undefined); };
  const startPreferred = async (nativeAvailable: boolean) => {
    let saved: { mode?: string; deviceId?: string } = {};
    try { saved = JSON.parse(appStorage.getItem('imprint:cameraSource') || '{}'); } catch { /* use defaults */ }
    await beginStart(saved?.mode === 'browser' || !nativeAvailable ? 'browser' : 'native', saved?.deviceId).catch(() => undefined);
  };

  // Native frames: poll the latest JPEG while the native camera runs.
  effect(onCleanup => {
    if (mode() !== 'native' || !active()) return;
    let cancelled = false;
    const requestId = requestCounter;
    const valid = () => !cancelled && requestCounter === requestId && modeCurrent === 'native';
    let inFlight = false;
    const lost = (message: string) => {
      if (Date.now() - (nativeFrameFetchedAt || nativeStartedAt) > (nativeFrameFetchedAt ? 5000 : 10000)) { stop(); error.set(message); }
    };
    const loadFrame = async () => {
      if (!valid() || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const response = await fetch(`/api/camera/frame.jpg?t=${Date.now()}`, { cache: 'no-store' });
        if (!valid()) return;
        if (!response.ok) { lost('IPEVO stopped sending frames. Check its connection, then start it again.'); return; }
        const capturedAt = Number(response.headers.get('X-Frame-Captured-At'));
        if (!Number.isFinite(capturedAt) || capturedAt <= 0 || Date.now() - capturedAt > 5000) {
          stop();
          error.set('IPEVO frame is stale. Restart the camera before sending work.');
          return;
        }
        const blob = await response.blob();
        if (!valid() || document.hidden) return;
        const url = URL.createObjectURL(blob);
        const previous = nativeFrameUrlCurrent;
        nativeFrameUrlCurrent = url;
        nativeFrameFetchedAt = capturedAt;
        nativeFrameUrl.set(url);
        if (previous) window.setTimeout(() => URL.revokeObjectURL(previous), 2000);
      } catch {
        if (valid()) lost('IPEVO preview lost its connection. Check the camera, then start it again.');
      } finally { inFlight = false; }
    };
    void loadFrame();
    const timer = window.setInterval(() => void loadFrame(), 1000);
    onCleanup(() => { cancelled = true; window.clearInterval(timer); });
  });

  effect(onCleanup => {
    if (mode() !== 'native') return;
    const visibility = () => {
      if (!document.hidden) return;
      if (nativeFrameUrlCurrent) URL.revokeObjectURL(nativeFrameUrlCurrent);
      nativeFrameUrlCurrent = null;
      nativeFrameFetchedAt = 0;
      nativeFrameUrl.set(null);
    };
    document.addEventListener('visibilitychange', visibility);
    onCleanup(() => document.removeEventListener('visibilitychange', visibility));
  });

  function source() {
    const element = [video, previewVideo].find(node => browserFrameReady(node, stream));
    if (modeCurrent === 'browser' && element) return { element, width: element.videoWidth, height: element.videoHeight };
    const image = [nativeImage, previewImage].find(node => nativeFrameReady(node, nativeFrameUrlCurrent, nativeFrameFetchedAt));
    if (modeCurrent === 'native' && image) return { element: image, width: image.naturalWidth, height: image.naturalHeight };
    return null;
  }

  function capture(quality = 0.84, maxSide = 1800) {
    try {
      const current = source();
      if (!current || current.width <= 0 || current.height <= 0) return null;
      const scale = Math.min(1, maxSide / Math.max(current.width, current.height));
      const width = Math.round(current.width * scale);
      const height = Math.round(current.height * scale);
      if (!width || !height) return null;
      const turn = untracked(rotation), flip = untracked(mirrored);
      const sideways = turn % 180 !== 0;
      const canvas = document.createElement('canvas');
      canvas.width = sideways ? height : width;
      canvas.height = sideways ? width : height;
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.translate(canvas.width / 2, canvas.height / 2);
      context.rotate(turn * Math.PI / 180);
      if (flip) context.scale(-1, 1);
      context.drawImage(current.element, -width / 2, -height / 2, width, height);
      const image = canvas.toDataURL('image/jpeg', quality);
      return image.startsWith('data:image/jpeg;base64,') ? image : null;
    } catch {
      // A native image can be replaced between source selection and drawImage.
      return null;
    }
  }

  async function captureWhenReady(preferNative: boolean, signal?: AbortSignal) {
    if (signal?.aborted) throw cameraCancelled();
    const disconnectedBrowser = modeCurrent === 'browser' && !browserStreamLive(stream);
    const previousDeviceId = disconnectedBrowser ? stream?.getVideoTracks()[0]?.getSettings().deviceId : undefined;
    const initiated = !startup && (!modeCurrent || disconnectedBrowser);
    const pending = startup?.promise || (initiated ? beginStart(disconnectedBrowser ? 'browser' : preferNative ? 'native' : 'browser', previousDeviceId) : null);
    const requestId = requestCounter;
    const abort = () => { if (initiated && requestCounter === requestId) stop(); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (pending) await cameraOperation(pending, signal);
      const valid = () => requestCounter === requestId;
      const image = await waitForCamera(capture, { signal, valid, timeoutMs: 10000, timeoutMessage: 'The camera started but its picture is not ready. Try restarting it, or upload a photo.' });
      if (signal?.aborted || !valid()) throw cameraCancelled();
      return image;
    } finally { signal?.removeEventListener('abort', abort); }
  }

  const pagehide = () => stop();
  window.addEventListener('pagehide', pagehide);
  inject(DestroyRef).onDestroy(() => { window.removeEventListener('pagehide', pagehide); stop(); });

  return {
    setVideo: (element: HTMLVideoElement | null) => { video = element; attachStream(); },
    setNativeImage: (element: HTMLImageElement | null) => { nativeImage = element; },
    setPreviewVideo: (element: HTMLVideoElement | null) => {
      previewVideo = element;
      if (element && stream) { element.srcObject = stream; void element.play().catch(() => undefined); }
    },
    setPreviewImage: (element: HTMLImageElement | null) => { previewImage = element; },
    nativeFrameUrl: nativeFrameUrl.asReadonly(), devices: devices.asReadonly(), deviceId: deviceId.asReadonly(), deviceLabel: deviceLabel.asReadonly(),
    mode: mode.asReadonly(), active: active.asReadonly(), starting: starting.asReadonly(), error: error.asReadonly(),
    dismissError: () => error.set(''),
    rotation: rotation.asReadonly(), mirrored: mirrored.asReadonly(),
    setRotation: (next: number | ((value: number) => number)) => rotation.set(typeof next === 'function' ? next(untracked(rotation)) : next),
    setMirrored: (next: boolean | ((value: boolean) => boolean)) => mirrored.set(typeof next === 'function' ? next(untracked(mirrored)) : next),
    start, startNative, startPreferred, stop, capture, captureWhenReady,
  };
}
export type CameraController = ReturnType<typeof injectCamera>;
