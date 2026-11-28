import type { JSX } from 'preact';
import { clamp } from './mapping';
import { sampleCurve } from './scales';
import './ui.css';

export interface TransferCurveProps {
  label: string;
  /** Pure input dB -> output dB function. */
  fn: (inDb: number) => number;
  minDb?: number;
  maxDb?: number;
  thresholdDb?: number;
  /** Current input level; draws a dot on the curve. */
  currentInDb?: number;
  size?: number;
  class?: string;
}

const PAD = 28;

/** SVG input-vs-output dB plot with 1:1 reference, optional threshold and level dot. */
export function TransferCurve(props: TransferCurveProps): JSX.Element {
  const lo = props.minDb ?? -60;
  const hi = props.maxDb ?? 0;
  const size = props.size ?? 280;
  const inner = size - PAD * 1.5;
  const x0 = PAD;
  const y0 = size - PAD; // bottom

  const px = (db: number) =>
    x0 + ((clamp(db, lo, hi) - lo) / (hi - lo)) * inner;
  const py = (db: number) =>
    y0 - ((clamp(db, lo, hi) - lo) / (hi - lo)) * inner;

  const pts = sampleCurve(props.fn, lo, hi, 121);
  const d = pts
    .map(
      (p, i) => `${i ? 'L' : 'M'}${px(p.x).toFixed(1)} ${py(p.y).toFixed(1)}`,
    )
    .join('');

  const grid: number[] = [];
  for (let g = Math.ceil(lo / 12) * 12; g <= hi; g += 12) grid.push(g);

  const dotOut =
    props.currentInDb !== undefined ? props.fn(props.currentInDb) : undefined;

  return (
    <figure class={`fl-ui fl-curve ${props.class ?? ''}`}>
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={size}
        height={size}
        role="img"
        aria-label={`${props.label}: input dB (horizontal) against output dB (vertical)`}
      >
        {grid.map((g) => (
          <g key={g} class="fl-grid">
            <line x1={px(g)} y1={y0} x2={px(g)} y2={y0 - inner} />
            <line x1={x0} y1={py(g)} x2={x0 + inner} y2={py(g)} />
            <text x={px(g)} y={y0 + 12} text-anchor="middle">
              {g}
            </text>
            <text x={x0 - 4} y={py(g) + 3} text-anchor="end">
              {g}
            </text>
          </g>
        ))}
        <line
          data-part="reference"
          class="fl-ref"
          x1={px(lo)}
          y1={py(lo)}
          x2={px(hi)}
          y2={py(hi)}
        />
        {props.thresholdDb !== undefined && (
          <line
            data-part="threshold"
            class="fl-threshold"
            x1={px(props.thresholdDb)}
            y1={y0}
            x2={px(props.thresholdDb)}
            y2={y0 - inner}
          />
        )}
        {d && <path data-part="curve" class="fl-curve-line" d={d} />}
        {props.currentInDb !== undefined &&
          dotOut !== undefined &&
          Number.isFinite(dotOut) && (
            <circle
              data-part="dot"
              class="fl-dot"
              cx={px(props.currentInDb)}
              cy={py(dotOut)}
              r="4"
            />
          )}
      </svg>
      <figcaption class="fl-legend">
        <span class="fl-key fl-key-curve" /> Curve{' '}
        <span class="fl-key fl-key-ref" /> 1:1
        {props.thresholdDb !== undefined && (
          <>
            {' '}
            <span class="fl-key fl-key-thr" /> Threshold
          </>
        )}
      </figcaption>
    </figure>
  );
}
