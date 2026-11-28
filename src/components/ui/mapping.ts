/** Pure value <-> normalized mappings and unit formatting for Knob / Slider. */

export type ScaleKind = 'linear' | 'log' | 'db';
export interface Scale {
  kind: ScaleKind;
  min: number;
  max: number;
}
export type UnitKind = 'db' | 'hz' | 'ratio' | 'ms' | 'pct' | 'none';

export const MINUS = '−';
export const INFINITY = '∞';

export function clamp(v: number, lo: number, hi: number): number {
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  return Math.min(b, Math.max(a, v));
}

function decimalsOf(step: number): number {
  const s = String(step);
  if (s.includes('e-')) return Number(s.split('e-')[1]);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

/** Snap v to the nearest multiple of step counted from min, trimming float noise. */
export function snapToStep(v: number, min: number, step: number): number {
  if (!(step > 0)) return v;
  const snapped = min + Math.round((v - min) / step) * step;
  return Number(
    snapped.toFixed(Math.min(12, decimalsOf(step) + decimalsOf(min))),
  );
}

function assertScale(s: Scale): void {
  if (s.kind === 'log' && !(s.min > 0 && s.max > 0)) {
    throw new RangeError('log scale requires min > 0 and max > 0');
  }
}

/** Value -> position in [0, 1]. */
export function valueToNorm(s: Scale, v: number): number {
  assertScale(s);
  const x = clamp(v, s.min, s.max);
  if (s.max === s.min) return 0;
  if (s.kind === 'log') {
    return Math.log(x / s.min) / Math.log(s.max / s.min);
  }
  return (x - s.min) / (s.max - s.min);
}

/** Position in [0, 1] -> value. */
export function normToValue(s: Scale, n: number): number {
  assertScale(s);
  const t = clamp(n, 0, 1);
  if (s.kind === 'log') {
    return s.min * Math.pow(s.max / s.min, t);
  }
  return s.min + t * (s.max - s.min);
}

/**
 * One keyboard increment. Linear/dB scales move by `step` value units; log
 * scales move 1% of the normalized range per step (step is ignored there).
 */
export function stepValue(
  s: Scale,
  v: number,
  direction: 1 | -1 | number,
  step: number,
  multiplier = 1,
): number {
  const dir = Math.sign(direction) * Math.max(1, Math.abs(direction));
  if (s.kind === 'log') {
    return normToValue(s, valueToNorm(s, v) + dir * 0.01 * multiplier);
  }
  const next = clamp(v + dir * step * multiplier, s.min, s.max);
  return step > 0 ? clamp(snapToStep(next, s.min, step), s.min, s.max) : next;
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  return gain <= 0 ? -Infinity : 20 * Math.log10(gain);
}

/** Fixed decimals, with the true minus sign. */
function fixed(v: number, decimals: number): string {
  const s = Math.abs(v).toFixed(decimals);
  return v < 0 && Number(s) !== 0 ? MINUS + s : s;
}

/** Up to `max` decimals, trailing zeros trimmed. */
function trimmed(v: number, max: number): string {
  return fixed(v, max)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
}

export function formatValue(
  unit: UnitKind,
  v: number,
  decimals?: number,
): string {
  switch (unit) {
    case 'db':
      if (v === -Infinity) return `${MINUS}${INFINITY} dB`;
      return `${fixed(v, decimals ?? 1)} dB`;
    case 'hz':
      return Math.abs(v) >= 1000
        ? `${trimmed(v / 1000, decimals ?? 1)} kHz`
        : `${trimmed(v, decimals ?? 1)} Hz`;
    case 'ratio':
      return v === Infinity
        ? `${INFINITY}:1`
        : `${trimmed(v, decimals ?? 1)}:1`;
    case 'ms':
      return Math.abs(v) >= 1000
        ? `${trimmed(v / 1000, decimals ?? 2)} s`
        : `${trimmed(v, decimals ?? 1)} ms`;
    case 'pct':
      return `${trimmed(v * 100, decimals ?? 0)}%`;
    default:
      return trimmed(v, decimals ?? 2);
  }
}
