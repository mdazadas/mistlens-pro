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
  pickBestLens,
} from './engine/cameraEngine';
import { analyzeSceneImageData, emptyMetrics } from './engine/sceneAnalyzer';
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

const MODES: CameraMode[] = [
  'auto',
  'fog',
  'mountain',
  'forest',
  'sunrise',
  'night',
  'portrait',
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
  extreme: 90,
};

const RATIOS: AspectRatioOption[] = ['original', '4:3', '3:2', '16:9', '9:16', '1:1'];

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const t = getTranslations(settings.language);

  const [mode, setMode] = useState<CameraMode>(() => settings.defaultMode);
  const [facing, setFacing] = useState<'environment' | 'user'>(() => settings.defaultCamera);
  const [lenses, setLenses] = useState<LensInfo[]>([]);
  const [activeLensId, setActiveLensId] = useState<string | undefined>(undefined);
  const [capabilities, setCapabilities] = useState<HardwareCapabilities>(() => ({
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
  const [shutterFlash, setShutterFlash] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [focusRing, setFocusRing] = useState<{ x: number; y: number; key: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const engineRef = useRef<CameraEngine | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGL2FogRenderer | null>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);
  const nativeInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const swipeYRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const burstActiveRef = useRef(false);

  // Keep refs of live values for smooth animation loop without re-subscribing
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
    paused: false,
  });

  // Sync live refs inside effect for smooth animation loop without render-time mutation
  useEffect(() => {
    liveStateRef.current.fogStrength = settings.fogStrength;
    liveStateRef.current.mode = mode;
    liveStateRef.current.exposureEV = capabilities.exposureCompensation ? 0 : manual.exposureCompensation * 0.3;
    liveStateRef.current.brightness = softwareBrightness;
    liveStateRef.current.focusPeaking = settings.focusPeaking;
    liveStateRef.current.clippingWarnings = settings.clippingWarnings;
    liveStateRef.current.compareOriginal = compareOriginal;
    liveStateRef.current.mirrorX = facing === 'user';
    liveStateRef.current.batterySaver = settings.batterySaver;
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
    settings.batterySaver,
    galleryOpen,
    settingsOpen,
    editingPhoto,
  ]);

  const horizon = useHorizonLevel(settings.horizonLevel);

  const showToast = useCallback((msg: string, ms = 2200) => {
    setToast(msg);
    window.setTimeout(() => {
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

  // Load gallery & register service worker + online/offline + PWA install prompt
  useEffect(() => {
    let active = true;
    void listPhotos()
      .then((rows) => {
        if (active) setPhotos(rows);
      })
      .catch(() => {
        // ignore initial IDB failure in restricted private browsing
      });

    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const onInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onInstall);

    // Register generated PWA service worker (production builds)
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
        // ignore SW registration failure in unsupported contexts
      });
    }

    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onInstall);
    };
  }, []);

  // Initialize WebGL2 preview renderer once
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const renderer = new WebGL2FogRenderer(c);
    rendererRef.current = renderer;
    const ready = renderer.isReady();
    const id = requestAnimationFrame(() => setWebglActive(ready));
    return () => {
      cancelAnimationFrame(id);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  // Start / restart camera stream
  const startCamera = useCallback(
    async (targetFacing: 'environment' | 'user', deviceId?: string) => {
      if (!engineRef.current) engineRef.current = new CameraEngine();
      setCameraError(null);
      try {
        const res = await engineRef.current.open({
          facing: targetFacing,
          deviceId,
          resolutionPreset: settings.resolutionPreset,
        });
        setCapabilities(res.capabilities);
        if (videoRef.current) {
          videoRef.current.srcObject = res.stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraReady(true);

        // Enumerate lenses once permission is granted so labels are populated
        const found = await listAvailableLenses();
        setLenses(found);
        if (!deviceId) {
          const best = pickBestLens(found, targetFacing);
          if (best) setActiveLensId(best.deviceId);
        } else {
          setActiveLensId(deviceId);
        }

        // Sync initial hardware zoom/EV if supported
        const s = res.settings as MediaTrackSettings & { zoom?: number; exposureCompensation?: number };
        setManual((prev) => ({
          ...prev,
          zoom: typeof s.zoom === 'number' ? s.zoom : 1,
          exposureCompensation: typeof s.exposureCompensation === 'number' ? s.exposureCompensation : 0,
        }));
      } catch (err) {
        setCameraReady(false);
        setCameraError(mapCameraError(err));
      }
    },
    [settings.resolutionPreset],
  );

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      void startCamera(facing);
    });
    const onVis = () => {
      if (document.hidden) {
        engineRef.current?.stop();
        setCameraReady(false);
      } else {
        void startCamera(facing, activeLensId);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener('visibilitychange', onVis);
      engineRef.current?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing, settings.resolutionPreset]);

  // Real-time GPU preview loop + periodic mathematical scene analysis
  useEffect(() => {
    if (!cameraReady) return;
    if (!analysisCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 120;
      analysisCanvasRef.current = c;
    }

    let rafId = 0;
    let lastRender = 0;
    let lastAnalyze = 0;

    const loop = (now: number) => {
      rafId = requestAnimationFrame(loop);
      const st = liveStateRef.current;
      if (st.paused) return;

      const minInterval = st.batterySaver ? 50 : 16;
      if (now - lastRender < minInterval) return;
      lastRender = now;

      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;

      // GPU shader preview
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
        });
      }

      // Throttled zero-AI mathematical scene analysis (~3-4 Hz)
      if (now - lastAnalyze > 280) {
        lastAnalyze = now;
        const ac = analysisCanvasRef.current!;
        const actx = ac.getContext('2d', { willReadFrequently: true });
        if (actx) {
          actx.drawImage(video, 0, 0, ac.width, ac.height);
          const data = actx.getImageData(0, 0, ac.width, ac.height);
          const { metrics: next, lumaSample } = analyzeSceneImageData(data, prevLumaRef.current);
          prevLumaRef.current = lumaSample;
          liveStateRef.current.airlight = next.atmosphericLight;
          setMetrics(next);
        }
      }
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [cameraReady]);

  // Process any captured or imported blob(s) in the bounded background worker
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
      if (!processingQueue.canAcceptJob()) {
        showToast('Processing queue full — wait a moment');
        return;
      }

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

        const record: PhotoRecord = {
          id,
          createdAt: Date.now(),
          width: res.width,
          height: res.height,
          megapixels: (res.width * res.height) / 1e6,
          originalSizeBytes: originalBlob.size,
          enhancedSizeBytes: res.enhancedBlob.size,
          mimeType: res.enhancedBlob.type || exportMime,
          mode,
          quality: settings.quality,
          fogPreset: settings.fogPreset,
          fogStrength: strength,
          hdrLabel: res.report.hdrLabel,
          frameCount: res.report.framesCaptured,
          framesMerged: res.report.framesMerged,
          captureMethod,
          processingMs: res.report.processingMs,
          engineUsed: res.report.engineUsed,
          sceneFogScore: res.report.fogScoreBefore,
          sceneSharpness: res.report.sharpnessScore,
          isFavorite: false,
          isDeleted: false,
          deletedAt: null,
          hasEnhanced: settings.quality !== 'original',
          originalBlob,
          enhancedBlob: res.enhancedBlob,
          thumbBlob: res.thumbBlob,
        };
        await savePhoto(record);
        await refreshGallery();
        showToast(
          `${res.width}×${res.height} saved · ${res.report.engineUsed} (${res.report.processingMs} ms)`,
          2600,
        );
      } catch {
        // NEVER lose the original photo even if computational processing fails
        try {
          const thumb = await createThumbnailFromBlob(originalBlob, 320);
          const fallback: PhotoRecord = {
            id,
            createdAt: Date.now(),
            width,
            height,
            megapixels: (width * height) / 1e6,
            originalSizeBytes: originalBlob.size,
            enhancedSizeBytes: originalBlob.size,
            mimeType: originalBlob.type || 'image/jpeg',
            mode,
            quality: 'original',
            fogPreset: 'off',
            fogStrength: 0,
            hdrLabel: 'Off',
            frameCount: 1,
            framesMerged: 1,
            captureMethod,
            processingMs: 0,
            engineUsed: 'Original (fallback)',
            sceneFogScore: 0,
            sceneSharpness: 0,
            isFavorite: false,
            isDeleted: false,
            deletedAt: null,
            hasEnhanced: false,
            originalBlob,
            enhancedBlob: originalBlob,
            thumbBlob: thumb,
          };
          await savePhoto(fallback);
          await refreshGallery();
          showToast('Saved original photo (enhancement skipped)');
        } catch {
          showToast('Storage full — delete old photos to save');
        }
      } finally {
        setProcessingCount((c) => Math.max(0, c - 1));
      }
    },
    [capabilities.webgpuSupported, mode, refreshGallery, settings, showToast],
  );

  // Trigger instant photo capture (with optional multi-frame / HDR bracketing)
  const performCapture = useCallback(
    async (forceBurst = false) => {
      const engine = engineRef.current;
      if (!engine || !cameraReady) {
        nativeInputRef.current?.click();
        return;
      }

      if (settings.shutterFeedback) {
        setShutterFlash(true);
        window.setTimeout(() => setShutterFlash(false), 150);
      }
      if (settings.vibration && navigator.vibrate) {
        navigator.vibrate(14);
      }

      try {
        const wantsBracketHdr =
          !forceBurst &&
          settings.autoHdr &&
          settings.quality === 'ultra' &&
          Boolean(capabilities.exposureCompensation) &&
          (mode === 'mountain' || mode === 'sunrise' || mode === 'fog' || mode === 'ultrahd');

        if (wantsBracketHdr) {
          const bracket = await engine.captureExposureBracket(videoRef.current, [-1.4, 0, 1.4]);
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
            ? 5
            : settings.quality === 'balanced' && mode !== 'fast'
              ? 3
              : 1;

        if (burstCount > 1) {
          const burst = await engine.captureBurst(videoRef.current, burstCount);
          void enqueueAndSave(burst.blobs, burst.width, burst.height, burst.method, false);
        } else {
          const shot = await engine.captureStill(videoRef.current, manual.flash, true);
          void enqueueAndSave([shot.blob], shot.width, shot.height, shot.method, false);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Capture failed');
      }
    },
    [cameraReady, capabilities.exposureCompensation, enqueueAndSave, manual.flash, mode, settings, showToast],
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

  // Handle native camera or gallery file import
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
    setManual((prev) => {
      const next = { ...prev, ...patch };
      void engineRef.current?.applyManualState(patch);
      return next;
    });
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

  const handleOneTapClear = useCallback(() => {
    const target = Math.max(48, metrics.recommendedStrength);
    updateSettings({
      fogStrength: target,
      fogPreset: target >= 75 ? 'heavy' : target >= 50 ? 'medium' : 'natural',
    });
    if (mode !== 'fog') setMode('fog');
    showToast(`Dehaze set to ${target}%`);
  }, [metrics.recommendedStrength, mode, showToast, updateSettings]);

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

  const handlePreviewTap = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cameraReady) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    setFocusRing({ x: nx * 100, y: ny * 100, key: Date.now() });
    await engineRef.current?.tapToFocus(nx, ny);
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
      const nextZoom = Math.max(
        capabilities.zoom.min,
        Math.min(capabilities.zoom.max, pinchRef.current.zoom * (dist / pinchRef.current.dist)),
      );
      void handleManualChange({ zoom: Number(nextZoom.toFixed(2)) });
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
      engineUsed: 'Edited',
    });
    await refreshGallery();
    showToast(t.saved);
  };

  const zoomStops = useMemo(() => {
    if (!capabilities.zoom) return [];
    const { min, max } = capabilities.zoom;
    const candidates = [0.6, 1, 2, 3, 5].filter((z) => z >= min - 0.05 && z <= max + 0.05);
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
      {/* Hidden native camera & gallery file inputs (works everywhere including iOS/desktop without stream) */}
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
            <TopIconBtn
              label="Flash"
              active={manual.flash !== 'off'}
              onClick={cycleFlash}
            >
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
          <TopIconBtn
            label={`Timer ${settings.timer}s`}
            active={settings.timer > 0}
            onClick={cycleTimer}
          >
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
        {/* Source video element (hidden visually when WebGL2 shader canvas is active) */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`absolute inset-0 h-full w-full object-cover ${
            facing === 'user' ? '-scale-x-100' : ''
          } ${webglActive && cameraReady ? 'opacity-0' : 'opacity-100'}`}
        />

        {/* Real-time WebGL2 GPU dehazed preview */}
        <div
          className={`pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden ${
            cameraReady ? '' : 'hidden'
          }`}
        >
          <div className={`relative flex items-center justify-center overflow-hidden ${aspectFrameClass}`}>
            <canvas
              ref={canvasRef}
              className={`h-full w-full object-cover ${cameraReady && webglActive ? 'block' : 'hidden'}`}
            />

          {/* Composition grid overlays */}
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

          {/* Horizon level indicator */}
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

          {/* Tap-to-focus ring */}
          {focusRing && (
            <div
              key={focusRing.key}
              style={{ left: `${focusRing.x}%`, top: `${focusRing.y}%` }}
              className="animate-focus-ring pointer-events-none absolute h-14 w-14 rounded-lg border-[1.5px] border-[#C5F86B]"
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

        {/* Fog indicator / compare pill */}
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
            className="absolute top-2 left-2.5 z-10 flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-medium tabular-nums text-white backdrop-blur-md"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                compareOriginal ? 'bg-white' : metrics.fogScore >= 0.35 ? 'bg-[#C5F86B]' : 'bg-white/60'
              }`}
            />
            {compareOriginal
              ? t.original
              : `${t.fogLevel} ${Math.round(metrics.fogScore * 100)}%`}
          </button>
        )}

        {/* Short scene suggestion (only when actionable) */}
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

        {/* Countdown overlay */}
        {countdown !== null && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/35">
            <span className="tabular-nums text-7xl font-semibold text-white drop-shadow-lg">
              {countdown}
            </span>
          </div>
        )}

        {/* Immediate shutter flash */}
        {shutterFlash && (
          <div className="animate-shutter-flash pointer-events-none absolute inset-0 z-30 bg-white" />
        )}

        {/* Camera unavailable / permission fallback (also lets users import & dehaze instantly!) */}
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

        {/* Transient status toast */}
        {toast && (
          <div className="pointer-events-none absolute bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-[#151515]/92 px-3.5 py-1.5 text-[11px] font-medium whitespace-nowrap text-white shadow-lg backdrop-blur-md">
            {toast}
          </div>
        )}
      </div>

      {/* LOWER CONTROLS: Zoom/Lenses + Fog Slider + Modes + Shutter */}
      <section className="safe-bottom z-20 flex flex-col gap-2 bg-black pt-2">
        {/* Hardware Zoom / Multi-Lens selector (only shown when genuinely supported) */}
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
                    onClick={() => void handleManualChange({ zoom: z })}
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

        {/* Dedicated Live Fog Removal Slider + One-Tap Clear */}
        <div className="mx-auto flex w-full max-w-md items-center gap-2.5 px-3">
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
              defaultValue={55}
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

        {/* Horizontally swipeable Camera Modes */}
        <nav
          aria-label="Camera modes"
          className="no-scrollbar flex items-center gap-1 overflow-x-auto px-4 py-0.5"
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
          {/* Recent thumbnail / Gallery button */}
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

          {/* Large Circular White Shutter Button */}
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
            aria-label="Capture photo"
            className="relative flex h-[74px] w-[74px] items-center justify-center rounded-full border-[3px] border-white/95 p-1 transition-transform active:scale-95"
          >
            <span className="h-full w-full rounded-full bg-white transition-colors" />
            {processingCount > 0 && (
              <span
                className="absolute -inset-1 rounded-full border-2 border-[#C5F86B] border-t-transparent animate-spin"
                aria-hidden="true"
              />
            )}
          </button>

          {/* Right cluster: Pro controls + Switch camera */}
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

      {/* Pro controls & live tools bottom sheet */}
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

      {/* Settings dialog */}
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

      {/* Local IndexedDB Gallery */}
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

      {/* Full-screen non-destructive Photo Editor */}
      {editingPhoto && (
        <PhotoEditor
          photo={editingPhoto}
          language={settings.language}
          onClose={() => setEditingPhoto(null)}
          onSave={handleSaveEdit}
        />
      )}

      {/* High-quality Export Modal */}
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
