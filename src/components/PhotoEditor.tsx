import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Crop,
  Eye,
  Redo2,
  RotateCw,
  Sliders,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import {
  DEFAULT_EDITOR_ADJUSTMENTS,
  type AspectRatioOption,
  type EditorAdjustments,
  type Language,
  type PhotoRecord,
} from '../types';
import { renderEditorAdjustments } from '../engine/editorEngine';
import { createThumbnailFromBlob } from '../engine/exportUtils';
import { getTranslations } from '../i18n/translations';
import { RangeSlider } from './RangeSlider';

interface PhotoEditorProps {
  photo: PhotoRecord;
  language: Language;
  onClose: () => void;
  onSave: (id: string, enhancedBlob: Blob, thumbBlob: Blob, adjustments: EditorAdjustments) => Promise<void>;
}

type EditorTab = 'dehaze' | 'light' | 'color' | 'detail' | 'crop';

const CROP_RATIOS: AspectRatioOption[] = ['original', '1:1', '4:3', '3:2', '16:9', '9:16'];

export function PhotoEditor({ photo, language, onClose, onSave }: PhotoEditorProps) {
  const t = getTranslations(language);
  const initial = useMemo<EditorAdjustments>(
    () => ({ ...DEFAULT_EDITOR_ADJUSTMENTS, ...(photo.adjustments ?? {}) }),
    [photo.adjustments],
  );

  const [history, setHistory] = useState<EditorAdjustments[]>([initial]);
  const [histIdx, setHistIdx] = useState(0);
  const adj = history[histIdx];

  const [tab, setTab] = useState<EditorTab>('dehaze');
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);

  const srcCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTimerRef = useRef<number | null>(null);
  const pinchDistRef = useRef<number | null>(null);

  const origPreviewUrl = useMemo(() => URL.createObjectURL(photo.originalBlob), [photo.originalBlob]);

  useEffect(() => {
    return () => {
      URL.revokeObjectURL(origPreviewUrl);
    };
  }, [origPreviewUrl]);

  const drawPreview = useCallback(async (nextAdj: EditorAdjustments) => {
    const src = srcCanvasRef.current;
    const dst = previewCanvasRef.current;
    if (!src || !dst) return;
    setRendering(true);
    try {
      const rendered = await renderEditorAdjustments(src, nextAdj, true);
      dst.width = rendered.width;
      dst.height = rendered.height;
      const ctx = dst.getContext('2d');
      ctx?.drawImage(rendered, 0, 0);
      rendered.width = 0;
      rendered.height = 0;
    } finally {
      setRendering(false);
    }
  }, []);

  // Always decode from ORIGINAL image blob for strictly non-destructive editing
  useEffect(() => {
    let cancelled = false;
    void createImageBitmap(photo.originalBlob).then((bmp) => {
      if (cancelled) {
        bmp.close();
        return;
      }
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx?.drawImage(bmp, 0, 0);
      bmp.close();
      srcCanvasRef.current = c;
      void drawPreview(initial);
    });

    return () => {
      cancelled = true;
      if (srcCanvasRef.current) {
        srcCanvasRef.current.width = 0;
        srcCanvasRef.current.height = 0;
        srcCanvasRef.current = null;
      }
    };
  }, [photo.originalBlob, initial, drawPreview]);

  useEffect(() => {
    if (!srcCanvasRef.current) return;
    if (renderTimerRef.current) window.clearTimeout(renderTimerRef.current);
    renderTimerRef.current = window.setTimeout(() => {
      void drawPreview(adj);
    }, 35);
    return () => {
      if (renderTimerRef.current) window.clearTimeout(renderTimerRef.current);
    };
  }, [adj, drawPreview]);

  const updateAdj = (patch: Partial<EditorAdjustments>) => {
    const next = { ...adj, ...patch };
    const nextHist = history.slice(0, histIdx + 1);
    nextHist.push(next);
    if (nextHist.length > 40) nextHist.shift();
    setHistory(nextHist);
    setHistIdx(nextHist.length - 1);
  };

  const canUndo = histIdx > 0;
  const canRedo = histIdx < history.length - 1;

  const handleSave = async () => {
    if (!srcCanvasRef.current || saving) return;
    setSaving(true);
    try {
      const fullCanvas = await renderEditorAdjustments(srcCanvasRef.current, adj, false);
      const blob = await new Promise<Blob>((resolve, reject) => {
        fullCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to encode edited image'))),
          'image/jpeg',
          0.96,
        );
      });
      fullCanvas.width = 0;
      fullCanvas.height = 0;
      const thumb = await createThumbnailFromBlob(blob, 320);
      await onSave(photo.id, blob, thumb, adj);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (pinchDistRef.current !== null) {
        const ratio = dist / pinchDistRef.current;
        setZoom((z) => Math.max(1, Math.min(4, z * ratio)));
      }
      pinchDistRef.current = dist;
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex h-dvh w-full flex-col bg-black text-white"
      role="dialog"
      aria-label="Photo Editor"
    >
      {/* Top toolbar */}
      <header className="safe-top flex items-center justify-between border-b border-white/10 bg-[#0A0A0A] px-3 py-2">
        <button
          type="button"
          onClick={onClose}
          aria-label={t.close}
          className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-white/10 active:bg-white/20"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!canUndo}
            onClick={() => setHistIdx((i) => Math.max(0, i - 1))}
            aria-label={t.undo}
            className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-white/8 disabled:opacity-30"
          >
            <Undo2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={() => setHistIdx((i) => Math.min(history.length - 1, i + 1))}
            aria-label={t.redo}
            className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-white/8 disabled:opacity-30"
          >
            <Redo2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => updateAdj({ ...DEFAULT_EDITOR_ADJUSTMENTS })}
            className="rounded-full bg-white/8 px-3 py-1.5 text-xs font-medium text-[#A1A1AA] active:text-white"
          >
            {t.resetAll}
          </button>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="touch-target flex items-center gap-1.5 rounded-full bg-[#C5F86B] px-3.5 py-1.5 text-xs font-semibold text-black disabled:opacity-60"
        >
          <Check className="h-4 w-4" aria-hidden="true" />
          {saving ? 'Saving…' : t.save}
        </button>
      </header>

      {/* Canvas preview stage (hold to view original, pinch zoom, double-tap reset zoom) */}
      <div
        className="relative flex flex-1 items-center justify-center overflow-hidden bg-black p-2"
        onPointerDown={() => setCompareOriginal(true)}
        onPointerUp={() => setCompareOriginal(false)}
        onPointerLeave={() => setCompareOriginal(false)}
        onPointerCancel={() => setCompareOriginal(false)}
        onDoubleClick={() => setZoom(1)}
        onTouchMove={handleTouchMove}
        onTouchEnd={() => {
          pinchDistRef.current = null;
        }}
      >
        <div
          className="relative max-h-full max-w-full transition-transform duration-100"
          style={{ transform: `scale(${zoom})` }}
        >
          <canvas
            ref={previewCanvasRef}
            className={`max-h-[52dvh] max-w-full object-contain ${compareOriginal ? 'opacity-0' : 'opacity-100'}`}
          />
          {compareOriginal && origPreviewUrl && (
            <img
              src={origPreviewUrl}
              alt="Original unedited photo"
              className="absolute inset-0 h-full w-full object-contain"
            />
          )}
        </div>

        <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium backdrop-blur-md">
          <Eye className="h-3.5 w-3.5 text-[#C5F86B]" aria-hidden="true" />
          <span>{compareOriginal ? t.original : t.enhanced}</span>
          {rendering && <span className="text-[#A1A1AA]">· Updating</span>}
        </div>

        <div className="pointer-events-none absolute right-3 bottom-3 rounded-full bg-black/65 px-2.5 py-1 text-[10px] tabular-nums text-[#A1A1AA]">
          {photo.width}×{photo.height} · Hold to compare
        </div>
      </div>

      {/* Controls drawer */}
      <div className="safe-bottom border-t border-white/10 bg-[#151515] px-4 pt-2.5">
        {/* Category tabs */}
        <div className="mb-3 flex gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'dehaze', label: 'Dehaze', icon: <Sparkles className="h-3.5 w-3.5" /> },
              { id: 'light', label: 'Light', icon: <Sliders className="h-3.5 w-3.5" /> },
              { id: 'color', label: 'Color', icon: <Sliders className="h-3.5 w-3.5" /> },
              { id: 'detail', label: 'Detail', icon: <Sliders className="h-3.5 w-3.5" /> },
              { id: 'crop', label: 'Crop', icon: <Crop className="h-3.5 w-3.5" /> },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ${
                tab === item.id ? 'bg-[#C5F86B] text-black' : 'bg-white/8 text-[#A1A1AA]'
              }`}
            >
              <span aria-hidden="true">{item.icon}</span>
              {item.label}
            </button>
          ))}
        </div>

        {/* Sliders for active category */}
        <div className="max-h-[26dvh] space-y-2.5 overflow-y-auto pb-1">
          {tab === 'dehaze' && (
            <>
              <RangeSlider
                label="Dehaze (DCP + Guided)"
                value={adj.dehaze}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                onChange={(v) => updateAdj({ dehaze: v })}
                compact
              />
              <RangeSlider
                label="Clarity"
                value={adj.clarity}
                min={-100}
                max={100}
                defaultValue={0}
                onChange={(v) => updateAdj({ clarity: v })}
                compact
              />
              <RangeSlider
                label="Vignette"
                value={adj.vignette}
                min={-100}
                max={100}
                defaultValue={0}
                onChange={(v) => updateAdj({ vignette: v })}
                compact
              />
            </>
          )}

          {tab === 'light' && (
            <>
              <RangeSlider label="Exposure" value={adj.exposure} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ exposure: v })} compact />
              <RangeSlider label="Brightness" value={adj.brightness} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ brightness: v })} compact />
              <RangeSlider label="Contrast" value={adj.contrast} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ contrast: v })} compact />
              <RangeSlider label="Highlights" value={adj.highlights} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ highlights: v })} compact />
              <RangeSlider label="Shadows" value={adj.shadows} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ shadows: v })} compact />
              <RangeSlider label="Whites" value={adj.whites} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ whites: v })} compact />
              <RangeSlider label="Blacks" value={adj.blacks} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ blacks: v })} compact />
              <RangeSlider label="Gamma" value={adj.gamma} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ gamma: v })} compact />
            </>
          )}

          {tab === 'color' && (
            <>
              <RangeSlider label="Saturation" value={adj.saturation} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ saturation: v })} compact />
              <RangeSlider label="Vibrance" value={adj.vibrance} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ vibrance: v })} compact />
              <RangeSlider label="Temperature" value={adj.temperature} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ temperature: v })} compact />
              <RangeSlider label="Tint" value={adj.tint} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ tint: v })} compact />
            </>
          )}

          {tab === 'detail' && (
            <>
              <RangeSlider label="Sharpness" value={adj.sharpness} min={0} max={100} defaultValue={0} onChange={(v) => updateAdj({ sharpness: v })} compact />
              <RangeSlider label="Texture" value={adj.texture} min={-100} max={100} defaultValue={0} onChange={(v) => updateAdj({ texture: v })} compact />
              <RangeSlider label="Noise Reduction" value={adj.noiseReduction} min={0} max={100} defaultValue={0} onChange={(v) => updateAdj({ noiseReduction: v })} compact />
            </>
          )}

          {tab === 'crop' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex flex-wrap gap-1.5">
                  {CROP_RATIOS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => updateAdj({ cropAspect: r })}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                        adj.cropAspect === r ? 'bg-white text-black' : 'bg-white/10 text-white'
                      }`}
                    >
                      {r === 'original' ? 'Orig' : r}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    updateAdj({ rotation: (((adj.rotation + 90) % 360) as 0 | 90 | 180 | 270) })
                  }
                  className="flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white"
                >
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                  90°
                </button>
              </div>
              <RangeSlider label="Straighten" value={adj.straighten} min={-45} max={45} step={0.5} defaultValue={0} unit="°" onChange={(v) => updateAdj({ straighten: v })} compact />
              <RangeSlider label="Perspective H" value={adj.perspectiveX} min={-30} max={30} defaultValue={0} onChange={(v) => updateAdj({ perspectiveX: v })} compact />
              <RangeSlider label="Perspective V" value={adj.perspectiveY} min={-30} max={30} defaultValue={0} onChange={(v) => updateAdj({ perspectiveY: v })} compact />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
