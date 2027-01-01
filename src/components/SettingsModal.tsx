import { useEffect, useRef, useState } from 'react';
import { Download, HardDrive, Trash2, X } from 'lucide-react';
import type {
  AppSettings,
  CameraMode,
  ExportFormat,
  GridOverlay,
  PerformanceMode,
  ProcessingQuality,
  TimerOption,
} from '../types';
import { emptyTrash, formatBytes, getStorageUsageBytes } from '../storage/galleryDb';
import { getTranslations } from '../i18n/translations';
import { RangeSlider } from './RangeSlider';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  onGalleryChanged: () => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
}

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

export function SettingsModal({
  open,
  onClose,
  settings,
  onChange,
  onGalleryChanged,
  canInstallPwa,
  onInstallPwa,
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const t = getTranslations(settings.language);
  const [storage, setStorage] = useState<{
    appBytes: number;
    quotaBytes: number | null;
    photoCount: number;
  } | null>(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open) {
      if (!d.open) d.showModal();
      void getStorageUsageBytes().then((s) =>
        setStorage({ appBytes: s.appBytes, quotaBytes: s.quotaBytes, photoCount: s.photoCount }),
      );
    } else if (d.open) {
      d.close();
    }
  }, [open]);

  const handleEmptyTrash = async () => {
    await emptyTrash();
    onGalleryChanged();
    const s = await getStorageUsageBytes();
    setStorage({ appBytes: s.appBytes, quotaBytes: s.quotaBytes, photoCount: s.photoCount });
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="settings-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="mx-auto my-auto w-full max-w-md rounded-2xl bg-[#151515] text-white shadow-2xl"
    >
      <div className="flex max-h-[88dvh] flex-col overflow-hidden rounded-2xl border border-white/10">
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <h1 id="settings-title" className="text-base font-semibold tracking-tight">
            {t.settings}
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white active:bg-white/20"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4 text-sm">
          {canInstallPwa && (
            <button
              type="button"
              onClick={onInstallPwa}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#C5F86B] px-4 py-3 text-sm font-semibold text-black"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Install MistLens Pro (Offline App)
            </button>
          )}

          {/* Camera & Resolution */}
          <Section title="Camera">
            <SelectRow
              label="Preview Resolution"
              value={settings.resolutionPreset}
              options={[
                { value: '1080p', label: '1080p Stable (Default)' },
                { value: '720p', label: '720p High FPS' },
                { value: 'max', label: 'Max Preview Stream' },
              ]}
              onChange={(v) => onChange({ resolutionPreset: v as AppSettings['resolutionPreset'] })}
            />
            <SelectRow
              label="Stabilization (EIS)"
              value={settings.stabilization}
              options={[
                { value: 'off', label: 'Off' },
                { value: 'standard', label: 'Standard (Recommended)' },
                { value: 'strong', label: 'Strong' },
              ]}
              onChange={(v) => onChange({ stabilization: v as AppSettings['stabilization'] })}
            />
            <SelectRow
              label="Default Camera"
              value={settings.defaultCamera}
              options={[
                { value: 'environment', label: 'Rear Primary' },
                { value: 'user', label: 'Front' },
              ]}
              onChange={(v) => onChange({ defaultCamera: v as AppSettings['defaultCamera'] })}
            />
            <SelectRow
              label="Default Mode"
              value={settings.defaultMode}
              options={MODES.map((m) => ({ value: m, label: t.modes[m] }))}
              onChange={(v) => onChange({ defaultMode: v as CameraMode })}
            />
            <SelectRow
              label="Quality Preset"
              value={settings.quality}
              options={(['instant', 'balanced', 'ultra', 'original'] as ProcessingQuality[]).map(
                (q) => ({ value: q, label: t.qualities[q] }),
              )}
              onChange={(v) => onChange({ quality: v as ProcessingQuality })}
            />
            <SelectRow
              label="Timer"
              value={String(settings.timer)}
              options={[
                { value: '0', label: 'Off' },
                { value: '3', label: '3 s' },
                { value: '5', label: '5 s' },
                { value: '10', label: '10 s' },
              ]}
              onChange={(v) => onChange({ timer: Number(v) as TimerOption })}
            />
          </Section>

          {/* Computational Dehazing */}
          <Section title="Computational Engine">
            <RangeSlider
              label="Default Fog Strength"
              value={settings.fogStrength}
              min={0}
              max={100}
              defaultValue={0}
              unit="%"
              onChange={(v) => onChange({ fogStrength: v, fogPreset: v === 0 ? 'off' : 'custom' })}
            />
            <RangeSlider
              label="Adaptive Sharpness"
              value={settings.sharpness}
              min={0}
              max={100}
              defaultValue={32}
              unit="%"
              onChange={(v) => onChange({ sharpness: v })}
            />
            <RangeSlider
              label="Noise Reduction"
              value={settings.noiseReduction}
              min={0}
              max={100}
              defaultValue={26}
              unit="%"
              onChange={(v) => onChange({ noiseReduction: v })}
            />
            <ToggleRow
              label="Auto Dehazing (Only in Haze)"
              checked={settings.autoDehaze}
              onChange={(v) => onChange({ autoDehaze: v })}
            />
            <ToggleRow
              label="Auto HDR / Dynamic Range"
              checked={settings.autoHdr}
              onChange={(v) => onChange({ autoHdr: v })}
            />
            <ToggleRow
              label="Anti-Blur Best Frame Buffer"
              checked={settings.antiBlurBuffer}
              onChange={(v) => onChange({ antiBlurBuffer: v })}
            />
            <SelectRow
              label="Performance Mode"
              value={settings.performanceMode}
              options={[
                { value: 'auto', label: 'Auto' },
                { value: 'quality', label: 'Max Quality' },
                { value: 'balanced', label: 'Balanced' },
                { value: 'battery', label: 'Battery Saver' },
              ]}
              onChange={(v) => onChange({ performanceMode: v as PerformanceMode })}
            />
            <ToggleRow
              label="Battery Saver (Lower FPS Preview)"
              checked={settings.batterySaver}
              onChange={(v) => onChange({ batterySaver: v })}
            />
            <ToggleRow
              label="Developer Diagnostics Overlay"
              checked={settings.diagnosticsVisible}
              onChange={(v) => onChange({ diagnosticsVisible: v })}
            />
          </Section>

          {/* Export */}
          <Section title="Export &amp; Privacy">
            <SelectRow
              label="Default Format"
              value={settings.exportFormat}
              options={[
                { value: 'jpeg', label: 'JPEG' },
                { value: 'webp', label: 'WebP' },
                { value: 'png', label: 'PNG (Lossless)' },
                { value: 'original', label: 'Original' },
              ]}
              onChange={(v) => onChange({ exportFormat: v as ExportFormat })}
            />
            <RangeSlider
              label="JPEG / WebP Quality"
              value={settings.exportQuality}
              min={70}
              max={100}
              defaultValue={96}
              unit="%"
              onChange={(v) => onChange({ exportQuality: v })}
            />
            <ToggleRow
              label="Keep Unprocessed Original"
              checked={settings.saveOriginal}
              onChange={(v) => onChange({ saveOriginal: v })}
            />
            <ToggleRow
              label="Strip Metadata on Export"
              checked={settings.stripMetadata}
              onChange={(v) => onChange({ stripMetadata: v })}
            />
          </Section>

          {/* UI & Accessibility */}
          <Section title="Interface">
            <SelectRow
              label="Composition Grid"
              value={settings.grid}
              options={[
                { value: 'off', label: 'Off' },
                { value: 'thirds', label: 'Rule of Thirds' },
                { value: 'golden', label: 'Golden Ratio' },
              ]}
              onChange={(v) => onChange({ grid: v as GridOverlay })}
            />
            <ToggleRow
              label="Horizon Level"
              checked={settings.horizonLevel}
              onChange={(v) => onChange({ horizonLevel: v })}
            />
            <ToggleRow
              label="Shutter Visual Feedback"
              checked={settings.shutterFeedback}
              onChange={(v) => onChange({ shutterFeedback: v })}
            />
            <ToggleRow
              label="Haptic Vibration"
              checked={settings.vibration}
              onChange={(v) => onChange({ vibration: v })}
            />
            <ToggleRow
              label="Left-Handed Controls"
              checked={settings.leftHanded}
              onChange={(v) => onChange({ leftHanded: v })}
            />
            <SelectRow
              label="Language / भाषा"
              value={settings.language}
              options={[
                { value: 'en', label: 'English' },
                { value: 'hi', label: 'हिन्दी (Hindi)' },
              ]}
              onChange={(v) => onChange({ language: v as AppSettings['language'] })}
            />
          </Section>

          {/* Local Storage */}
          <Section title={t.storageUsed}>
            <div className="flex items-center justify-between rounded-xl bg-white/5 px-3 py-2.5 text-xs">
              <div className="flex items-center gap-2 text-[#A1A1AA]">
                <HardDrive className="h-4 w-4 text-[#C5F86B]" aria-hidden="true" />
                <span className="tabular-nums">
                  {storage
                    ? `${formatBytes(storage.appBytes)} · ${storage.photoCount} photos`
                    : 'Calculating…'}
                </span>
              </div>
              <button
                type="button"
                onClick={handleEmptyTrash}
                className="flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-medium text-white active:bg-white/20"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Empty Trash
              </button>
            </div>
            <p className="text-[11px] leading-relaxed text-[#A1A1AA]">
              100% local &amp; offline. Zero AI, zero cloud uploads, zero external APIs, zero
              tracking. Only camera permission is requested.
            </p>
          </Section>
        </div>
      </div>
    </dialog>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2.5">
      <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#A1A1AA]">{title}</h2>
      <div className="space-y-2.5 rounded-xl bg-black/40 p-3">{children}</div>
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-0.5">
      <span className="text-xs text-white">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-5 w-5 accent-[#C5F86B]"
      />
    </label>
  );
}

function SelectRow({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs text-white">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        className="rounded-lg border border-white/15 bg-[#151515] px-2.5 py-1.5 text-xs text-white focus:border-[#C5F86B] focus:outline-none"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
