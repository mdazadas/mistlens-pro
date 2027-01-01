import type { DiagnosticsSnapshot } from '../types';

interface DiagnosticsPanelProps {
  visible: boolean;
  data: DiagnosticsSnapshot;
}

export function DiagnosticsPanel({ visible, data }: DiagnosticsPanelProps) {
  if (!visible) return null;

  return (
    <aside
      aria-label="Developer Diagnostics"
      className="pointer-events-none absolute bottom-2 left-2.5 z-20 max-w-[230px] rounded-xl border border-white/15 bg-black/78 px-2.5 py-2 text-[10px] leading-relaxed tabular-nums text-[#A1A1AA] backdrop-blur-md"
    >
      <div className="mb-1 font-semibold tracking-wider uppercase text-[#C5F86B]">
        Diagnostics
      </div>
      <div className="grid grid-cols-[auto_1fr] gap-x-2">
        <span>Device</span>
        <span className="truncate text-white">{data.deviceLabel || '—'}</span>
        <span>Preview</span>
        <span className="text-white">
          {data.previewWidth > 0 ? `${data.previewWidth}×${data.previewHeight}` : '—'} ·{' '}
          {data.measuredFps.toFixed(0)} FPS
        </span>
        <span>Frame</span>
        <span className="text-white">
          {data.frameProcessMs.toFixed(1)} ms · drop {data.droppedFrames}
        </span>
        <span>Capture</span>
        <span className="text-white">
          {data.lastCaptureWidth > 0
            ? `${data.lastCaptureWidth}×${data.lastCaptureHeight} (${data.lastCaptureMethod})`
            : '—'}
        </span>
        <span>Zoom</span>
        <span className="text-white">
          {data.zoomValue.toFixed(2)}× ({data.zoomIsHardware ? 'HW' : 'Lens'})
        </span>
        <span>Focus</span>
        <span className="text-white">{data.focusMode}</span>
        <span>EIS</span>
        <span className="text-white">
          {data.eisStatus} · c={Math.round(data.eisConfidence * 100)}% · {data.eisCropScale.toFixed(2)}×
        </span>
        <span>Haze</span>
        <span className="text-white">
          {data.fogLabel} (conf {Math.round(data.fogConfidence * 100)}%)
        </span>
        <span>Motion</span>
        <span className={data.shakeWarning ? 'text-[#C5F86B]' : 'text-white'}>
          {Math.round(data.motionSpeed)} px/s{data.shakeWarning ? ' (shake)' : ''}
        </span>
        <span>Queue</span>
        <span className="text-white">{data.queueDepth} · {data.rvfcActive ? 'rVFC' : 'rAF'}</span>
        <span>Pipe</span>
        <span className="truncate text-white">{data.activePipeline}</span>
      </div>
    </aside>
  );
}
