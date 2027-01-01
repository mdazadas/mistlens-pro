import { useEffect, useId, useRef } from 'react';

interface RangeSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  formatValue?: (val: number) => string;
  onChange: (val: number) => void;
  compact?: boolean;
  disabled?: boolean;
  hideLabel?: boolean;
  id?: string;
}

export function RangeSlider({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue,
  unit = '',
  formatValue,
  onChange,
  compact = false,
  disabled = false,
  hideLabel = false,
  id,
}: RangeSliderProps) {
  const autoId = useId();
  const inputId = id || autoId;
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty('--attr-min', String(min));
    el.style.setProperty('--attr-max', String(max));
    el.style.setProperty('--control-value', String(value));
  }, [min, max, value]);

  const display = formatValue ? formatValue(value) : `${value}${unit}`;

  const handleReset = () => {
    if (disabled || defaultValue === undefined) return;
    onChange(defaultValue);
  };

  return (
    <div className={compact ? 'flex flex-col gap-0.5' : 'flex flex-col gap-1'}>
      {!hideLabel && (
        <div className="flex items-center justify-between text-xs leading-none">
          <label
            htmlFor={inputId}
            onDoubleClick={handleReset}
            className="cursor-pointer select-none font-medium text-[#A1A1AA]"
          >
            {label}
          </label>
          <span className="tabular-nums font-medium text-white">{display}</span>
        </div>
      )}
      <input
        ref={ref}
        id={inputId}
        type="range"
        className="mist-slider"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={display}
        onDoubleClick={handleReset}
        onChange={(e) => onChange(Number(e.target.value))}
        style={
          {
            '--attr-min': String(min),
            '--attr-max': String(max),
            '--control-value': String(value),
          } as React.CSSProperties
        }
      />
    </div>
  );
}
