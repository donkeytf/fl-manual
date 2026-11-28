import { useEffect, useId, useRef } from 'preact/hooks';
import type { JSX } from 'preact';
import {
  formatValue,
  normToValue,
  snapToStep,
  stepValue,
  valueToNorm,
  clamp,
  type Scale,
  type ScaleKind,
  type UnitKind,
} from './mapping';

export interface ControlProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  /** Value-unit step for linear/dB scales (ignored for log). Default: range / 100. */
  step?: number;
  scale?: ScaleKind;
  unit?: UnitKind;
  /** Decimal places for the built-in formatter. */
  decimals?: number;
  /** Overrides the built-in unit formatter. */
  format?: (value: number) => string;
  /** Value restored by Enter or double-click (Enter = reset to default). Defaults to min. */
  defaultValue?: number;
  disabled?: boolean;
  class?: string;
}

const COARSE = 10;

/**
 * Shared keyboard / pointer behaviour for Knob and Slider.
 *
 * Keyboard: Arrow keys step (Shift = 10x), PageUp/PageDown step 10x, Home/End jump to min/max,
 * Enter resets to `defaultValue` (or min). Double-click also resets.
 */
export function useSliderControl(
  p: ControlProps,
  orientation: 'horizontal' | 'vertical' = 'horizontal',
) {
  const labelId = useId();
  const scale: Scale = { kind: p.scale ?? 'linear', min: p.min, max: p.max };
  const step = p.step ?? (p.max - p.min) / 100;
  const text = p.format
    ? p.format(p.value)
    : formatValue(p.unit ?? 'none', p.value, p.decimals);
  const norm = valueToNorm(scale, p.value);
  const drag = useRef<{
    y: number;
    x: number;
    norm: number;
    fine?: boolean;
  } | null>(null);

  const commit = (next: number) => {
    const v = clamp(next, p.min, p.max);
    if (v !== p.value) p.onChange(v);
  };

  /** Convert a normalized position to a (snapped) value. */
  const fromNorm = (n: number): number => {
    const raw = normToValue(scale, n);
    return scale.kind === 'log' ? raw : snapToStep(raw, p.min, step);
  };

  const onKeyDown = (e: JSX.TargetedKeyboardEvent<HTMLElement>) => {
    if (p.disabled) return;
    let next: number | null = null;
    const mult = e.shiftKey ? COARSE : 1;
    switch (e.key) {
      case 'ArrowUp':
      case 'ArrowRight':
        next = stepValue(scale, p.value, 1, step, mult);
        break;
      case 'ArrowDown':
      case 'ArrowLeft':
        next = stepValue(scale, p.value, -1, step, mult);
        break;
      case 'PageUp':
        next = stepValue(scale, p.value, 1, step, COARSE);
        break;
      case 'PageDown':
        next = stepValue(scale, p.value, -1, step, COARSE);
        break;
      case 'Home':
        next = p.min;
        break;
      case 'End':
        next = p.max;
        break;
      case 'Enter':
        next = p.defaultValue ?? p.min;
        break;
      default:
        return;
    }
    e.preventDefault();
    commit(next);
  };

  const reset = () => {
    if (!p.disabled) commit(p.defaultValue ?? p.min);
  };

  const capture = (e: JSX.TargetedPointerEvent<HTMLElement>) => {
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic or already-released pointer */
    }
  };

  const endDrag = () => {
    drag.current = null;
  };

  // Native listener: Preact's onDblClick relies on the DOM exposing `ondblclick`.
  const elRef = useRef<HTMLDivElement>(null);
  const resetRef = useRef(reset);
  resetRef.current = reset;
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const h = () => resetRef.current();
    el.addEventListener('dblclick', h);
    return () => el.removeEventListener('dblclick', h);
  }, []);

  const ariaProps = {
    ref: elRef,
    role: 'slider',
    tabIndex: p.disabled ? -1 : 0,
    'aria-labelledby': labelId,
    'aria-orientation': orientation,
    'aria-valuemin': p.min,
    'aria-valuemax': p.max,
    'aria-valuenow': p.value,
    'aria-valuetext': text,
    'aria-disabled': p.disabled ? true : undefined,
    onKeyDown,
  } as const;

  return {
    labelId,
    text,
    norm,
    scale,
    fromNorm,
    commit,
    ariaProps,
    drag,
    capture,
    endDrag,
  };
}
