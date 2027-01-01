import { useEffect, useRef, useState } from 'react';
import { Download, Share2, X } from 'lucide-react';
import type { AspectRatioOption, ExportFormat, PhotoRecord } from '../types';
import { exportBlobWithOptions, mimeToExtension, shareOrDownload, triggerDownload } from '../engine/exportUtils';
import { formatBytes } from '../storage/galleryDb';
import { RangeSlider } from './RangeSlider';

interface ExportModalProps {
  photo: PhotoRecord | null;
  defaultFormat: ExportFormat;
  defaultQuality: number;
  defaultStripMetadata: boolean;
  onClose: () => void;
}

const FORMATS: Array<{ value: ExportFormat; label: string }> = [
  { value: 'jpeg', label: 'JPEG' },
  { value: 'webp', label: 'WebP' },
  { value: 'png', label: 'PNG' },
  { value: 'original', label: 'Original' },
];

const RATIOS: AspectRatioOption[] = ['original', '4:3', '3:2', '16:9', '9:16', '1:1'];

export function ExportModal({
  photo,
  defaultFormat,
  defaultQuality,
  defaultStripMetadata,
  onClose,
}: ExportModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [format, setFormat] = useState<ExportFormat>(defaultFormat);
  const [quality, setQuality] = useState(defaultQuality);
  const [ratio, setRatio] = useState<AspectRatioOption>('original');
  const [sourceChoice, setSourceChoice] = useState<'enhanced' | 'original'>('enhanced');
  const [stripMeta, setStripMeta] = useState(defaultStripMetadata);
  const [estimate, setEstimate] = useState<{ w: number; h: number; bytes: number } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (photo && !d.open) d.showModal();
    if (!photo && d.open) d.close();
  }, [photo]);

  useEffect(() => {
    if (!photo) return;
    let active = true;
    const blob = sourceChoice === 'enhanced' ? photo.enhancedBlob : photo.originalBlob;
    void exportBlobWithOptions(blob, {
      format,
      quality: quality / 100,
      aspectRatio: ratio,
      stripMetadata: stripMeta,
    }).then((res) => {
      if (active) setEstimate({ w: res.width, h: res.height, bytes: res.blob.size });
    });
    return () => {
      active = false;
    };
  }, [photo, format, quality, ratio, sourceChoice, stripMeta]);

  if (!photo) return null;

  const runExport = async (mode: 'download' | 'share') => {
    setBusy(true);
    try {
      const src = sourceChoice === 'enhanced' ? photo.enhancedBlob : photo.originalBlob;
      const res = await exportBlobWithOptions(src, {
        format,
        quality: quality / 100,
        aspectRatio: ratio,
        stripMetadata: stripMeta,
      });
      const ext = mimeToExtension(res.mimeType);
      const name = `MistLens_${new Date(photo.createdAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`;
      if (mode === 'share') {
        await shareOrDownload(res.blob, name);
      } else {
        triggerDownload(res.blob, name);
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby="export-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="mx-auto my-auto w-full max-w-sm rounded-2xl bg-[#151515] text-white shadow-2xl"
    >
      <div className="space-y-4 rounded-2xl border border-white/10 p-4">
        <div className="flex items-center justify-between">
          <h1 id="export-title" className="text-base font-semibold">
            Export Photo
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="touch-target flex h-8 w-8 items-center justify-center rounded-full bg-white/10"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-black/50 p-1">
          {(['enhanced', 'original'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setSourceChoice(v)}
              className={`rounded-lg py-1.5 text-xs font-medium capitalize ${
                sourceChoice === v ? 'bg-white text-black' : 'text-[#A1A1AA]'
              }`}
            >
              {v}
            </button>
          ))}
        </div>

        <div>
          <div className="mb-1.5 text-xs text-[#A1A1AA]">Format</div>
          <div className="grid grid-cols-4 gap-1.5">
            {FORMATS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => setFormat(f.value)}
                className={`rounded-lg py-2 text-xs font-medium ${
                  format === f.value ? 'bg-[#C5F86B] text-black' : 'bg-white/10 text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {format !== 'png' && format !== 'original' && (
          <RangeSlider
            label="Compression Quality"
            value={quality}
            min={70}
            max={100}
            defaultValue={96}
            unit="%"
            onChange={setQuality}
            compact
          />
        )}

        <div>
          <div className="mb-1.5 text-xs text-[#A1A1AA]">Aspect Ratio</div>
          <div className="grid grid-cols-3 gap-1.5">
            {RATIOS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRatio(r)}
                className={`rounded-lg py-1.5 text-xs font-medium ${
                  ratio === r ? 'bg-white text-black' : 'bg-white/10 text-white'
                }`}
              >
                {r === 'original' ? 'Original' : r}
              </button>
            ))}
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between text-xs">
          <span>Strip EXIF / metadata</span>
          <input
            type="checkbox"
            checked={stripMeta}
            onChange={(e) => setStripMeta(e.target.checked)}
            className="h-4 w-4 accent-[#C5F86B]"
          />
        </label>

        <div className="flex items-center justify-between rounded-xl bg-black/40 px-3 py-2 text-xs tabular-nums text-[#A1A1AA]">
          <span>
            {estimate
              ? `${estimate.w} × ${estimate.h} (${((estimate.w * estimate.h) / 1e6).toFixed(2)} MP)`
              : `${photo.width} × ${photo.height}`}
          </span>
          <strong className="text-white">{estimate ? formatBytes(estimate.bytes) : '…'}</strong>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => runExport('share')}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-white/10 py-2.5 text-xs font-semibold text-white active:bg-white/20 disabled:opacity-50"
          >
            <Share2 className="h-4 w-4" aria-hidden="true" />
            Share
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => runExport('download')}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-[#C5F86B] py-2.5 text-xs font-semibold text-black disabled:opacity-50"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Download
          </button>
        </div>
      </div>
    </dialog>
  );
}
