import {
  Activity,
  Compass,
  Focus,
  Grid,
  Lock,
  ScanEye,
  SunMedium,
  Unlock,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  FogPreset,
  GridOverlay,
  HardwareCapabilities,
  ManualCameraState,
  ProcessingQuality,
  SceneMetrics,
} from '../types';
import { getTranslations } from '../i18n/translations';
import { RangeSlider } from './RangeSlider';

interface ProControlsSheetProps {
  open: boolean;
  onClose: () => void;
  capabilities: HardwareCapabilities;
  manual: ManualCameraState;
  onManualChange: (patch: Partial<ManualCameraState>) => void;
  settings: AppSettings;
  onSettingsChange: (patch: Partial<AppSettings>) => void;
  onFogPresetSelect: (preset: FogPreset) => void;
  softwareBrightness: number;
  onSoftwareBrightnessChange: (val: number) => void;
  metrics: SceneMetrics;
}

const FOG_PRESETS: FogPreset[] = ['off', 'natural', 'light', 'medium', 'heavy', 'extreme', 'custom'];
const QUALITIES: ProcessingQuality[] = ['instant', 'balanced', 'ultra', 'original'];

export function ProControlsSheet({
  open,
  onClose,
  capabilities,
  manual,
  onManualChange,
  settings,
  onSettingsChange,
  onFogPresetSelect,
  softwareBrightness,
  onSoftwareBrightnessChange,
  metrics,
}: ProControlsSheetProps) {
  if (!open) return null;
  const t = getTranslations(settings.language);

  const cycleGrid = () => {
    const order: GridOverlay[] = ['off', 'thirds', 'golden'];
    const next = order[(order.indexOf(settings.grid) + 1) % order.length];
    onSettingsChange({ grid: next });
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 max-h-[62dvh] overflow-y-auto rounded-t-2xl border-t border-white/15 bg-[#151515]/96 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xl"
      role="region"
      aria-label="Pro Camera Controls"
    >
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-1 w-8 rounded-full bg-white/25" />
          <h2 className="text-xs font-semibold tracking-wider uppercase text-white">
            Controls &amp; Tools
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.close}
          className="touch-target flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white active:bg-white/20"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Live scene diagnostics (honest labels, no invented percentages) */}
      <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 border-b border-white/10 pb-2.5 text-[11px] tabular-nums text-[#A1A1AA]">
        <span>
          {t.fogLevel}:{' '}
          <strong className={metrics.fogLevel !== 'clear' && metrics.fogLevel !== 'uncertain' ? 'text-[#C5F86B]' : 'text-white'}>
            {t.fogLabels[metrics.fogLevel]}
          </strong>
        </span>
        <span>
          Conf: <strong className="text-white">{Math.round(metrics.fogConfidence * 100)}%</strong>
        </span>
        <span>
          Sharpness: <strong className="text-white">{metrics.sharpnessScore}</strong>
        </span>
        <span>
          Noise: <strong className="text-white">{Math.round(metrics.noiseEstimate * 100)}%</strong>
        </span>
        <span>
          Capture:{' '}
          <strong className="text-white">
            {capabilities.imageCaptureSupported ? 'ImageCapture' : 'Stream'}
          </strong>
        </span>
        {capabilities.maxStreamWidth > 0 && (
          <span>
            Preview:{' '}
            <strong className="text-white">
              {capabilities.maxStreamWidth}×{capabilities.maxStreamHeight}
            </strong>
          </span>
        )}
      </div>

      {/* Live tools quick toggles */}
      <div className="mb-4 grid grid-cols-5 gap-1.5">
        <ToolToggle
          active={settings.grid !== 'off'}
          icon={<Grid className="h-4 w-4" />}
          label={settings.grid === 'golden' ? 'Golden' : settings.grid === 'thirds' ? '3×3' : 'Grid'}
          onClick={cycleGrid}
        />
        <ToolToggle
          active={settings.histogramVisible}
          icon={<Activity className="h-4 w-4" />}
          label="Hist"
          onClick={() => onSettingsChange({ histogramVisible: !settings.histogramVisible })}
        />
        <ToolToggle
          active={settings.focusPeaking}
          icon={<Focus className="h-4 w-4" />}
          label="Peak"
          onClick={() => onSettingsChange({ focusPeaking: !settings.focusPeaking })}
        />
        <ToolToggle
          active={settings.clippingWarnings}
          icon={<ScanEye className="h-4 w-4" />}
          label="Zebra"
          onClick={() => onSettingsChange({ clippingWarnings: !settings.clippingWarnings })}
        />
        <ToolToggle
          active={settings.horizonLevel}
          icon={<Compass className="h-4 w-4" />}
          label="Level"
          onClick={() => onSettingsChange({ horizonLevel: !settings.horizonLevel })}
        />
      </div>

      {/* Electronic Image Stabilization (EIS) */}
      <div className="mb-3">
        <div className="mb-1.5 text-[11px] font-medium text-[#A1A1AA]">{t.stabilization} (EIS)</div>
        <div className="grid grid-cols-3 gap-1.5">
          {(['off', 'standard', 'strong'] as const).map((s) => {
            const active = settings.stabilization === s;
            return (
              <button
                key={s}
                type="button"
                onClick={() => onSettingsChange({ stabilization: s })}
                className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
                  active ? 'bg-[#C5F86B] text-black' : 'bg-white/8 text-[#A1A1AA] active:bg-white/15'
                }`}
              >
                {t.stabilizationModes[s]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Fog preset pills */}
      <div className="mb-3">
        <div className="mb-1.5 text-[11px] font-medium text-[#A1A1AA]">{t.fogRemoval}</div>
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1">
          {FOG_PRESETS.map((p) => {
            const active = settings.fogPreset === p;
            return (
              <button
                key={p}
                type="button"
                onClick={() => onFogPresetSelect(p)}
                className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#C5F86B] text-black'
                    : 'bg-white/10 text-white active:bg-white/20'
                }`}
              >
                {t.fogPresets[p]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Processing quality */}
      <div className="mb-4">
        <div className="mb-1.5 text-[11px] font-medium text-[#A1A1AA]">Capture Quality</div>
        <div className="grid grid-cols-4 gap-1.5">
          {QUALITIES.map((q) => {
            const active = settings.quality === q;
            return (
              <button
                key={q}
                type="button"
                onClick={() => onSettingsChange({ quality: q })}
                className={`rounded-lg py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-white text-black'
                    : 'bg-white/8 text-[#A1A1AA] active:bg-white/15'
                }`}
              >
                {t.qualities[q]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Real hardware controls (only rendered when genuinely supported by the active track!) */}
      <div className="space-y-3 border-t border-white/10 pt-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#A1A1AA]">
            Exposure &amp; Locks
          </span>
          <div className="flex gap-2">
            {capabilities.exposureModes.includes('manual') && (
              <button
                type="button"
                onClick={() => onManualChange({ exposureLock: !manual.exposureLock })}
                className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                  manual.exposureLock ? 'bg-[#C5F86B] text-black' : 'bg-white/10 text-white'
                }`}
              >
                {manual.exposureLock ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                AE Lock
              </button>
            )}
            {capabilities.focusModes.includes('manual') && (
              <button
                type="button"
                onClick={() => onManualChange({ focusLock: !manual.focusLock })}
                className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                  manual.focusLock ? 'bg-[#C5F86B] text-black' : 'bg-white/10 text-white'
                }`}
              >
                {manual.focusLock ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                AF Lock
              </button>
            )}
          </div>
        </div>

        <RangeSlider
          label="Preview Brightness"
          value={Math.round(softwareBrightness * 100)}
          min={-40}
          max={40}
          step={1}
          defaultValue={0}
          formatValue={(v) => `${v > 0 ? '+' : ''}${v}`}
          onChange={(v) => onSoftwareBrightnessChange(v / 100)}
          compact
        />

        {capabilities.exposureCompensation && (
          <RangeSlider
            label="Hardware EV"
            value={manual.exposureCompensation}
            min={capabilities.exposureCompensation.min}
            max={capabilities.exposureCompensation.max}
            step={capabilities.exposureCompensation.step || 0.25}
            defaultValue={0}
            formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} EV`}
            onChange={(v) => onManualChange({ exposureCompensation: v })}
            compact
          />
        )}

        {capabilities.iso && (
          <RangeSlider
            label="ISO"
            value={manual.iso ?? capabilities.iso.min}
            min={capabilities.iso.min}
            max={capabilities.iso.max}
            step={capabilities.iso.step || 50}
            defaultValue={capabilities.iso.min}
            onChange={(v) => onManualChange({ iso: v })}
            compact
          />
        )}

        {capabilities.exposureTime && (
          <RangeSlider
            label="Shutter Speed"
            value={manual.exposureTime ?? capabilities.exposureTime.min}
            min={capabilities.exposureTime.min}
            max={capabilities.exposureTime.max}
            step={capabilities.exposureTime.step || 1}
            defaultValue={capabilities.exposureTime.min}
            formatValue={(v) => (v >= 1 ? `${Math.round(v)} ms` : `1/${Math.max(1, Math.round(1 / v))}`)}
            onChange={(v) => onManualChange({ exposureTime: v })}
            compact
          />
        )}

        {capabilities.focusDistance && (
          <RangeSlider
            label="Manual Focus Distance"
            value={manual.focusDistance ?? capabilities.focusDistance.max}
            min={capabilities.focusDistance.min}
            max={capabilities.focusDistance.max}
            step={capabilities.focusDistance.step || 0.01}
            defaultValue={capabilities.focusDistance.max}
            formatValue={(v) => v.toFixed(2)}
            onChange={(v) => onManualChange({ focusDistance: v })}
            compact
          />
        )}

        {capabilities.colorTemperature && (
          <RangeSlider
            label="White Balance"
            value={manual.colorTemperature ?? 5200}
            min={capabilities.colorTemperature.min}
            max={capabilities.colorTemperature.max}
            step={capabilities.colorTemperature.step || 100}
            defaultValue={5200}
            unit="K"
            onChange={(v) => onManualChange({ whiteBalanceMode: 'manual', colorTemperature: v })}
            compact
          />
        )}

        {!capabilities.iso && !capabilities.exposureCompensation && !capabilities.focusDistance && (
          <div className="flex items-center gap-2 rounded-lg bg-white/5 px-3 py-2 text-[11px] text-[#A1A1AA]">
            <SunMedium className="h-3.5 w-3.5 shrink-0 text-[#C5F86B]" aria-hidden="true" />
            <span>
              Manual ISO, shutter, and focus distance are unavailable on this browser/sensor. Preview
              brightness and GPU dehazing remain active.
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function ToolToggle({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`touch-target flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium transition-colors ${
        active ? 'bg-[#C5F86B] text-black' : 'bg-white/8 text-white active:bg-white/15'
      }`}
    >
      <span aria-hidden="true">{icon}</span>
      <span>{label}</span>
    </button>
  );
}
