import type {
  AspectRatioOption,
  CameraErrorState,
  FlashMode,
  HardwareCapabilities,
  LensInfo,
  ManualCameraState,
  RangeCap,
} from '../types';

interface ImageCaptureCapabilitiesLike {
  photoWidth?: { min: number; max: number; step?: number };
  photoHeight?: { min: number; max: number; step?: number };
  imageWidth?: { min: number; max: number; step?: number };
  imageHeight?: { min: number; max: number; step?: number };
  fillLightMode?: string[];
}

interface ImageCaptureLike {
  takePhoto(photoSettings?: {
    imageWidth?: number;
    imageHeight?: number;
    fillLightMode?: string;
    redEyeReduction?: boolean;
  }): Promise<Blob>;
  grabFrame(): Promise<ImageBitmap>;
  getPhotoCapabilities(): Promise<ImageCaptureCapabilitiesLike>;
}

declare global {
  interface Window {
    ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureLike;
  }
}

type ExtendedCapabilities = MediaTrackCapabilities & {
  zoom?: { min: number; max: number; step?: number };
  exposureCompensation?: { min: number; max: number; step?: number };
  iso?: { min: number; max: number; step?: number };
  exposureTime?: { min: number; max: number; step?: number };
  colorTemperature?: { min: number; max: number; step?: number };
  focusDistance?: { min: number; max: number; step?: number };
  focusMode?: string[];
  exposureMode?: string[];
  whiteBalanceMode?: string[];
  torch?: boolean;
  facingMode?: string[];
};

export interface FocusResult {
  supported: boolean;
  applied: boolean;
  mode: string;
}

export interface TrackEventCallbacks {
  onEnded?: () => void;
  onMute?: () => void;
  onUnmute?: () => void;
}

function toRangeCap(
  c: { min?: number; max?: number; step?: number } | undefined,
  fallbackStep = 0.1,
): RangeCap | undefined {
  if (!c || typeof c.min !== 'number' || typeof c.max !== 'number' || c.max <= c.min) {
    return undefined;
  }
  return {
    min: c.min,
    max: c.max,
    step: typeof c.step === 'number' && c.step > 0 ? c.step : fallbackStep,
  };
}

export function clampToRangeCap(value: number, cap: RangeCap): number {
  const clamped = Math.max(cap.min, Math.min(cap.max, value));
  if (cap.step <= 0) return clamped;
  const steps = Math.round((clamped - cap.min) / cap.step);
  return Math.max(cap.min, Math.min(cap.max, Number((cap.min + steps * cap.step).toFixed(4))));
}

export function classifyLens(device: MediaDeviceInfo): LensInfo {
  const raw = device.label || '';
  const lower = raw.toLowerCase();

  let facing: LensInfo['facing'] = 'unknown';
  if (
    lower.includes('front') ||
    lower.includes('user') ||
    lower.includes('selfie') ||
    lower.includes('facing front')
  ) {
    facing = 'user';
  } else if (
    lower.includes('back') ||
    lower.includes('rear') ||
    lower.includes('environment') ||
    lower.includes('facing back')
  ) {
    facing = 'environment';
  }

  let kindLabel = facing === 'user' ? 'Front' : '1×';
  let opticalFactor = 1;
  let score = facing === 'environment' ? 100 : facing === 'user' ? 20 : 50;

  if (lower.includes('ultra') && lower.includes('wide')) {
    kindLabel = '0.5×';
    opticalFactor = 0.5;
    score -= 10;
  } else if (lower.includes('0.5') || lower.includes('0,5') || lower.includes('0.6')) {
    kindLabel = '0.5×';
    opticalFactor = 0.5;
    score -= 10;
  } else if (lower.includes('tele') || lower.includes('periscope')) {
    kindLabel = 'Tele';
    opticalFactor = 3;
    score -= 5;
  } else if (lower.includes('macro') || lower.includes('depth')) {
    kindLabel = 'Macro';
    score -= 40;
  } else if (lower.includes('wide') || lower.includes('main') || lower.includes('camera2 0')) {
    kindLabel = '1×';
    opticalFactor = 1;
    score += 25;
  }

  if (/camera2?\s*0\b/i.test(lower) && facing === 'environment') {
    score += 20;
  }
  if (
    lower.includes('infrared') ||
    lower.includes('ir ') ||
    lower.includes('virtual') ||
    lower.includes('depth')
  ) {
    score -= 80;
  }

  return {
    deviceId: device.deviceId,
    label: raw || (facing === 'user' ? 'Front Camera' : 'Rear Camera'),
    facing,
    kindLabel,
    opticalFactor,
    score,
  };
}

export async function listAvailableLenses(): Promise<LensInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'videoinput')
    .map(classifyLens)
    .sort((a, b) => b.score - a.score);
}

export function pickBestLens(lenses: LensInfo[], facing: 'environment' | 'user'): LensInfo | undefined {
  const exact = lenses.filter((l) => l.facing === facing);
  if (exact.length > 0) return exact[0];
  if (facing === 'environment') {
    const unknown = lenses.filter((l) => l.facing === 'unknown');
    if (unknown.length > 0) return unknown[0];
  }
  return lenses[0];
}

export function detectSystemCapabilities(): Pick<
  HardwareCapabilities,
  | 'webgl2Supported'
  | 'webgpuSupported'
  | 'wasmSupported'
  | 'offscreenCanvasSupported'
  | 'rvfcSupported'
  | 'deviceMemoryGB'
  | 'hardwareConcurrency'
> {
  let webgl2Supported: boolean;
  try {
    const c = document.createElement('canvas');
    webgl2Supported = !!c.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
  } catch {
    webgl2Supported = false;
  }

  const nav = navigator as Navigator & { deviceMemory?: number; gpu?: unknown };
  const rvfcSupported =
    typeof HTMLVideoElement !== 'undefined' &&
    'requestVideoFrameCallback' in HTMLVideoElement.prototype;

  return {
    webgl2Supported,
    webgpuSupported: typeof nav.gpu === 'object' && nav.gpu !== null,
    wasmSupported: typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function',
    offscreenCanvasSupported: typeof OffscreenCanvas !== 'undefined',
    rvfcSupported,
    deviceMemoryGB: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 4,
    hardwareConcurrency: navigator.hardwareConcurrency || 4,
  };
}

export function mapCameraError(err: unknown): CameraErrorState {
  const e = err as { name?: string; message?: string };
  const name = e?.name || '';
  const msg = e?.message || 'Unable to access camera hardware.';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      code: 'permission-denied',
      title: 'Camera Permission Denied',
      message: 'Allow camera access in your browser site settings, then tap Retry.',
      recoverable: true,
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: 'not-found',
      title: 'No Camera Detected',
      message: 'Connect a camera or use Import Photo / Native Camera to process existing images.',
      recoverable: false,
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: 'in-use',
      title: 'Camera Busy',
      message: 'Another app or tab is using the camera. Close it and tap Retry.',
      recoverable: true,
    };
  }
  if (name === 'OverconstrainedError') {
    return {
      code: 'constraint',
      title: 'Resolution Unavailable',
      message: 'Requested camera mode is not supported. Falling back to best available.',
      recoverable: true,
    };
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return {
      code: 'unsupported',
      title: 'Camera API Unsupported',
      message: 'Open MistLens Pro over HTTPS in a modern browser, or use Import Photo.',
      recoverable: false,
    };
  }
  return {
    code: 'unknown',
    title: 'Camera Error',
    message: msg,
    recoverable: true,
  };
}

/**
 * Compute crop rectangle so saved photograph strictly matches selected preview aspect ratio.
 */
export function computeAspectCrop(
  srcW: number,
  srcH: number,
  ratio: AspectRatioOption,
): { sx: number; sy: number; sw: number; sh: number } {
  if (ratio === 'original' || srcW <= 0 || srcH <= 0) {
    return { sx: 0, sy: 0, sw: srcW, sh: srcH };
  }
  const target =
    ratio === '1:1'
      ? 1
      : ratio === '4:3'
        ? 4 / 3
        : ratio === '3:2'
          ? 3 / 2
          : ratio === '16:9'
            ? 16 / 9
            : 9 / 16;
  const srcRatio = srcW / srcH;
  if (srcRatio > target) {
    const sw = Math.max(2, Math.round(srcH * target));
    return { sx: Math.floor((srcW - sw) / 2), sy: 0, sw, sh: srcH };
  }
  const sh = Math.max(2, Math.round(srcW / target));
  return { sx: 0, sy: Math.floor((srcH - sh) / 2), sw: srcW, sh };
}

/**
 * Map a touch/click coordinate inside a CSS object-cover container to normalized [0..1]
 * sensor coordinates, accounting for aspect crop, mirrorX (front camera), and orientation.
 */
export function mapTouchToSensorCoords(
  clientX: number,
  clientY: number,
  containerRect: DOMRect,
  videoWidth: number,
  videoHeight: number,
  mirrorX: boolean,
): { x: number; y: number } {
  if (containerRect.width <= 0 || containerRect.height <= 0 || videoWidth <= 0 || videoHeight <= 0) {
    return { x: 0.5, y: 0.5 };
  }
  const cRatio = containerRect.width / containerRect.height;
  const vRatio = videoWidth / videoHeight;

  let drawW: number;
  let drawH: number;
  let offsetX = 0;
  let offsetY = 0;

  // object-cover scales video up to completely fill container
  if (vRatio > cRatio) {
    drawH = containerRect.height;
    drawW = drawH * vRatio;
    offsetX = (drawW - containerRect.width) * 0.5;
  } else {
    drawW = containerRect.width;
    drawH = drawW / vRatio;
    offsetY = (drawH - containerRect.height) * 0.5;
  }

  let nx = (clientX - containerRect.left + offsetX) / drawW;
  const ny = (clientY - containerRect.top + offsetY) / drawH;
  if (mirrorX) nx = 1 - nx;

  return {
    x: Math.max(0, Math.min(1, nx)),
    y: Math.max(0, Math.min(1, ny)),
  };
}

export class CameraEngine {
  private stream: MediaStream | null = null;
  private videoTrack: MediaStreamTrack | null = null;
  private imageCapture: ImageCaptureLike | null = null;
  private photoCaps: ImageCaptureCapabilitiesLike | null = null;
  private openGeneration = 0;
  private activeOpenPromise: Promise<unknown> | null = null;
  private zoomQueueBusy = false;
  private pendingZoom: number | null = null;
  private lastAppliedZoom: number | null = null;
  private focusModeActive = 'auto';
  private capabilities: HardwareCapabilities = {
    facingModes: [],
    deviceLabel: '',
    focusModes: [],
    exposureModes: [],
    whiteBalanceModes: [],
    torch: false,
    flash: false,
    imageCaptureSupported: false,
    maxStreamWidth: 0,
    maxStreamHeight: 0,
    activeFps: 0,
    ...detectSystemCapabilities(),
  };

  getStream(): MediaStream | null {
    return this.stream;
  }

  getTrack(): MediaStreamTrack | null {
    return this.videoTrack;
  }

  getFocusMode(): string {
    return this.focusModeActive;
  }

  getCapabilities(): HardwareCapabilities {
    return this.capabilities;
  }

  getCurrentSettings(): MediaTrackSettings | null {
    if (!this.videoTrack || typeof this.videoTrack.getSettings !== 'function') return null;
    return this.videoTrack.getSettings();
  }

  /**
   * Single-flight camera opener with generation counter.
   * Prevents duplicate getUserMedia streams, race conditions, and leaked tracks.
   * Requests a stable 1080p/720p preview stream at 30 FPS while preserving MAX still
   * resolution via ImageCapture.takePhoto().
   */
  async open(options: {
    facing: 'environment' | 'user';
    deviceId?: string;
    resolutionPreset: 'max' | '1080p' | '720p';
    callbacks?: TrackEventCallbacks;
  }): Promise<{
    stream: MediaStream;
    capabilities: HardwareCapabilities;
    settings: MediaTrackSettings;
    superseded?: boolean;
  }> {
    const gen = ++this.openGeneration;

    // Wait briefly if a previous open call is mid-flight so drivers don't collide
    if (this.activeOpenPromise) {
      await this.activeOpenPromise.catch(() => {});
      if (gen !== this.openGeneration) {
        throw Object.assign(new Error('Camera initialization superseded'), { name: 'AbortError' });
      }
    }

    const doOpen = async () => {
      this.stop();

      if (!navigator.mediaDevices?.getUserMedia) {
        throw Object.assign(new Error('getUserMedia is not available in this context.'), {
          name: 'NotSupportedError',
        });
      }

      // Stable preview stream sizing — max still capture still uses ImageCapture photoCapabilities.max
      const idealWidth =
        options.resolutionPreset === '720p' ? 1280 : options.resolutionPreset === 'max' ? 2560 : 1920;
      const idealHeight =
        options.resolutionPreset === '720p' ? 720 : options.resolutionPreset === 'max' ? 1440 : 1080;

      const attempts: MediaStreamConstraints[] = [
        {
          audio: false,
          video: options.deviceId
            ? {
                deviceId: { exact: options.deviceId },
                width: { ideal: idealWidth },
                height: { ideal: idealHeight },
                frameRate: { ideal: 30, max: 60 },
              }
            : {
                facingMode: { ideal: options.facing },
                width: { ideal: idealWidth },
                height: { ideal: idealHeight },
                frameRate: { ideal: 30, max: 60 },
              },
        },
        {
          audio: false,
          video: {
            facingMode: { ideal: options.facing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
          },
        },
        {
          audio: false,
          video: { facingMode: options.facing },
        },
        {
          audio: false,
          video: true,
        },
      ];

      let stream: MediaStream | null = null;
      let lastError: unknown;
      for (const c of attempts) {
        if (gen !== this.openGeneration) {
          throw Object.assign(new Error('Camera initialization superseded'), { name: 'AbortError' });
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia(c);
          break;
        } catch (err) {
          lastError = err;
          const n = (err as { name?: string })?.name;
          if (n === 'NotAllowedError' || n === 'PermissionDeniedError') throw err;
        }
      }

      if (!stream) throw lastError ?? new Error('Could not open camera stream.');

      // If superseded while awaiting permission/hardware, immediately release leaked tracks!
      if (gen !== this.openGeneration) {
        for (const t of stream.getTracks()) t.stop();
        throw Object.assign(new Error('Camera initialization superseded'), { name: 'AbortError' });
      }

      this.stream = stream;
      const track = stream.getVideoTracks()[0];
      if (!track) {
        this.stop();
        throw new Error('Camera stream contains no video track.');
      }
      this.videoTrack = track;

      // Attach lifecycle interruption listeners
      if (options.callbacks?.onEnded) track.addEventListener('ended', options.callbacks.onEnded);
      if (options.callbacks?.onMute) track.addEventListener('mute', options.callbacks.onMute);
      if (options.callbacks?.onUnmute) track.addEventListener('unmute', options.callbacks.onUnmute);

      const rawCaps: ExtendedCapabilities =
        typeof track.getCapabilities === 'function' ? (track.getCapabilities() as ExtendedCapabilities) : {};
      const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};

      // Establish stable continuous AF/AE/AWB ONCE at startup (never spammed later!)
      const initAdv: Record<string, unknown> = {};
      if (Array.isArray(rawCaps.focusMode) && rawCaps.focusMode.includes('continuous')) {
        initAdv.focusMode = 'continuous';
        this.focusModeActive = 'continuous';
      } else if (Array.isArray(rawCaps.focusMode) && rawCaps.focusMode.length > 0) {
        this.focusModeActive = rawCaps.focusMode[0];
      } else {
        this.focusModeActive = 'auto (browser)';
      }
      if (Array.isArray(rawCaps.exposureMode) && rawCaps.exposureMode.includes('continuous')) {
        initAdv.exposureMode = 'continuous';
      }
      if (Array.isArray(rawCaps.whiteBalanceMode) && rawCaps.whiteBalanceMode.includes('continuous')) {
        initAdv.whiteBalanceMode = 'continuous';
      }
      if (Object.keys(initAdv).length > 0) {
        await this.applyAdvanced(initAdv);
      }

      // Initialize ImageCapture API for full-resolution still photography
      this.imageCapture = null;
      this.photoCaps = null;
      if (typeof window !== 'undefined' && typeof window.ImageCapture === 'function') {
        try {
          const ic = new window.ImageCapture(track);
          this.imageCapture = ic;
          try {
            this.photoCaps = await ic.getPhotoCapabilities();
          } catch {
            this.photoCaps = null;
          }
        } catch {
          this.imageCapture = null;
        }
      }

      const fillModes = this.photoCaps?.fillLightMode ?? [];
      const sys = detectSystemCapabilities();
      const sExt = settings as MediaTrackSettings & { zoom?: number };
      this.lastAppliedZoom = typeof sExt.zoom === 'number' ? sExt.zoom : 1;

      this.capabilities = {
        facingModes: rawCaps.facingMode ?? [],
        deviceLabel: track.label || (options.facing === 'user' ? 'Front Camera' : 'Rear Camera'),
        zoom: toRangeCap(rawCaps.zoom, 0.1),
        exposureCompensation: toRangeCap(rawCaps.exposureCompensation, 0.25),
        iso: toRangeCap(rawCaps.iso, 50),
        exposureTime: toRangeCap(rawCaps.exposureTime, 1),
        colorTemperature: toRangeCap(rawCaps.colorTemperature, 100),
        focusDistance: toRangeCap(rawCaps.focusDistance, 0.01),
        focusModes: Array.isArray(rawCaps.focusMode) ? rawCaps.focusMode : [],
        exposureModes: Array.isArray(rawCaps.exposureMode) ? rawCaps.exposureMode : [],
        whiteBalanceModes: Array.isArray(rawCaps.whiteBalanceMode) ? rawCaps.whiteBalanceMode : [],
        torch: rawCaps.torch === true,
        flash: fillModes.includes('flash') || rawCaps.torch === true,
        imageCaptureSupported: this.imageCapture !== null,
        photoWidth: toRangeCap(this.photoCaps?.imageWidth ?? this.photoCaps?.photoWidth, 1),
        photoHeight: toRangeCap(this.photoCaps?.imageHeight ?? this.photoCaps?.photoHeight, 1),
        maxStreamWidth: settings.width ?? 0,
        maxStreamHeight: settings.height ?? 0,
        activeFps: settings.frameRate ?? 0,
        ...sys,
      };

      return { stream, capabilities: this.capabilities, settings };
    };

    const p = doOpen();
    this.activeOpenPromise = p;
    try {
      return await p;
    } finally {
      if (this.activeOpenPromise === p) this.activeOpenPromise = null;
    }
  }

  async applyAdvanced(constraints: Record<string, unknown>): Promise<boolean> {
    if (!this.videoTrack || this.videoTrack.readyState !== 'live') return false;
    if (typeof this.videoTrack.applyConstraints !== 'function') return false;
    try {
      await this.videoTrack.applyConstraints({
        advanced: [constraints as MediaTrackConstraintSet],
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Controlled queued zoom updater:
   *  - Clamps strictly to track min/max/step
   *  - Drops redundant intermediate pinch requests while driver is applying
   *  - Never restarts the camera or floods constraints
   */
  queueZoom(targetZoom: number): number {
    const cap = this.capabilities.zoom;
    if (!cap) return 1;
    const clamped = clampToRangeCap(targetZoom, cap);
    if (this.lastAppliedZoom !== null && Math.abs(clamped - this.lastAppliedZoom) < Math.max(0.01, cap.step * 0.4)) {
      return this.lastAppliedZoom;
    }
    this.pendingZoom = clamped;
    if (!this.zoomQueueBusy) {
      void this.flushZoomQueue();
    }
    return clamped;
  }

  private async flushZoomQueue(): Promise<void> {
    this.zoomQueueBusy = true;
    try {
      while (this.pendingZoom !== null) {
        const next = this.pendingZoom;
        this.pendingZoom = null;
        const ok = await this.applyAdvanced({ zoom: next });
        if (ok) this.lastAppliedZoom = next;
      }
    } finally {
      this.zoomQueueBusy = false;
    }
  }

  async applyManualState(state: Partial<ManualCameraState>): Promise<void> {
    const caps = this.capabilities;
    if (state.zoom !== undefined && caps.zoom) {
      this.queueZoom(state.zoom);
    }

    const adv: Record<string, unknown> = {};
    if (state.exposureCompensation !== undefined && caps.exposureCompensation) {
      adv.exposureCompensation = clampToRangeCap(state.exposureCompensation, caps.exposureCompensation);
    }
    if (state.exposureLock !== undefined && caps.exposureModes.length > 0) {
      const target = state.exposureLock ? 'manual' : 'continuous';
      if (caps.exposureModes.includes(target)) adv.exposureMode = target;
    }
    if (state.focusLock !== undefined && caps.focusModes.length > 0) {
      const target = state.focusLock ? 'manual' : 'continuous';
      if (caps.focusModes.includes(target)) {
        adv.focusMode = target;
        this.focusModeActive = target;
      }
    }
    if (state.focusDistance !== undefined && state.focusDistance !== null && caps.focusDistance) {
      if (caps.focusModes.includes('manual')) {
        adv.focusMode = 'manual';
        this.focusModeActive = 'manual';
      }
      adv.focusDistance = clampToRangeCap(state.focusDistance, caps.focusDistance);
    }
    if (state.iso !== undefined && state.iso !== null && caps.iso) {
      if (caps.exposureModes.includes('manual')) adv.exposureMode = 'manual';
      adv.iso = clampToRangeCap(state.iso, caps.iso);
    }
    if (state.exposureTime !== undefined && state.exposureTime !== null && caps.exposureTime) {
      if (caps.exposureModes.includes('manual')) adv.exposureMode = 'manual';
      adv.exposureTime = clampToRangeCap(state.exposureTime, caps.exposureTime);
    }
    if (state.whiteBalanceMode !== undefined && caps.whiteBalanceModes.length > 0) {
      if (caps.whiteBalanceModes.includes(state.whiteBalanceMode)) {
        adv.whiteBalanceMode = state.whiteBalanceMode;
      }
    }
    if (
      state.colorTemperature !== undefined &&
      state.colorTemperature !== null &&
      caps.colorTemperature
    ) {
      if (caps.whiteBalanceModes.includes('manual')) adv.whiteBalanceMode = 'manual';
      adv.colorTemperature = clampToRangeCap(state.colorTemperature, caps.colorTemperature);
    }
    if (state.flash !== undefined && caps.torch) {
      adv.torch = state.flash === 'torch';
    }

    if (Object.keys(adv).length > 0) {
      await this.applyAdvanced(adv);
    }
  }

  /** Honest tap-to-focus: reports whether hardware focus/POI actually succeeded. */
  async tapToFocus(normX: number, normY: number): Promise<FocusResult> {
    const caps = this.capabilities;
    const hasFocusMode =
      caps.focusModes.includes('single-shot') || caps.focusModes.includes('continuous');
    if (!hasFocusMode && !this.videoTrack) {
      return { supported: false, applied: false, mode: 'unsupported' };
    }
    if (!hasFocusMode) {
      // Browser does not expose pointsOfInterest / focusMode control — do NOT claim success
      return { supported: false, applied: false, mode: 'auto (browser)' };
    }

    const x = Math.max(0, Math.min(1, normX));
    const y = Math.max(0, Math.min(1, normY));
    const targetMode = caps.focusModes.includes('single-shot') ? 'single-shot' : 'continuous';
    const ok = await this.applyAdvanced({
      pointsOfInterest: [{ x, y }],
      focusMode: targetMode,
    });
    if (ok) this.focusModeActive = targetMode;
    return { supported: true, applied: ok, mode: this.focusModeActive };
  }

  private async frameToBlob(
    source: HTMLVideoElement | ImageBitmap,
    srcW: number,
    srcH: number,
    aspectRatio: AspectRatioOption,
    mirrorX: boolean,
    quality = 0.96,
  ): Promise<{ blob: Blob; width: number; height: number }> {
    const { sx, sy, sw, sh } = computeAspectCrop(srcW, srcH, aspectRatio);
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not create capture canvas context.');
    if (mirrorX) {
      ctx.translate(sw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode captured frame.'))),
        'image/jpeg',
        quality,
      );
    });
    canvas.width = 0;
    canvas.height = 0;
    return { blob, width: sw, height: sh };
  }

  async captureStill(
    videoEl: HTMLVideoElement | null,
    options: {
      flash?: FlashMode;
      preferMaxRes?: boolean;
      aspectRatio?: AspectRatioOption;
      mirrorX?: boolean;
    } = {},
  ): Promise<{ blob: Blob; width: number; height: number; method: 'image-capture' | 'video-frame' }> {
    const flash = options.flash ?? 'off';
    const preferMaxRes = options.preferMaxRes ?? true;
    const aspectRatio = options.aspectRatio ?? 'original';
    const mirrorX = options.mirrorX ?? false;

    // 1. Prefer genuine full-resolution ImageCapture.takePhoto()
    if (this.imageCapture) {
      try {
        const photoSettings: {
          imageWidth?: number;
          imageHeight?: number;
          fillLightMode?: string;
        } = {};
        if (preferMaxRes && this.capabilities.photoWidth && this.capabilities.photoHeight) {
          photoSettings.imageWidth = this.capabilities.photoWidth.max;
          photoSettings.imageHeight = this.capabilities.photoHeight.max;
        }
        if (flash === 'on' && this.photoCaps?.fillLightMode?.includes('flash')) {
          photoSettings.fillLightMode = 'flash';
        }
        const rawBlob = await this.imageCapture.takePhoto(
          Object.keys(photoSettings).length > 0 ? photoSettings : undefined,
        );
        const bmp = await createImageBitmap(rawBlob);
        if (aspectRatio === 'original' && !mirrorX) {
          const w = bmp.width;
          const h = bmp.height;
          bmp.close();
          return { blob: rawBlob, width: w, height: h, method: 'image-capture' };
        }
        // Apply preview-matched crop/mirror while keeping full sensor pixel density
        const framed = await this.frameToBlob(bmp, bmp.width, bmp.height, aspectRatio, mirrorX, 0.97);
        bmp.close();
        return { ...framed, method: 'image-capture' };
      } catch {
        // Fallback cleanly to video-frame capture below
      }
    }

    // 2. Fallback: native full video stream frame (framed & mirrored identically to preview)
    if (!videoEl || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
      throw new Error('Video stream is not ready to capture a frame.');
    }
    const framed = await this.frameToBlob(
      videoEl,
      videoEl.videoWidth,
      videoEl.videoHeight,
      aspectRatio,
      mirrorX,
      0.96,
    );
    return { ...framed, method: 'video-frame' };
  }

  async captureExposureBracket(
    videoEl: HTMLVideoElement | null,
    evOffsets: number[] = [-1.4, 0, 1.4],
    aspectRatio: AspectRatioOption = 'original',
    mirrorX = false,
  ): Promise<{
    blobs: Blob[];
    width: number;
    height: number;
    bracketed: boolean;
    method: 'image-capture' | 'video-frame';
  }> {
    const evCap = this.capabilities.exposureCompensation;
    if (!evCap) {
      const single = await this.captureStill(videoEl, {
        flash: 'off',
        preferMaxRes: true,
        aspectRatio,
        mirrorX,
      });
      return {
        blobs: [single.blob],
        width: single.width,
        height: single.height,
        bracketed: false,
        method: single.method,
      };
    }

    const prevSettings = this.getCurrentSettings() as
      | (MediaTrackSettings & { exposureCompensation?: number })
      | null;
    const baseEv = prevSettings?.exposureCompensation ?? 0;
    const blobs: Blob[] = [];
    let w = 0;
    let h = 0;
    let method: 'image-capture' | 'video-frame' = 'video-frame';

    try {
      for (const delta of evOffsets) {
        const targetEv = clampToRangeCap(baseEv + delta, evCap);
        const applied = await this.applyAdvanced({ exposureCompensation: targetEv });
        if (!applied && blobs.length > 0) break;
        // Brief settle window for AE pipeline on physical sensor
        await new Promise((r) => setTimeout(r, 85));
        const frame = await this.captureStill(videoEl, {
          flash: 'off',
          preferMaxRes: false,
          aspectRatio,
          mirrorX,
        });
        blobs.push(frame.blob);
        w = frame.width;
        h = frame.height;
        method = frame.method;
      }
    } finally {
      // Always restore original exposure even if capture threw
      await this.applyAdvanced({ exposureCompensation: baseEv });
    }

    return { blobs, width: w, height: h, bracketed: blobs.length >= 2, method };
  }

  async captureBurst(
    videoEl: HTMLVideoElement | null,
    frameCount: number,
    aspectRatio: AspectRatioOption = 'original',
    mirrorX = false,
  ): Promise<{ blobs: Blob[]; width: number; height: number; method: 'image-capture' | 'video-frame' }> {
    const count = Math.max(1, Math.min(8, frameCount));
    if (count === 1 || !videoEl || videoEl.videoWidth === 0) {
      const single = await this.captureStill(videoEl, {
        flash: 'off',
        preferMaxRes: true,
        aspectRatio,
        mirrorX,
      });
      return { blobs: [single.blob], width: single.width, height: single.height, method: single.method };
    }

    const blobs: Blob[] = [];
    let w = 0;
    let h = 0;
    for (let i = 0; i < count; i++) {
      const framed = await this.frameToBlob(
        videoEl,
        videoEl.videoWidth,
        videoEl.videoHeight,
        aspectRatio,
        mirrorX,
        0.95,
      );
      blobs.push(framed.blob);
      w = framed.width;
      h = framed.height;
      if (i < count - 1) {
        await new Promise((r) => setTimeout(r, 34));
      }
    }
    return { blobs, width: w, height: h, method: 'video-frame' };
  }

  stop(): void {
    this.pendingZoom = null;
    this.lastAppliedZoom = null;
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
    }
    this.stream = null;
    this.videoTrack = null;
    this.imageCapture = null;
    this.photoCaps = null;
  }
}
