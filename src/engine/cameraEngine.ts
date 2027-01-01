import type {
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

export function classifyLens(device: MediaDeviceInfo): LensInfo {
  const raw = device.label || '';
  const lower = raw.toLowerCase();

  let facing: LensInfo['facing'] = 'unknown';
  if (lower.includes('front') || lower.includes('user') || lower.includes('selfie') || lower.includes('facing front')) {
    facing = 'user';
  } else if (
    lower.includes('back') ||
    lower.includes('rear') ||
    lower.includes('environment') ||
    lower.includes('facing back')
  ) {
    facing = 'environment';
  }

  let kindLabel = facing === 'user' ? 'Front' : 'Main';
  let score = facing === 'environment' ? 100 : facing === 'user' ? 20 : 50;

  if (lower.includes('ultra') && lower.includes('wide')) {
    kindLabel = 'Ultra';
    score -= 10;
  } else if (lower.includes('0.5') || lower.includes('0,5')) {
    kindLabel = 'Ultra';
    score -= 10;
  } else if (lower.includes('tele') || lower.includes('zoom') || lower.includes('periscope')) {
    kindLabel = 'Tele';
    score -= 5;
  } else if (lower.includes('macro') || lower.includes('depth')) {
    kindLabel = 'Macro';
    score -= 40;
  } else if (lower.includes('wide') || lower.includes('main') || lower.includes('camera2 0')) {
    kindLabel = '1×';
    score += 25;
  }

  // Prefer primary rear camera index 0 on Android Chrome ("camera2 0, facing back")
  if (/camera2?\s*0\b/i.test(lower) && facing === 'environment') {
    score += 20;
  }
  // Avoid virtual IR/depth/aux streams
  if (lower.includes('infrared') || lower.includes('ir ') || lower.includes('virtual') || lower.includes('depth')) {
    score -= 80;
  }

  return {
    deviceId: device.deviceId,
    label: raw || (facing === 'user' ? 'Front Camera' : 'Rear Camera'),
    facing,
    kindLabel,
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
  return {
    webgl2Supported,
    webgpuSupported: typeof nav.gpu === 'object' && nav.gpu !== null,
    wasmSupported: typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function',
    offscreenCanvasSupported: typeof OffscreenCanvas !== 'undefined',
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
      message: 'Requested camera mode is not supported on this device. Falling back to best available.',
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

export class CameraEngine {
  private stream: MediaStream | null = null;
  private videoTrack: MediaStreamTrack | null = null;
  private imageCapture: ImageCaptureLike | null = null;
  private photoCaps: ImageCaptureCapabilitiesLike | null = null;
  private capabilities: HardwareCapabilities = {
    facingModes: [],
    focusModes: [],
    exposureModes: [],
    whiteBalanceModes: [],
    torch: false,
    flash: false,
    imageCaptureSupported: false,
    maxStreamWidth: 0,
    maxStreamHeight: 0,
    ...detectSystemCapabilities(),
  };

  getStream(): MediaStream | null {
    return this.stream;
  }

  getTrack(): MediaStreamTrack | null {
    return this.videoTrack;
  }

  getCapabilities(): HardwareCapabilities {
    return this.capabilities;
  }

  getCurrentSettings(): MediaTrackSettings | null {
    if (!this.videoTrack || typeof this.videoTrack.getSettings !== 'function') return null;
    return this.videoTrack.getSettings();
  }

  async open(options: {
    facing: 'environment' | 'user';
    deviceId?: string;
    resolutionPreset: 'max' | '4k-cap' | '1080p';
  }): Promise<{ stream: MediaStream; capabilities: HardwareCapabilities; settings: MediaTrackSettings }> {
    this.stop();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw Object.assign(new Error('getUserMedia is not available in this context.'), {
        name: 'NotSupportedError',
      });
    }

    const idealWidth =
      options.resolutionPreset === 'max' ? 4096 : options.resolutionPreset === '4k-cap' ? 3840 : 1920;
    const idealHeight =
      options.resolutionPreset === 'max' ? 3072 : options.resolutionPreset === '4k-cap' ? 2160 : 1080;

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
          width: { ideal: 1920 },
          height: { ideal: 1080 },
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
      try {
        stream = await navigator.mediaDevices.getUserMedia(c);
        break;
      } catch (err) {
        lastError = err;
        const n = (err as { name?: string })?.name;
        // Don't keep retrying if permission explicitly denied
        if (n === 'NotAllowedError' || n === 'PermissionDeniedError') {
          throw err;
        }
      }
    }

    if (!stream) {
      throw lastError ?? new Error('Could not open camera stream.');
    }

    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    if (!track) {
      this.stop();
      throw new Error('Camera stream contains no video track.');
    }
    this.videoTrack = track;

    // Inspect track capabilities safely
    const rawCaps: ExtendedCapabilities =
      typeof track.getCapabilities === 'function' ? (track.getCapabilities() as ExtendedCapabilities) : {};
    const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};

    // Initialize ImageCapture API when available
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

    this.capabilities = {
      facingModes: rawCaps.facingMode ?? [],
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
      ...sys,
    };

    return { stream, capabilities: this.capabilities, settings };
  }

  async applyAdvanced(constraints: Record<string, unknown>): Promise<boolean> {
    if (!this.videoTrack || typeof this.videoTrack.applyConstraints !== 'function') return false;
    try {
      await this.videoTrack.applyConstraints({
        advanced: [constraints as MediaTrackConstraintSet],
      });
      return true;
    } catch {
      return false;
    }
  }

  async applyManualState(state: Partial<ManualCameraState>): Promise<void> {
    const caps = this.capabilities;
    const adv: Record<string, unknown> = {};

    if (state.zoom !== undefined && caps.zoom) {
      adv.zoom = Math.max(caps.zoom.min, Math.min(caps.zoom.max, state.zoom));
    }
    if (state.exposureCompensation !== undefined && caps.exposureCompensation) {
      adv.exposureCompensation = Math.max(
        caps.exposureCompensation.min,
        Math.min(caps.exposureCompensation.max, state.exposureCompensation),
      );
    }
    if (state.exposureLock !== undefined && caps.exposureModes.length > 0) {
      const target = state.exposureLock ? 'manual' : 'continuous';
      if (caps.exposureModes.includes(target)) adv.exposureMode = target;
    }
    if (state.focusLock !== undefined && caps.focusModes.length > 0) {
      const target = state.focusLock ? 'manual' : 'continuous';
      if (caps.focusModes.includes(target)) adv.focusMode = target;
    }
    if (state.focusDistance !== undefined && state.focusDistance !== null && caps.focusDistance) {
      if (caps.focusModes.includes('manual')) adv.focusMode = 'manual';
      adv.focusDistance = Math.max(
        caps.focusDistance.min,
        Math.min(caps.focusDistance.max, state.focusDistance),
      );
    }
    if (state.iso !== undefined && state.iso !== null && caps.iso) {
      if (caps.exposureModes.includes('manual')) adv.exposureMode = 'manual';
      adv.iso = Math.max(caps.iso.min, Math.min(caps.iso.max, state.iso));
    }
    if (state.exposureTime !== undefined && state.exposureTime !== null && caps.exposureTime) {
      if (caps.exposureModes.includes('manual')) adv.exposureMode = 'manual';
      adv.exposureTime = Math.max(
        caps.exposureTime.min,
        Math.min(caps.exposureTime.max, state.exposureTime),
      );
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
      adv.colorTemperature = Math.max(
        caps.colorTemperature.min,
        Math.min(caps.colorTemperature.max, state.colorTemperature),
      );
    }
    if (state.flash !== undefined && caps.torch) {
      adv.torch = state.flash === 'torch';
    }

    if (Object.keys(adv).length > 0) {
      await this.applyAdvanced(adv);
    }
  }

  async tapToFocus(normX: number, normY: number): Promise<boolean> {
    const caps = this.capabilities;
    const x = Math.max(0, Math.min(1, normX));
    const y = Math.max(0, Math.min(1, normY));
    const adv: Record<string, unknown> = {
      pointsOfInterest: [{ x, y }],
    };
    if (caps.focusModes.includes('single-shot')) {
      adv.focusMode = 'single-shot';
    } else if (caps.focusModes.includes('continuous')) {
      adv.focusMode = 'continuous';
    }
    const ok = await this.applyAdvanced(adv);
    return ok;
  }

  async captureStill(
    videoEl: HTMLVideoElement | null,
    flash: FlashMode = 'off',
    preferMaxRes = true,
  ): Promise<{ blob: Blob; width: number; height: number; method: 'image-capture' | 'video-frame' }> {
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
        const blob = await this.imageCapture.takePhoto(
          Object.keys(photoSettings).length > 0 ? photoSettings : undefined,
        );
        const bmp = await createImageBitmap(blob);
        const width = bmp.width;
        const height = bmp.height;
        bmp.close();
        return { blob, width, height, method: 'image-capture' };
      } catch {
        // Fallback to video-frame capture below
      }
    }

    // 2. Fallback: native full video stream frame (never upscaled, actual stream dimensions)
    if (!videoEl || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
      throw new Error('Video stream is not ready to capture a frame.');
    }
    const width = videoEl.videoWidth;
    const height = videoEl.videoHeight;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    if (!ctx) throw new Error('Could not create capture canvas context.');
    ctx.drawImage(videoEl, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode captured frame.'))),
        'image/jpeg',
        0.96,
      );
    });
    canvas.width = 0;
    canvas.height = 0;
    return { blob, width, height, method: 'video-frame' };
  }

  async captureExposureBracket(
    videoEl: HTMLVideoElement | null,
    evOffsets: number[] = [-1.5, 0, 1.5],
  ): Promise<{
    blobs: Blob[];
    width: number;
    height: number;
    bracketed: boolean;
    method: 'image-capture' | 'video-frame';
  }> {
    const evCap = this.capabilities.exposureCompensation;
    if (!evCap) {
      const single = await this.captureStill(videoEl, 'off', true);
      return { blobs: [single.blob], width: single.width, height: single.height, bracketed: false, method: single.method };
    }

    const prevSettings = this.getCurrentSettings() as (MediaTrackSettings & { exposureCompensation?: number }) | null;
    const baseEv = prevSettings?.exposureCompensation ?? 0;
    const blobs: Blob[] = [];
    let w = 0;
    let h = 0;
    let method: 'image-capture' | 'video-frame' = 'video-frame';

    for (const delta of evOffsets) {
      const targetEv = Math.max(evCap.min, Math.min(evCap.max, baseEv + delta));
      await this.applyAdvanced({ exposureCompensation: targetEv });
      // Brief settle window for AE pipeline on physical sensor
      await new Promise((r) => setTimeout(r, 90));
      const frame = await this.captureStill(videoEl, 'off', false);
      blobs.push(frame.blob);
      w = frame.width;
      h = frame.height;
      method = frame.method;
    }

    // Restore original EV
    await this.applyAdvanced({ exposureCompensation: baseEv });
    return { blobs, width: w, height: h, bracketed: blobs.length >= 2, method };
  }

  async captureBurst(
    videoEl: HTMLVideoElement | null,
    frameCount: number,
  ): Promise<{ blobs: Blob[]; width: number; height: number; method: 'image-capture' | 'video-frame' }> {
    const count = Math.max(1, Math.min(8, frameCount));
    if (count === 1 || !videoEl || videoEl.videoWidth === 0) {
      const single = await this.captureStill(videoEl, 'off', true);
      return { blobs: [single.blob], width: single.width, height: single.height, method: single.method };
    }

    const blobs: Blob[] = [];
    const width = videoEl.videoWidth;
    const height = videoEl.videoHeight;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize burst canvas.');

    for (let i = 0; i < count; i++) {
      ctx.drawImage(videoEl, 0, 0, width, height);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Burst frame encode failed'))),
          'image/jpeg',
          0.95,
        );
      });
      blobs.push(blob);
      if (i < count - 1) {
        await new Promise((r) => setTimeout(r, 34));
      }
    }
    canvas.width = 0;
    canvas.height = 0;
    return { blobs, width, height, method: 'video-frame' };
  }

  stop(): void {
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
