import type { JSX } from 'preact';
import { clamp, formatValue } from './mapping';
import { dbToPosition } from './scales';
import './ui.css';

export interface GainReductionMeterProps {
  label: string;
  /** Gain reduction in dB, 0 or negative (e.g. -6 = 6 dB of reduction). */
  reductionDb: number;
  /** Deepest reduction shown; default -24. */
  rangeDb?: number;
  class?: string;
}

const TICKS = [0, -3, -6, -12, -18, -24];

/** Top-down gain-reduction bar: grows downward from 0 dB to the range floor. */
export function GainReductionMeter(
  props: GainReductionMeterProps,
): JSX.Element {
  const range = props.rangeDb ?? -24;
  const value = clamp(
    Number.isNaN(props.reductionDb) ? 0 : props.reductionDb,
    range,
    0,
  );
  const pos = dbToPosition(value, 0, range);

  return (
    <div class={`fl-ui fl-meter fl-gr ${props.class ?? ''}`}>
      <span class="fl-label">{props.label}</span>
      <div
        class="fl-meter-body"
        role="meter"
        aria-label={`${props.label} gain reduction`}
        aria-valuemin={range}
        aria-valuemax={0}
        aria-valuenow={value}
        aria-valuetext={formatValue('db', value)}
      >
        <div class="fl-gr-bar" style={{ height: `${pos * 100}%` }} />
        {TICKS.filter((t) => t >= range).map((t) => (
          <span
            key={t}
            class="fl-meter-tick fl-gr-tick"
            style={{ top: `${dbToPosition(t, 0, range) * 100}%` }}
            aria-hidden="true"
          >
            {t}
          </span>
        ))}
      </div>
      <output class="fl-value">{formatValue('db', value)}</output>
    </div>
  );
}
