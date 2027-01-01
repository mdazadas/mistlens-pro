import type { SceneMetrics } from '../types';

interface LiveHistogramProps {
  metrics: SceneMetrics;
}

function buildAreaPath(values: number[], w: number, h: number): string {
  if (values.length === 0) return '';
  const dx = w / Math.max(1, values.length - 1);
  let d = `M 0 ${h}`;
  for (let i = 0; i < values.length; i++) {
    const x = (i * dx).toFixed(1);
    const y = (h - values[i] * (h - 2)).toFixed(1);
    d += ` L ${x} ${y}`;
  }
  d += ` L ${w} ${h} Z`;
  return d;
}

export function LiveHistogram({ metrics }: LiveHistogramProps) {
  const w = 132;
  const h = 44;

  return (
    <div
      aria-label="Live RGB and luminance histogram"
      className="pointer-events-none rounded-lg border border-white/15 bg-black/65 p-1.5 backdrop-blur-md"
    >
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="block">
        <path d={buildAreaPath(metrics.histogramR, w, h)} fill="rgba(255,80,80,0.34)" />
        <path d={buildAreaPath(metrics.histogramG, w, h)} fill="rgba(120,240,120,0.30)" />
        <path d={buildAreaPath(metrics.histogramB, w, h)} fill="rgba(90,155,255,0.34)" />
        <path d={buildAreaPath(metrics.histogramL, w, h)} fill="rgba(255,255,255,0.28)" />
      </svg>
      <div className="mt-1 flex items-center justify-between text-[10px] leading-none tabular-nums text-[#A1A1AA]">
        <span>EV {((metrics.meanLuminance - 0.5) * 4).toFixed(1)}</span>
        <span
          className={
            metrics.fogLevel !== 'clear' && metrics.fogLevel !== 'uncertain' ? 'text-[#C5F86B]' : ''
          }
        >
          {metrics.fogLevel === 'clear'
            ? 'Clear'
            : metrics.fogLevel === 'uncertain'
              ? 'Uncertain'
              : metrics.fogLevel === 'heavy'
                ? 'Heavy Haze'
                : metrics.fogLevel === 'moderate'
                  ? 'Mod Haze'
                  : 'Light Haze'}
        </span>
      </div>
    </div>
  );
}
