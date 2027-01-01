import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  ImagePlus,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SwitchCamera,
  Timer,
  WifiOff,
  Zap,
  ZapOff,
} from 'lucide-react';
import {
  type AppSettings,
  type AspectRatioOption,
  type CameraErrorState,
  type CameraMode,
  type DiagnosticsSnapshot,
  type EditorAdjustments,
  type FlashMode,
  type FogPreset,
  type HardwareCapabilities,
  type LensInfo,
  type ManualCameraState,
  type PhotoRecord,
  type SceneMetrics,
  type TimerOption,
} from './types';
import {
  CameraEngine,
  detectSystemCapabilities,
  listAvailableLenses,
  mapCameraError,
  mapTouchToSensorCoords,
  pickBestLens,
} from './engine/cameraEngine';
import { analyzeSceneImageData, emptyMetrics, SceneTemporalTracker } from './engine/sceneAnalyzer';
import { EisEngine } from './engine/eisEngine';
import { getModeDehazeDefaults } from './engine/dehazeEngine';
import { processingQueue } from './engine/processingQueue';
import { createThumbnailFromBlob, formatToMime } from './engine/exportUtils';
import { WebGL2FogRenderer } from './shaders/fogShaders';
import {
  deletePhotoPermanent,
  listPhotos,
  savePhoto,
  updatePhotoMeta,
} from './storage/galleryDb';
import { loadSettings, saveSettings } from './storage/settingsStore';
import { getTranslations } from './i18n/translations';
import { useHorizonLevel } from './hooks/useHorizonLevel';
import { RangeSlider } from './components/RangeSlider';
import { LiveHistogram } from './components/LiveHistogram';
import { ProControlsSheet } from './components/ProControlsSheet';
import { SettingsModal } from './components/SettingsModal';
import { GalleryView } from './components/GalleryView';
import { PhotoEditor } from './components/PhotoEditor';
import { ExportModal } from './components/ExportModal';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';

const MODES: CameraMode[] = [
  'auto',
  'fog',
  'mountain',
  'forest',
  'sunrise',
  'night',
  'portrait',
  'cinematic',
  'ultrahd',
  'pro',
  'fast',
];

const FOG_PRESET_VALUES: Record<Exclude<FogPreset, 'custom'>, number> = {
  off: 0,
  natural: 28,
  light: 42,
  medium: 58,
  heavy: 74,
  extreme: 92,
};

const RATIOS: AspectRatioOption[] = ['original', '4:3', '3:2', '16:9', '9:16', '1:1'];

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { presentedFrames?: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const t = getTranslations(settings.language);

  const [mode, setMode] = useState<CameraMode>(() => settings.defaultMode);
  const [facing, setFacing] = useState<'environment' | 'user'>(() => settings.defaultCamera);
  const [lenses, setLenses] = useState<LensInfo[]>([]);
  const [activeLensId, setActiveLensId] = useState<string | undefined>(undefined);
  const [capabilities, setCapabilities] = useState<HardwareCapabilities>(() => ({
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
  }));
  const [manual, setManual] = useState<ManualCameraState>({
    zoom: 1,
    exposureCompensation: 0,
    exposureLock: false,
    focusLock: false,
    focusDistance: null,
    iso: null,
    exposureTime: null,
    whiteBalanceMode: 'continuous',
    colorTemperature: null,
    flash: 'off',
  });

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<CameraErrorState | null>(null);
  const [metrics, setMetrics] = useState<SceneMetrics>(() => emptyMetrics());
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [softwareBrightness, setSoftwareBrightness] = useState(0);
  const [webglActive, setWebglActive] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  // Panels & modals
  const [proOpen, setProOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [editingPhoto, setEditingPhoto] = useState<PhotoRecord | null>(null);
  const [exportingPhoto, setExportingPhoto] = useState<PhotoRecord | null>(null);

  // Gallery & capture queue state
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [processingCount, setProcessingCount] = useState(0);
  const [isCapturing, setIsCapturing] = useState(false);
  const [shutterFlash, setShutterFlash] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [focusRing, setFocusRing] = useState<{
    x: number;
    y: number;
    key: number;
    supported: boolean;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsSnapshot>({
    deviceLabel: '',
    previewWidth: 0,
    previewHeight: 0,
    lastCaptureWidth: 0,
    lastCaptureHeight: 0,
    lastCaptureMethod: '—',
    measuredFps: 0,
    frameProcessMs: 0,
    droppedFrames: 0,
    zoomValue: 1,
    zoomIsHardware: false,
    focusMode: 'auto',
    eisStatus: 'off',
    eisConfidence: 0,
    eisCropScale: 1,
    fogLabel: 'clear',
    fogConfidence: 0,
    shakeWarning: false,
    motionSpeed: 0,
    queueDepth: 0,
    activePipeline: 'idle',
    rvfcActive: false,
    webglActive: false,
  });

  const engineRef = useRef<CameraEngine | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewWrapRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<WebGL2FogRenderer | null>(null);
  const eisRef = useRef<EisEngine | null>(null);
  const temporalRef = useRef<SceneTemporalTracker>(new SceneTemporalTracker());
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);
  const nativeInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const swipeYRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const burstActiveRef = useRef(false);
  const capturingRef = useRef(false);
  const activeLensRef = useRef<string | undefined>(undefined);
  const facingRef = useRef<'environment' | 'user'>(facing);
  const lastCaptureMetaRef = useRef<{ w: number; h: number; method: string; pipe: string }>({
    w: 0,
    h: 0,
    method: '—',
    pipe: 'ready',
  });
  const recentFramesRef = useRef<Array<{ blob: Blob; w: number; h: number; sharpness: number; ts: number }>>([]);
  const lastBufferCaptureRef = useRef(0);

  // Keep refs of live values for smooth frame loop without restarting camera or re-subscribing
  const liveStateRef = useRef({
    fogStrength: settings.fogStrength,
    mode,
    airlight: [0.92, 0.92, 0.94] as [number, number, number],
    exposureEV: manual.exposureCompensation,
    brightness: softwareBrightness,
    focusPeaking: settings.focusPeaking,
    clippingWarnings: settings.clippingWarnings,
    compareOriginal,
    mirrorX: facing === 'user',
    batterySaver: settings.batterySaver,
    stabilization: settings.stabilization,
    zoom: manual.zoom,
    diagnosticsVisible: settings.diagnosticsVisible,
    antiBlurBuffer: settings.antiBlurBuffer,
    paused: false,
  });

  useEffect(() => {
    facingRef.current = facing;
    activeLensRef.current = activeLensId;
    liveStateRef.current.fogStrength = settings.fogStrength;
    liveStateRef.current.mode = mode;
    liveStateRef.current.exposureEV = capabilities.exposureCompensation ? 0 : manual.exposureCompensation * 0.3;
    liveStateRef.current.brightness = softwareBrightness;
    liveStateRef.current.focusPeaking = settings.focusPeaking;
    liveStateRef.current.clippingWarnings = settings.clippingWarnings;
    liveStateRef.current.compareOriginal = compareOriginal;
    liveStateRef.current.mirrorX = facing === 'user';
    liveStateRef.current.batterySaver = settings.batterySaver;
    liveStateRef.current.stabilization = settings.stabilization;
    liveStateRef.current.zoom = manual.zoom;
    liveStateRef.current.diagnosticsVisible = settings.diagnosticsVisible;
    liveStateRef.current.antiBlurBuffer = settings.antiBlurBuffer;
    liveStateRef.current.paused = galleryOpen || settingsOpen || editingPhoto !== null;
  }, [
    settings.fogStrength,
    mode,
    capabilities.exposureCompensation,
    manual.exposureCompensation,
    softwareBrightness,
    settings.focusPeaking,
    settings.clippingWarnings,
    compareOriginal,
    facing,
    activeLensId,
    settings.batterySaver,
    settings.stabilization,
    manual.zoom,
    settings.diagnosticsVisible,
    settings.antiBlurBuffer,
    galleryOpen,
    settingsOpen,
    editingPhoto,
  ]);

  const horizon = useHorizonLevel(settings.horizonLevel);

  const showToast = useCallback((msg: string, ms = 2200) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, ms);
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const refreshGallery = useCallback(async () => {
    try {
      const rows = await listPhotos();
      setPhotos(rows);
    } catch {
      // ignore initial IDB failure in restricted private browsing
    }
  }, []);

  // Derive latest photo thumbnail URL via useMemo + revoke cleanup
  const latestThumbUrl = useMemo(() => {
    const latest = photos.find((p) => !p.isDeleted);
    if (!latest) return null;
    return URL.createObjectURL(latest.thumbBlob || latest.enhancedBlob);
  }, [photos]);

  useEffect(() => {
    return () => {
      if (latestThumbUrl) URL.revokeObjectURL(latestThumbUrl);
    };
  }, [latestThumbUrl]);

  // Initial load: gallery + online/offline + PWA install prompt + SW registration
  useEffect(() => {
    let active = true;
    void listPhotos()
      .then((rows) => {
        if (active) setPhotos(rows);
      })
      .catch(() => {});

    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const onInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onInstall);

    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
    }

    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onInstall);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      for (const f of recentFramesRef.current) {
        void f;
      }
      recentFramesRef.current = [];
    };
  }, []);

  // Initialize WebGL2 preview renderer and EIS engine once
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const renderer = new WebGL2FogRenderer(c);
    rendererRef.current = renderer;
    const eis = new EisEngine();
    eisRef.current = eis;
    const ready = renderer.isReady();
    const id = requestAnimationFrame(() => setWebglActive(ready));
    return () => {
      cancelAnimationFrame(id);
      renderer.dispose();
      rendererRef.current = null;
      eis.dispose();
      eisRef.current = null;
    };
  }, []);

  // Single-flight camera initialization (never duplicates streams!)
  const startCamera = useCallback(
    async (targetFacing: 'environment' | 'user', deviceId?: string) => {
      if (!engineRef.current) engineRef.current = new CameraEngine();
      setCameraError(null);
      eisRef.current?.reset();
      temporalRef.current.reset();
      prevLumaRef.current = null;

      try {
        const res = await engineRef.current.open({
          facing: targetFacing,
          deviceId,
          resolutionPreset: settings.resolutionPreset,
          callbacks: {
            onEnded: () => {
              setCameraReady(false);
              setCameraError({
                code: 'in-use',
                title: 'Camera Stream Ended',
                message: 'Camera was interrupted by another app or system event. Tap Retry.',
                recoverable: true,
              });
            },
            onMute: () => {
              eisRef.current?.reset();
            },
            onUnmute: () => {
              eisRef.current?.reset();
              temporalRef.current.reset();
            },
          },
        });
        setCapabilities(res.capabilities);
        if (videoRef.current) {
          if (videoRef.current.srcObject !== res.stream) {
            videoRef.current.srcObject = res.stream;
          }
          await videoRef.current.play().catch(() => {});
        }
        setCameraReady(true);

        const found = await listAvailableLenses();
        setLenses(found);
        if (!deviceId) {
          const best = pickBestLens(found, targetFacing);
          if (best) setActiveLensId(best.deviceId);
        } else {
          setActiveLensId(deviceId);
        }

        const s = res.settings as MediaTrackSettings & { zoom?: number; exposureCompensation?: number };
        setManual((prev) => ({
          ...prev,
          zoom: typeof s.zoom === 'number' ? s.zoom : 1,
          exposureCompensation: typeof s.exposureCompensation === 'number' ? s.exposureCompensation : 0,
        }));
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setCameraReady(false);
        setCameraError(mapCameraError(err));
      }
    },
    [settings.resolutionPreset],
  );

  // Camera lifecycle effect: ONLY restarts on facing or preview resolution change!
  // Also handles visibilitychange, pagehide, pageshow, and orientationchange.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      void startCamera(facing);
    });

    const onVis = () => {
      if (document.hidden) {
        engineRef.current?.stop();
        eisRef.current?.reset();
        setCameraReady(false);
      } else {
        void startCamera(facingRef.current, activeLensRef.current);
      }
    };
    const onPageHide = () => {
      engineRef.current?.stop();
      setCameraReady(false);
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted && !document.hidden) {
        void startCamera(facingRef.current, activeLensRef.current);
      }
    };
    const onRotate = () => {
      eisRef.current?.reset();
      temporalRef.current.reset();
    };

    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('orientationchange', onRotate);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('orientationchange', onRotate);
      engineRef.current?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing, settings.resolutionPreset]);

  // Reset EIS cleanly and push clamped zoom through single-slot queue (no camera restart!)
  useEffect(() => {
    eisRef.current?.reset();
  }, [settings.stabilization, manual.zoom]);

  useEffect(() => {
    if (!cameraReady || !capabilities.zoom) return;
    engineRef.current?.queueZoom(manual.zoom);
  }, [cameraReady, capabilities.zoom, manual.zoom]);

  // Single unified preview loop using requestVideoFrameCallback (fallback to rAF).
  // Processes each new video frame ONLY ONCE, preventing duplicate GPU uploads and backlog.
  useEffect(() => {
    if (!cameraReady) return;
    const video = videoRef.current as VideoWithRvfc | null;
    if (!video) return;

    if (!analysisCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 120;
      analysisCanvasRef.current = c;
    }

    let cancelled = false;
    let rafId = 0;
    let rvfcId = 0;
    let lastAnalyze = 0;
    let lastDiagUpdate = 0;
    let lastPresentedFrames = -1;
    let droppedFrames = 0;
    let fpsFrames = 0;
    let fpsWindowStart = performance.now();
    let measuredFps = 0;
    let lastFrameMs = 0;
    let lastEis = eisRef.current?.getIdleState(liveStateRef.current.stabilization) ?? null;
    let lastFogLabel: SceneMetrics['fogLevel'] = 'clear';
    let lastFogConf = 0;
    let lastShake = false;

    const useRvfc = typeof video.requestVideoFrameCallback === 'function';

    const processFrame = (now: number, presentedFrames?: number) => {
      const st = liveStateRef.current;
      if (st.paused || video.readyState < 2 || video.videoWidth === 0) return;

      if (typeof presentedFrames === 'number') {
        if (lastPresentedFrames >= 0 && presentedFrames - lastPresentedFrames > 1) {
          droppedFrames += presentedFrames - lastPresentedFrames - 1;
        }
        lastPresentedFrames = presentedFrames;
      }

      const tStart = performance.now();

      // 1. Real Classical CV Electronic Image Stabilization
      const eisEngine = eisRef.current;
      if (eisEngine) {
        if (st.batterySaver && st.stabilization === 'strong') {
          lastEis = eisEngine.processVideo(video, 'standard', now);
        } else {
          lastEis = eisEngine.processVideo(video, st.stabilization, now);
        }
      }

      // 2. Real-time WebGL2 GPU Fog & EIS Shader Render
      const renderer = rendererRef.current;
      if (renderer?.isReady()) {
        renderer.render(video, {
          fogStrength: st.fogStrength / 100,
          mode: st.mode,
          airlight: st.airlight,
          exposureEV: st.exposureEV,
          brightness: st.brightness,
          focusPeaking: st.focusPeaking,
          clippingWarnings: st.clippingWarnings,
          compareOriginal: st.compareOriginal,
          mirrorX: st.mirrorX,
          eisTx: lastEis?.active ? lastEis.tx : 0,
          eisTy: lastEis?.active ? lastEis.ty : 0,
          eisAngle: lastEis?.active ? lastEis.angle : 0,
          eisScale: lastEis?.active ? lastEis.cropScale : 1,
        });
      }

      lastFrameMs = performance.now() - tStart;
      fpsFrames++;
      const fpsElapsed = now - fpsWindowStart;
      if (fpsElapsed >= 800) {
        measuredFps = (fpsFrames * 1000) / fpsElapsed;
        fpsFrames = 0;
        fpsWindowStart = now;
      }

      // 3. Throttled zero-AI mathematical scene analysis (~3 Hz with temporal smoothing & hysteresis)
      if (now - lastAnalyze > 320) {
        const dtMs = lastAnalyze > 0 ? now - lastAnalyze : 320;
        lastAnalyze = now;
        const ac = analysisCanvasRef.current;
        const actx = ac?.getContext('2d', { willReadFrequently: true });
        if (ac && actx) {
          actx.drawImage(video, 0, 0, ac.width, ac.height);
          const data = actx.getImageData(0, 0, ac.width, ac.height);
          const { metrics: raw, lumaSample } = analyzeSceneImageData(data, prevLumaRef.current, {
            dtMs,
            zoom: st.zoom,
            eisSpeedPxPerSec: lastEis?.rawSpeedPxPerSec,
            eisJitterPx: lastEis?.jitterMagnitude,
            eisIsPanning: lastEis?.isPanning,
            eisConfidence: lastEis?.confidence,
          });
          prevLumaRef.current = lumaSample;
          const smoothed = temporalRef.current.update(raw);
          lastFogLabel = smoothed.fogLevel;
          lastFogConf = smoothed.fogConfidence;
          lastShake = smoothed.shakeWarning;
          liveStateRef.current.airlight = smoothed.atmosphericLight;
          setMetrics(smoothed);

          // Lightweight optional anti-blur recent-frame ring buffer (max 2 frames, throttled)
          if (
            st.antiBlurBuffer &&
            !st.batterySaver &&
            !capabilities.imageCaptureSupported &&
            smoothed.sharpnessScore > 18 &&
            now - lastBufferCaptureRef.current > 480
          ) {
            lastBufferCaptureRef.current = now;
            const snapCanvas = document.createElement('canvas');
            snapCanvas.width = video.videoWidth;
            snapCanvas.height = video.videoHeight;
            snapCanvas.getContext('2d')?.drawImage(video, 0, 0);
            snapCanvas.toBlob(
              (blob) => {
                snapCanvas.width = 0;
                snapCanvas.height = 0;
                if (!blob) return;
                const buf = recentFramesRef.current;
                buf.push({
                  blob,
                  w: video.videoWidth,
                  h: video.videoHeight,
                  sharpness: smoothed.sharpnessScore,
                  ts: now,
                });
                if (buf.length > 2) buf.shift();
              },
              'image/jpeg',
              0.94,
            );
          }
        }
      }

      // 4. Optional Developer Diagnostics readout (updates ~2 Hz only when visible!)
      if (st.diagnosticsVisible && now - lastDiagUpdate > 450) {
        lastDiagUpdate = now;
        const caps = engineRef.current?.getCapabilities();
        setDiagnostics({
          deviceLabel: caps?.deviceLabel || '',
          previewWidth: video.videoWidth,
          previewHeight: video.videoHeight,
          lastCaptureWidth: lastCaptureMetaRef.current.w,
          lastCaptureHeight: lastCaptureMetaRef.current.h,
          lastCaptureMethod: lastCaptureMetaRef.current.method,
          measuredFps,
          frameProcessMs: lastFrameMs,
          droppedFrames,
          zoomValue: st.zoom,
          zoomIsHardware: Boolean(caps?.zoom),
          focusMode: engineRef.current?.getFocusMode() || 'auto',
          eisStatus: lastEis?.status || 'off',
          eisConfidence: lastEis?.confidence || 0,
          eisCropScale: lastEis?.cropScale || 1,
          fogLabel: lastFogLabel,
          fogConfidence: lastFogConf,
          shakeWarning: lastShake,
          motionSpeed: lastEis?.rawSpeedPxPerSec || 0,
          queueDepth: processingQueue.getQueueDepth(),
          activePipeline: lastCaptureMetaRef.current.pipe,
          rvfcActive: useRvfc,
          webglActive: Boolean(renderer?.isReady()),
        });
      }
    };

    if (useRvfc && video.requestVideoFrameCallback) {
      const onFrame = (now: number, meta: { presentedFrames?: number }) => {
        if (cancelled) return;
        processFrame(now, meta.presentedFrames);
        rvfcId = video.requestVideoFrameCallback!(onFrame);
      };
      rvfcId = video.requestVideoFrameCallback(onFrame);
    } else {
      let lastTime = -1;
      const onRaf = (now: number) => {
        if (cancelled) return;
        rafId = requestAnimationFrame(onRaf);
        const minStep = liveStateRef.current.batterySaver ? 50 : 16;
        if (now - lastTime < minStep) return;
        lastTime = now;
        processFrame(now);
      };
      rafId = requestAnimationFrame(onRaf);
    }

    return () => {
      cancelled = true;
      if (useRvfc && rvfcId && video.cancelVideoFrameCallback) {
        video.cancelVideoFrameCallback(rvfcId);
      }
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [cameraReady, capabilities.imageCaptureSupported]);

  /**
   * Reliable Capture Persistence:
   *  1. Saves ORIGINAL blob immediately to IndexedDB before background enhancement.
   *  2. Dispatches full-resolution enhancement to bounded Web Worker queue.
   *  3. Updates stored record with enhanced result when finished (never loses originals!).
   */
  const enqueueAndSave = useCallback(
    async (
      blobs: Blob[],
      width: number,
      height: number,
      captureMethod: PhotoRecord['captureMethod'],
      isBracketedHdr = false,
      overrideStrength?: number,
    ) => {
      if (blobs.length === 0) return;

      const id = `ml_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const originalBlob = blobs[0];
      const strength = overrideStrength ?? settings.fogStrength;
      const dehazeParams = getModeDehazeDefaults(
        mode,
        settings.quality,
        strength,
        settings.autoHdr,
        settings.sharpness,
        settings.noiseReduction,
      );
      const exportMime = formatToMime(settings.exportFormat, originalBlob.type || 'image/jpeg');

      lastCaptureMetaRef.current = {
        w: width,
        h: height,
        method: captureMethod,
        pipe: settings.quality === 'original' ? 'Original' : 'Processing…',
      };

      // Step 1: Immediately persist Original photo so capture can NEVER be lost
      let immediateSaved = false;
      try {
        const quickThumb = await createThumbnailFromBlob(originalBlob, 280);
        const pendingRecord: PhotoRecord = {
          id,
          createdAt: Date.now(),
          width,
          height,
          megapixels: (width * height) / 1e6,
          originalSizeBytes: originalBlob.size,
          enhancedSizeBytes: originalBlob.size,
          mimeType: originalBlob.type || exportMime,
          mode,
          quality: settings.quality,
          fogPreset: settings.fogPreset,
          fogStrength: strength,
          hdrLabel: isBracketedHdr ? 'Bracketed HDR' : settings.autoHdr ? 'Single-Frame DRC' : 'Off',
          frameCount: blobs.length,
          framesMerged: 1,
          captureMethod,
          processingMs: 0,
          engineUsed: settings.quality === 'original' ? 'Original' : 'Saving…',
          sceneFogScore: metrics.fogScore,
          sceneFogLabel: metrics.fogLevel,
          sceneSharpness: metrics.sharpnessScore,
          isFavorite: false,
          isDeleted: false,
          deletedAt: null,
          hasEnhanced: false,
          processingState: settings.quality === 'original' ? 'ready' : 'pending',
          originalBlob,
          enhancedBlob: originalBlob,
          thumbBlob: quickThumb,
        };
        await savePhoto(pendingRecord);
        immediateSaved = true;
        void refreshGallery();
      } catch {
        // continue attempt even if quick thumb fails
      }

      if (settings.quality === 'original') {
        lastCaptureMetaRef.current.pipe = 'Original';
        showToast(`${width}×${height} original saved`);
        return;
      }

      if (!processingQueue.canAcceptJob()) {
        showToast('Saved original (queue busy — retry in Edit)');
        return;
      }

      // Step 2: Background Web Worker enhancement
      setProcessingCount((c) => c + 1);
      try {
        const res = await processingQueue.enqueue({
          id,
          blobs,
          isBracketedHdr,
          params: dehazeParams,
          exportMime,
          exportQuality: settings.exportQuality / 100,
          enableWebGpu: capabilities.webgpuSupported && settings.quality === 'ultra',
        });

        lastCaptureMetaRef.current = {
          w: res.width,
          h: res.height,
          method: captureMethod,
          pipe: res.report.engineUsed,
        };

        await updatePhotoMeta(id, {
          width: res.width,
          height: res.height,
          megapixels: (res.width * res.height) / 1e6,
          mimeType: res.enhancedBlob.type || exportMime,
          hdrLabel: res.report.hdrLabel,
          frameCount: res.report.framesCaptured,
          framesMerged: res.report.framesMerged,
          processingMs: res.report.processingMs,
          engineUsed: res.report.engineUsed,
          sceneFogScore: res.report.fogScoreBefore,
          sceneFogLabel: res.report.fogLabelBefore,
          sceneSharpness: res.report.sharpnessScore,
          hasEnhanced: res.report.engineUsed !== 'Original',
          processingState: 'ready',
          enhancedBlob: res.enhancedBlob,
          thumbBlob: res.thumbBlob,
        });
        await refreshGallery();
        showToast(
          `${res.width}×${res.height} · ${res.report.engineUsed} (${res.report.processingMs} ms)`,
          2400,
        );
      } catch {
        if (immediateSaved) {
          await updatePhotoMeta(id, {
            engineUsed: 'Original (fallback)',
            processingState: 'fallback',
            hasEnhanced: false,
          });
          await refreshGallery();
          showToast('Saved original photo (enhancement skipped)');
        } else {
          showToast('Storage full — delete old photos to save');
        }
      } finally {
        setProcessingCount((c) => Math.max(0, c - 1));
      }
    },
    [capabilities.webgpuSupported, metrics.fogLevel, metrics.fogScore, metrics.sharpnessScore, mode, refreshGallery, settings, showToast],
  );

  // Instant shutter capture with mutex preventing duplicate triggers
  const performCapture = useCallback(
    async (forceBurst = false) => {
      if (capturingRef.current) return;
      const engine = engineRef.current;
      if (!engine || !cameraReady) {
        nativeInputRef.current?.click();
        return;
      }

      capturingRef.current = true;
      setIsCapturing(true);
      if (settings.shutterFeedback) {
        setShutterFlash(true);
        window.setTimeout(() => setShutterFlash(false), 130);
      }
      if (settings.vibration && navigator.vibrate) {
        navigator.vibrate(14);
      }

      const mirrorX = facing === 'user';
      try {
        const wantsBracketHdr =
          !forceBurst &&
          settings.autoHdr &&
          settings.quality === 'ultra' &&
          Boolean(capabilities.exposureCompensation) &&
          (mode === 'mountain' || mode === 'sunrise' || mode === 'fog' || mode === 'ultrahd');

        if (wantsBracketHdr) {
          const bracket = await engine.captureExposureBracket(
            videoRef.current,
            [-1.4, 0, 1.4],
            settings.aspectRatio,
            mirrorX,
          );
          void enqueueAndSave(
            bracket.blobs,
            bracket.width,
            bracket.height,
            bracket.method,
            bracket.bracketed,
          );
          return;
        }

        const burstCount = forceBurst
          ? 5
          : mode === 'night' || settings.quality === 'ultra'
            ? 4
            : settings.quality === 'balanced' && mode !== 'fast' && !capabilities.imageCaptureSupported
              ? 3
              : 1;

        if (burstCount > 1) {
          const burst = await engine.captureBurst(
            videoRef.current,
            burstCount,
            settings.aspectRatio,
            mirrorX,
          );
          void enqueueAndSave(burst.blobs, burst.width, burst.height, burst.method, false);
        } else {
          const shot = await engine.captureStill(videoRef.current, {
            flash: manual.flash,
            preferMaxRes: true,
            aspectRatio: settings.aspectRatio,
            mirrorX,
          });
          // Anti-blur buffer check for stream captures only (never downgrades ImageCapture takePhoto!)
          if (
            shot.method === 'video-frame' &&
            settings.antiBlurBuffer &&
            recentFramesRef.current.length > 0
          ) {
            const best = recentFramesRef.current.reduce((a, b) =>
              b.sharpness > a.sharpness ? b : a,
            );
            const age = performance.now() - best.ts;
            if (age < 1200 && best.sharpness > metrics.sharpnessScore * 1.25) {
              void enqueueAndSave([best.blob, shot.blob], best.w, best.h, 'video-frame', false);
              return;
            }
          }
          void enqueueAndSave([shot.blob], shot.width, shot.height, shot.method, false);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Capture failed');
      } finally {
        capturingRef.current = false;
        setIsCapturing(false);
      }
    },
    [cameraReady, capabilities.exposureCompensation, capabilities.imageCaptureSupported, enqueueAndSave, facing, manual.flash, metrics.sharpnessScore, mode, settings, showToast],
  );

  const handleShutterClick = useCallback(() => {
    if (burstActiveRef.current) {
      burstActiveRef.current = false;
      return;
    }
    if (settings.timer > 0) {
      let rem = settings.timer;
      setCountdown(rem);
      const tick = window.setInterval(() => {
        rem--;
        if (rem <= 0) {
          window.clearInterval(tick);
          setCountdown(null);
          void performCapture(false);
        } else {
          setCountdown(rem);
        }
      }, 1000);
    } else {
      void performCapture(false);
    }
  }, [performCapture, settings.timer]);

  const handleFileImport = useCallback(
    async (file: File | undefined, method: 'native-input' | 'gallery-import') => {
      if (!file) return;
      try {
        const bmp = await createImageBitmap(file);
        const w = bmp.width;
        const h = bmp.height;
        bmp.close();
        await enqueueAndSave([file], w, h, method, false);
      } catch {
        showToast('Could not read selected image');
      }
    },
    [enqueueAndSave, showToast],
  );

  const handleManualChange = useCallback(async (patch: Partial<ManualCameraState>) => {
    if (patch.zoom !== undefined) {
      const clamped = engineRef.current?.queueZoom(patch.zoom) ?? patch.zoom;
      setManual((prev) => ({ ...prev, zoom: clamped }));
      const rest = { ...patch };
      delete rest.zoom;
      if (Object.keys(rest).length > 0) {
        await engineRef.current?.applyManualState(rest);
      }
      return;
    }
    setManual((prev) => ({ ...prev, ...patch }));
    await engineRef.current?.applyManualState(patch);
  }, []);

  const handleFogPreset = useCallback(
    (preset: FogPreset) => {
      if (preset === 'custom') {
        updateSettings({ fogPreset: 'custom' });
        return;
      }
      updateSettings({ fogPreset: preset, fogStrength: FOG_PRESET_VALUES[preset] });
    },
    [updateSettings],
  );

  // Honest One-Tap Clear: ZERO hardcoded 48% fallback!
  const handleOneTapClear = useCallback(() => {
    if (metrics.fogLevel === 'clear' || metrics.fogLevel === 'uncertain') {
      updateSettings({ fogStrength: 0, fogPreset: 'off' });
      showToast(
        metrics.fogLevel === 'uncertain'
          ? 'Haze uncertain — use slider to adjust manually'
          : 'Scene is clear — dehaze off',
        2600,
      );
      return;
    }
    const target = metrics.recommendedStrength;
    updateSettings({
      fogStrength: target,
      fogPreset: target >= 75 ? 'heavy' : target >= 50 ? 'medium' : 'natural',
    });
    if (mode !== 'fog') setMode('fog');
    showToast(`${t.fogLabels[metrics.fogLevel]} — dehaze ${target}%`);
  }, [metrics.fogLevel, metrics.recommendedStrength, mode, showToast, t.fogLabels, updateSettings]);

  const cycleFlash = () => {
    const order: FlashMode[] = capabilities.torch
      ? ['off', 'on', 'torch']
      : capabilities.flash
        ? ['off', 'on']
        : [];
    if (order.length === 0) return;
    const next = order[(order.indexOf(manual.flash) + 1) % order.length];
    void handleManualChange({ flash: next });
  };

  const cycleTimer = () => {
    const order: TimerOption[] = [0, 3, 5, 10];
    const next = order[(order.indexOf(settings.timer) + 1) % order.length];
    updateSettings({ timer: next });
  };

  const cycleRatio = () => {
    const next = RATIOS[(RATIOS.indexOf(settings.aspectRatio) + 1) % RATIOS.length];
    updateSettings({ aspectRatio: next });
  };

  // Correctly mapped tap-to-focus honoring object-cover crop & front mirrorX
  const handlePreviewTap = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cameraReady || !videoRef.current) return;
    const wrap = previewWrapRef.current ?? e.currentTarget;
    const rect = wrap.getBoundingClientRect();
    const sensor = mapTouchToSensorCoords(
      e.clientX,
      e.clientY,
      rect,
      videoRef.current.videoWidth,
      videoRef.current.videoHeight,
      facing === 'user',
    );
    const uiX = ((e.clientX - rect.left) / rect.width) * 100;
    const uiY = ((e.clientY - rect.top) / rect.height) * 100;

    const result = await engineRef.current?.tapToFocus(sensor.x, sensor.y);
    const supported = Boolean(result?.supported && result?.applied);
    setFocusRing({ x: uiX, y: uiY, key: Date.now(), supported });
    if (!supported) {
      showToast('Manual tap-focus not supported by browser', 1800);
    }
    window.setTimeout(() => setFocusRing((r) => (r && Date.now() - r.key > 1100 ? null : r)), 1200);
  };

  const handleTouchStartView = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && capabilities.zoom) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      );
      pinchRef.current = { dist, zoom: manual.zoom };
    } else if (e.touches.length === 1) {
      swipeYRef.current = e.touches[0].clientY;
    }
  };

  const handleTouchMoveView = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchRef.current && capabilities.zoom) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      );
      const rawZoom = pinchRef.current.zoom * (dist / pinchRef.current.dist);
      void handleManualChange({ zoom: rawZoom });
    }
  };

  const handleTouchEndView = (e: React.TouchEvent<HTMLDivElement>) => {
    pinchRef.current = null;
    if (swipeYRef.current !== null && e.changedTouches.length === 1) {
      const dy = e.changedTouches[0].clientY - swipeYRef.current;
      if (dy < -60 && !proOpen) setProOpen(true);
      else if (dy > 60 && proOpen) setProOpen(false);
    }
    swipeYRef.current = null;
  };

  const handleSaveEdit = async (
    id: string,
    enhancedBlob: Blob,
    thumbBlob: Blob,
    adjustments: EditorAdjustments,
  ) => {
    await updatePhotoMeta(id, {
      enhancedBlob,
      thumbBlob,
      adjustments,
      hasEnhanced: true,
      processingState: 'ready',
      engineUsed: 'Edited',
    });
    await refreshGallery();
    showToast(t.saved);
  };

  // Only expose genuine zoom stops that fall inside real track capabilities
  const zoomStops = useMemo(() => {
    if (!capabilities.zoom) return [];
    const { min, max } = capabilities.zoom;
    const candidates = [0.5, 1, 2, 3, 5].filter((z) => z >= min - 0.01 && z <= max + 0.01);
    return candidates.length >= 2 ? candidates : [];
  }, [capabilities.zoom]);

  const rearLenses = useMemo(() => lenses.filter((l) => l.facing !== 'user'), [lenses]);

  const aspectFrameClass =
    settings.aspectRatio === '1:1'
      ? 'aspect-square max-h-full'
      : settings.aspectRatio === '4:3'
        ? 'aspect-[4/3] max-h-full'
        : settings.aspectRatio === '3:2'
          ? 'aspect-[3/2] max-h-full'
          : settings.aspectRatio === '16:9'
            ? 'aspect-video max-h-full'
            : settings.aspectRatio === '9:16'
              ? 'aspect-[9/16] max-h-full'
              : 'h-full w-full';

  return (
    <main className="camera-viewport relative flex flex-col justify-between bg-black text-white">
      <input
        ref={nativeInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void handleFileImport(e.target.files?.[0], 'native-input');
          e.target.value = '';
        }}
      />
      <input
        ref={importInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          void handleFileImport(e.target.files?.[0], 'gallery-import');
          e.target.value = '';
        }}
      />

      {/* TOP BAR */}
      <header className="safe-top z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 via-black/40 to-transparent pb-2">
        <div className="flex items-center gap-1">
          {(capabilities.torch || capabilities.flash) && (
            <TopIconBtn label="Flash" active={manual.flash !== 'off'} onClick={cycleFlash}>
              {manual.flash === 'off' ? (
                <ZapOff className="h-[18px] w-[18px]" aria-hidden="true" />
              ) : (
                <Zap className="h-[18px] w-[18px]" aria-hidden="true" />
              )}
            </TopIconBtn>
          )}
          <button
            type="button"
            onClick={() => updateSettings({ autoHdr: !settings.autoHdr })}
            aria-pressed={settings.autoHdr}
            aria-label="Toggle HDR"
            className={`touch-target rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-wide transition-colors ${
              settings.autoHdr ? 'bg-[#C5F86B]/20 text-[#C5F86B]' : 'text-[#A1A1AA]'
            }`}
          >
            {settings.autoHdr ? (capabilities.exposureCompensation ? 'HDR+' : 'DRC') : 'HDR'}
          </button>
          <TopIconBtn label={`Timer ${settings.timer}s`} active={settings.timer > 0} onClick={cycleTimer}>
            <div className="flex items-center gap-0.5">
              <Timer className="h-[17px] w-[17px]" aria-hidden="true" />
              {settings.timer > 0 && <span className="text-[10px] font-bold">{settings.timer}</span>}
            </div>
          </TopIconBtn>
          <button
            type="button"
            onClick={cycleRatio}
            aria-label="Aspect ratio"
            className="touch-target rounded-full px-2.5 py-1 text-[11px] font-semibold text-white/90"
          >
            {settings.aspectRatio === 'original' ? 'FULL' : settings.aspectRatio}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {offline && (
            <span
              className="flex items-center gap-1 rounded-full bg-[#151515]/85 px-2 py-1 text-[10px] font-medium text-[#C5F86B]"
              title="Working offline"
            >
              <WifiOff className="h-3 w-3" aria-hidden="true" />
              {t.offlineReady}
            </span>
          )}
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            aria-label={t.importPhoto}
            className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white active:bg-white/20"
          >
            <ImagePlus className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label={t.settings}
            className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white active:bg-white/20"
          >
            <Settings className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* CENTER VIEWFINDER */}
      <div
        className="relative flex flex-1 items-center justify-center overflow-hidden bg-black"
        onPointerDown={handlePreviewTap}
        onTouchStart={handleTouchStartView}
        onTouchMove={handleTouchMoveView}
        onTouchEnd={handleTouchEndView}
        onDoubleClick={() => {
          if (capabilities.zoom) void handleManualChange({ zoom: 1 });
        }}
      >
        {/* Video stays mounted throughout normal operation (never unmounted by mode/slider changes!) */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`absolute inset-0 h-full w-full object-cover ${
            facing === 'user' ? '-scale-x-100' : ''
          } ${webglActive && cameraReady ? 'opacity-0' : 'opacity-100'}`}
        />

        {/* Real-time WebGL2 GPU dehazed + EIS preview */}
        <div
          className={`pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden ${
            cameraReady ? '' : 'hidden'
          }`}
        >
          <div
            ref={previewWrapRef}
            className={`relative flex items-center justify-center overflow-hidden ${aspectFrameClass}`}
          >
            <canvas
              ref={canvasRef}
              className={`h-full w-full object-cover ${cameraReady && webglActive ? 'block' : 'hidden'}`}
            />

            {cameraReady && settings.grid !== 'off' && (
              <div className="pointer-events-none absolute inset-0" aria-hidden="true">
                {settings.grid === 'thirds' ? (
                  <>
                    <div className="absolute inset-y-0 left-1/3 w-px bg-white/25" />
                    <div className="absolute inset-y-0 left-2/3 w-px bg-white/25" />
                    <div className="absolute inset-x-0 top-1/3 h-px bg-white/25" />
                    <div className="absolute inset-x-0 top-2/3 h-px bg-white/25" />
                  </>
                ) : (
                  <>
                    <div className="absolute inset-y-0 left-[38.2%] w-px bg-white/25" />
                    <div className="absolute inset-y-0 left-[61.8%] w-px bg-white/25" />
                    <div className="absolute inset-x-0 top-[38.2%] h-px bg-white/25" />
                    <div className="absolute inset-x-0 top-[61.8%] h-px bg-white/25" />
                  </>
                )}
              </div>
            )}

            {cameraReady && settings.horizonLevel && (
              <div
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
                aria-hidden="true"
              >
                <div
                  className={`h-[1.5px] w-28 transition-transform duration-75 ${
                    Math.abs(horizon.angle) < 1.5 ? 'bg-[#C5F86B]' : 'bg-white/70'
                  }`}
                  style={{ transform: `rotate(${-horizon.angle}deg)` }}
                />
              </div>
            )}

            {focusRing && (
              <div
                key={focusRing.key}
                style={{ left: `${focusRing.x}%`, top: `${focusRing.y}%` }}
                className={`animate-focus-ring pointer-events-none absolute h-14 w-14 rounded-lg border-[1.5px] ${
                  focusRing.supported ? 'border-[#C5F86B]' : 'border-white/55 border-dashed'
                }`}
                aria-hidden="true"
              />
            )}
          </div>
        </div>

        {/* Live histogram overlay */}
        {cameraReady && settings.histogramVisible && (
          <div className="absolute top-2 right-2.5 z-10">
            <LiveHistogram metrics={metrics} />
          </div>
        )}

        {/* Honest Haze label & Hold-to-Compare button (no invented percentages!) */}
        {cameraReady && (
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              setCompareOriginal(true);
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              setCompareOriginal(false);
            }}
            onPointerLeave={() => setCompareOriginal(false)}
            onPointerCancel={() => setCompareOriginal(false)}
            className="absolute top-2 left-2.5 z-10 flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-md"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                compareOriginal
                  ? 'bg-white'
                  : metrics.fogLevel !== 'clear' && metrics.fogLevel !== 'uncertain'
                    ? 'bg-[#C5F86B]'
                    : 'bg-white/50'
              }`}
            />
            {compareOriginal ? t.original : t.fogLabels[metrics.fogLevel]}
          </button>
        )}

        {/* Optional Developer Diagnostics Panel (disabled by default) */}
        <DiagnosticsPanel visible={settings.diagnosticsVisible} data={diagnostics} />

        {/* Short scene suggestion (only during meaningful instability / obstruction / heavy haze) */}
        {cameraReady && metrics.suggestion && !compareOriginal && (
          <div className="pointer-events-none absolute top-11 left-1/2 z-10 -translate-x-1/2 rounded-full bg-black/68 px-3 py-1 text-[11px] font-medium whitespace-nowrap text-white backdrop-blur-md">
            <span className="inline-flex items-center gap-1.5">
              {(metrics.obstructedLens || metrics.shakeWarning) && (
                <AlertTriangle className="h-3 w-3 text-[#C5F86B]" aria-hidden="true" />
              )}
              {metrics.suggestion}
            </span>
          </div>
        )}

        {countdown !== null && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/35">
            <span className="tabular-nums text-7xl font-semibold text-white drop-shadow-lg">
              {countdown}
            </span>
          </div>
        )}

        {shutterFlash && (
          <div className="animate-shutter-flash pointer-events-none absolute inset-0 z-30 bg-white" />
        )}

        {/* Camera unavailable / permission fallback */}
        {!cameraReady && (
          <div className="z-20 mx-auto flex max-w-xs flex-col items-center px-6 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-white/15 bg-[#151515]">
              <Camera className="h-6 w-6 text-[#C5F86B]" aria-hidden="true" />
            </div>
            <h1 className="text-base font-semibold tracking-tight text-white">
              {cameraError ? cameraError.title : t.appName}
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-[#A1A1AA]">
              {cameraError ? cameraError.message : t.permissionHint}
            </p>
            <div className="mt-5 flex w-full flex-col gap-2">
              <button
                type="button"
                onClick={() => void startCamera(facing)}
                className="flex w-full items-center justify-center gap-2 rounded-full bg-[#C5F86B] px-5 py-3 text-xs font-semibold text-black"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                {t.retry}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => nativeInputRef.current?.click()}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-[#151515] px-3 py-2.5 text-xs font-medium text-white active:bg-white/15"
                >
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                  {t.nativeCamera}
                </button>
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-[#151515] px-3 py-2.5 text-xs font-medium text-white active:bg-white/15"
                >
                  <ImagePlus className="h-3.5 w-3.5 text-[#C5F86B]" aria-hidden="true" />
                  {t.importPhoto}
                </button>
              </div>
            </div>
          </div>
        )}

        {toast && (
          <div className="pointer-events-none absolute bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-[#151515]/92 px-3.5 py-1.5 text-[11px] font-medium whitespace-nowrap text-white shadow-lg backdrop-blur-md">
            {toast}
          </div>
        )}
      </div>

      {/* LOWER CONTROLS: Zoom/Lenses + Fog Slider + Modes + Shutter */}
      <section
        className="safe-bottom z-20 flex flex-col gap-2 bg-black pt-2"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Dynamic optical lenses or genuine clamped hardware zoom stops */}
        {(zoomStops.length > 0 || rearLenses.length > 1) && cameraReady && (
          <div className="flex items-center justify-center gap-1.5">
            {rearLenses.length > 1 && facing === 'environment'
              ? rearLenses.slice(0, 4).map((l) => (
                  <button
                    key={l.deviceId}
                    type="button"
                    onClick={() => void startCamera('environment', l.deviceId)}
                    className={`min-w-[34px] rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      activeLensId === l.deviceId
                        ? 'bg-[#C5F86B] text-black'
                        : 'bg-[#151515] text-white/85'
                    }`}
                  >
                    {l.kindLabel}
                  </button>
                ))
              : zoomStops.map((z) => (
                  <button
                    key={z}
                    type="button"
                    title="Digital track zoom"
                    onClick={() => setManual((prev) => ({ ...prev, zoom: z }))}
                    className={`min-w-[34px] rounded-full px-2.5 py-1 text-[11px] font-semibold tabular-nums transition-colors ${
                      Math.abs(manual.zoom - z) < 0.15
                        ? 'bg-[#C5F86B] text-black'
                        : 'bg-[#151515] text-white/85'
                    }`}
                  >
                    {z}×
                  </button>
                ))}
          </div>
        )}

        {/* Dedicated Live Fog Removal Slider + One-Tap Clear (isolated from mode swipe!) */}
        <div
          className="mx-auto flex w-full max-w-md items-center gap-2.5 px-3"
          onTouchStart={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={handleOneTapClear}
            className="flex shrink-0 items-center gap-1 rounded-full bg-[#C5F86B] px-3 py-1.5 text-[11px] font-semibold text-black active:opacity-85"
            aria-label="One Tap Clear fog removal"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            {t.oneTapClear}
          </button>
          <div className="flex-1">
            <RangeSlider
              label={t.fogRemoval}
              value={settings.fogStrength}
              min={0}
              max={100}
              defaultValue={0}
              unit="%"
              hideLabel
              onChange={(v) =>
                updateSettings({ fogStrength: v, fogPreset: v === 0 ? 'off' : 'custom' })
              }
            />
          </div>
          <span className="w-9 text-right text-[11px] font-semibold tabular-nums text-white">
            {settings.fogStrength}%
          </span>
        </div>

        {/* Horizontally swipeable Camera Modes (never restarts camera!) */}
        <nav
          aria-label="Camera modes"
          className="no-scrollbar flex items-center gap-1 overflow-x-auto px-4 py-0.5"
          style={{ touchAction: 'pan-x' }}
        >
          {MODES.map((m) => {
            const active = mode === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  if (m === 'pro') setProOpen(true);
                  else if (m === 'fast') updateSettings({ quality: 'instant' });
                  else if (m === 'ultrahd') updateSettings({ quality: 'ultra' });
                }}
                aria-pressed={active}
                className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold tracking-wider transition-colors ${
                  active ? 'text-[#C5F86B]' : 'text-[#A1A1AA]'
                }`}
              >
                {t.modes[m]}
              </button>
            );
          })}
        </nav>

        {/* Bottom Shutter Row (respects leftHanded swap) */}
        <div
          className={`mx-auto flex w-full max-w-md items-center justify-between px-6 pt-1 ${
            settings.leftHanded ? 'flex-row-reverse' : 'flex-row'
          }`}
        >
          <button
            type="button"
            onClick={() => setGalleryOpen(true)}
            aria-label={t.openGallery}
            className="relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl border border-white/25 bg-[#151515] active:scale-95"
          >
            {latestThumbUrl ? (
              <img src={latestThumbUrl} alt="Latest photo" className="h-full w-full object-cover" />
            ) : (
              <ImagePlus className="h-5 w-5 text-[#A1A1AA]" aria-hidden="true" />
            )}
            {processingCount > 0 && (
              <span
                className="absolute inset-0 flex items-center justify-center bg-black/55 text-[10px] font-bold text-[#C5F86B]"
                aria-label="Processing photo"
              >
                {processingCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handleShutterClick}
            onPointerDown={() => {
              longPressTimerRef.current = window.setTimeout(() => {
                burstActiveRef.current = true;
                void performCapture(true);
              }, 520);
            }}
            onPointerUp={() => {
              if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
            }}
            onPointerLeave={() => {
              if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
            }}
            disabled={isCapturing}
            aria-label="Capture photo"
            className="relative flex h-[74px] w-[74px] items-center justify-center rounded-full border-[3px] border-white/95 p-1 transition-transform active:scale-95 disabled:opacity-75"
          >
            <span className="h-full w-full rounded-full bg-white transition-colors" />
            {processingCount > 0 && (
              <span
                className="absolute -inset-1 rounded-full border-2 border-[#C5F86B] border-t-transparent animate-spin"
                aria-hidden="true"
              />
            )}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setProOpen((o) => !o)}
              aria-expanded={proOpen}
              aria-label="Open camera tools and manual controls"
              className={`touch-target flex h-10 w-10 items-center justify-center rounded-full ${
                proOpen ? 'bg-[#C5F86B] text-black' : 'bg-[#151515] text-white'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
              aria-label="Switch camera"
              className="touch-target flex h-11 w-11 items-center justify-center rounded-full bg-[#151515] text-white active:bg-white/20"
            >
              <SwitchCamera className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      <ProControlsSheet
        open={proOpen}
        onClose={() => setProOpen(false)}
        capabilities={capabilities}
        manual={manual}
        onManualChange={(p) => void handleManualChange(p)}
        settings={settings}
        onSettingsChange={updateSettings}
        onFogPresetSelect={handleFogPreset}
        softwareBrightness={softwareBrightness}
        onSoftwareBrightnessChange={setSoftwareBrightness}
        metrics={metrics}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={updateSettings}
        onGalleryChanged={() => void refreshGallery()}
        canInstallPwa={installPrompt !== null}
        onInstallPwa={() => {
          if (!installPrompt) return;
          void installPrompt.prompt().finally(() => setInstallPrompt(null));
        }}
      />

      <GalleryView
        open={galleryOpen}
        photos={photos}
        settings={settings}
        onClose={() => setGalleryOpen(false)}
        onImportClick={() => importInputRef.current?.click()}
        onEdit={(photo) => setEditingPhoto(photo)}
        onExport={(photo) => setExportingPhoto(photo)}
        onToggleFavorite={(id) => {
          const target = photos.find((p) => p.id === id);
          if (!target) return;
          void updatePhotoMeta(id, { isFavorite: !target.isFavorite }).then(() => refreshGallery());
        }}
        onSoftDelete={(ids) => {
          void Promise.all(
            ids.map((id) => updatePhotoMeta(id, { isDeleted: true, deletedAt: Date.now() })),
          ).then(() => refreshGallery());
        }}
        onRestore={(ids) => {
          void Promise.all(
            ids.map((id) => updatePhotoMeta(id, { isDeleted: false, deletedAt: null })),
          ).then(() => refreshGallery());
        }}
        onPermanentDelete={(ids) => {
          void Promise.all(ids.map((id) => deletePhotoPermanent(id))).then(() => refreshGallery());
        }}
      />

      {editingPhoto && (
        <PhotoEditor
          photo={editingPhoto}
          language={settings.language}
          onClose={() => setEditingPhoto(null)}
          onSave={handleSaveEdit}
        />
      )}

      <ExportModal
        photo={exportingPhoto}
        defaultFormat={settings.exportFormat}
        defaultQuality={settings.exportQuality}
        defaultStripMetadata={settings.stripMetadata}
        onClose={() => setExportingPhoto(null)}
      />
    </main>
  );
}

function TopIconBtn({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={`touch-target flex h-9 w-9 items-center justify-center rounded-full transition-colors ${
        active ? 'bg-[#C5F86B]/20 text-[#C5F86B]' : 'text-white/85 active:bg-white/15'
      }`}
    >
      {children}
    </button>
  );
}
