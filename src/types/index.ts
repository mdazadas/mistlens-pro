export type CameraMode =
  | 'auto'
  | 'fog'
  | 'mountain'
  | 'forest'
  | 'sunrise'
  | 'night'
  | 'portrait'
  | 'ultrahd'
  | 'pro'
  | 'fast';

export type FogPreset = 'off' | 'natural' | 'light' | 'medium' | 'heavy' | 'extreme' | 'custom';

export type ProcessingQuality = 'instant' | 'balanced' | 'ultra' | 'original';

export type AspectRatioOption = 'original' | '4:3' | '3:2' | '16:9' | '9:16' | '1:1';

export type GridOverlay = 'off' | 'thirds' | 'golden';

export type FlashMode = 'off' | 'on' | 'torch';

export type TimerOption = 0 | 3 | 5 | 10;

export type ExportFormat = 'jpeg' | 'png' | 'webp' | 'original';

export type Language = 'en' | 'hi';

export type PerformanceMode = 'auto' | 'quality' | 'balanced' | 'battery';

export type GalleryTab = 'all' | 'originals' | 'enhanced' | 'favorites' | 'trash';

export interface LensInfo {
  deviceId: string;
  label: string;
  facing: 'environment' | 'user' | 'unknown';
  kindLabel: string; // e.g., 'Wide', 'Ultra-Wide', 'Tele', 'Front', 'Main'
  score: number;
}

export interface RangeCap {
  min: number;
  max: number;
  step: number;
}

export interface HardwareCapabilities {
  facingModes: string[];
  zoom?: RangeCap;
  exposureCompensation?: RangeCap;
  iso?: RangeCap;
  exposureTime?: RangeCap;
  colorTemperature?: RangeCap;
  focusDistance?: RangeCap;
  focusModes: string[];
  exposureModes: string[];
  whiteBalanceModes: string[];
  torch: boolean;
  flash: boolean;
  imageCaptureSupported: boolean;
  photoWidth?: RangeCap;
  photoHeight?: RangeCap;
  maxStreamWidth: number;
  maxStreamHeight: number;
  webgl2Supported: boolean;
  webgpuSupported: boolean;
  wasmSupported: boolean;
  offscreenCanvasSupported: boolean;
  deviceMemoryGB: number;
  hardwareConcurrency: number;
}

export interface ManualCameraState {
  zoom: number;
  exposureCompensation: number;
  exposureLock: boolean;
  focusLock: boolean;
  focusDistance: number | null;
  iso: number | null;
  exposureTime: number | null;
  whiteBalanceMode: 'continuous' | 'manual';
  colorTemperature: number | null;
  flash: FlashMode;
}

export interface SceneMetrics {
  meanLuminance: number; // 0..1
  contrastStd: number; // 0..1
  dynamicRange: number; // p98 - p02 in 0..1
  meanSaturation: number; // 0..1
  fogScore: number; // 0..1 estimated atmospheric haze density
  fogLevel: 'clear' | 'light' | 'moderate' | 'heavy' | 'extreme';
  recommendedStrength: number; // 0..100
  highlightClipRatio: number; // 0..1 pixels >= 250
  shadowClipRatio: number; // 0..1 pixels <= 5
  sharpnessScore: number; // Laplacian variance proxy
  noiseEstimate: number; // Immerkaer sigma estimate (0..1)
  motionScore: number; // Frame-to-frame diff (0..1)
  obstructedLens: boolean;
  lowLight: boolean;
  overexposed: boolean;
  underexposed: boolean;
  blurWarning: boolean;
  shakeWarning: boolean;
  skyRatio: number; // 0..1 upper bright neutral pixels
  skinRatio: number; // 0..1 YCbCr skin-like pixels
  histogramR: number[]; // 64 bins
  histogramG: number[]; // 64 bins
  histogramB: number[]; // 64 bins
  histogramL: number[]; // 64 bins
  suggestion: string | null;
  atmosphericLight: [number, number, number]; // 0..1 RGB
}

export interface DehazeParams {
  strength: number; // 0..100
  mode: CameraMode;
  quality: ProcessingQuality;
  autoWb: boolean;
  skyProtect: boolean;
  skinProtect: boolean;
  claheAmount: number; // 0..1
  retinexAmount: number; // 0..1
  gammaAdjust: boolean;
  sharpenAmount: number; // 0..1
  denoiseAmount: number; // 0..1
  clarityAmount: number; // 0..1
  hdrMode: 'off' | 'auto' | 'bracketed' | 'single-drc';
  warmthProtect: boolean;
  maxWorkingDimension?: number;
}

export interface EditorAdjustments {
  exposure: number; // -100..100
  brightness: number; // -100..100
  contrast: number; // -100..100
  highlights: number; // -100..100
  shadows: number; // -100..100
  whites: number; // -100..100
  blacks: number; // -100..100
  saturation: number; // -100..100
  vibrance: number; // -100..100
  temperature: number; // -100..100
  tint: number; // -100..100
  dehaze: number; // 0..100
  clarity: number; // -100..100
  texture: number; // -100..100
  sharpness: number; // 0..100
  noiseReduction: number; // 0..100
  gamma: number; // -100..100 (maps to 0.5..2.0)
  vignette: number; // -100..100
  straighten: number; // -45..45 degrees
  rotation: 0 | 90 | 180 | 270;
  perspectiveX: number; // -30..30
  perspectiveY: number; // -30..30
  cropAspect: AspectRatioOption;
}

export const DEFAULT_EDITOR_ADJUSTMENTS: EditorAdjustments = {
  exposure: 0,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  saturation: 0,
  vibrance: 0,
  temperature: 0,
  tint: 0,
  dehaze: 0,
  clarity: 0,
  texture: 0,
  sharpness: 0,
  noiseReduction: 0,
  gamma: 0,
  vignette: 0,
  straighten: 0,
  rotation: 0,
  perspectiveX: 0,
  perspectiveY: 0,
  cropAspect: 'original',
};

export interface PhotoMetadata {
  id: string;
  createdAt: number;
  width: number;
  height: number;
  megapixels: number;
  originalSizeBytes: number;
  enhancedSizeBytes: number;
  mimeType: string;
  mode: CameraMode;
  quality: ProcessingQuality;
  fogPreset: FogPreset;
  fogStrength: number;
  hdrLabel: 'Off' | 'Bracketed HDR' | 'Single-Frame DRC';
  frameCount: number;
  framesMerged: number;
  captureMethod: 'image-capture' | 'video-frame' | 'native-input' | 'gallery-import';
  processingMs: number;
  engineUsed: string; // e.g., 'DCP+Guided+Wasm', 'WebGL2', 'Original'
  sceneFogScore: number;
  sceneSharpness: number;
  isFavorite: boolean;
  isDeleted: boolean;
  deletedAt: number | null;
  hasEnhanced: boolean;
  adjustments?: EditorAdjustments;
}

export interface PhotoRecord extends PhotoMetadata {
  originalBlob: Blob;
  enhancedBlob: Blob;
  thumbBlob: Blob;
}

export interface AppSettings {
  defaultCamera: 'environment' | 'user';
  resolutionPreset: 'max' | '4k-cap' | '1080p';
  defaultMode: CameraMode;
  quality: ProcessingQuality;
  fogPreset: FogPreset;
  fogStrength: number;
  autoDehaze: boolean;
  autoHdr: boolean;
  sharpness: number; // 0..100
  noiseReduction: number; // 0..100
  exportFormat: ExportFormat;
  exportQuality: number; // 50..100
  saveOriginal: boolean;
  stripMetadata: boolean;
  grid: GridOverlay;
  horizonLevel: boolean;
  focusPeaking: boolean;
  histogramVisible: boolean;
  clippingWarnings: boolean;
  timer: TimerOption;
  shutterFeedback: boolean;
  vibration: boolean;
  performanceMode: PerformanceMode;
  batterySaver: boolean;
  leftHanded: boolean;
  language: Language;
  aspectRatio: AspectRatioOption;
}

export const DEFAULT_SETTINGS: AppSettings = {
  defaultCamera: 'environment',
  resolutionPreset: 'max',
  defaultMode: 'fog',
  quality: 'balanced',
  fogPreset: 'medium',
  fogStrength: 55,
  autoDehaze: true,
  autoHdr: true,
  sharpness: 38,
  noiseReduction: 28,
  exportFormat: 'jpeg',
  exportQuality: 96,
  saveOriginal: true,
  stripMetadata: false,
  grid: 'thirds',
  horizonLevel: false,
  focusPeaking: false,
  histogramVisible: false,
  clippingWarnings: false,
  timer: 0,
  shutterFeedback: true,
  vibration: true,
  performanceMode: 'auto',
  batterySaver: false,
  leftHanded: false,
  language: 'en',
  aspectRatio: 'original',
};

export interface ProcessingReport {
  engineUsed: string;
  fogScoreBefore: number;
  fogScoreAfter: number;
  sharpnessScore: number;
  contrastBefore: number;
  contrastAfter: number;
  hdrLabel: 'Off' | 'Bracketed HDR' | 'Single-Frame DRC';
  framesCaptured: number;
  framesMerged: number;
  processingMs: number;
  usedWasm: boolean;
  usedWebGpu: boolean;
  notes: string[];
}

export interface CameraErrorState {
  code:
    | 'permission-denied'
    | 'not-found'
    | 'in-use'
    | 'unsupported'
    | 'constraint'
    | 'storage'
    | 'memory'
    | 'unknown';
  title: string;
  message: string;
  recoverable: boolean;
}
