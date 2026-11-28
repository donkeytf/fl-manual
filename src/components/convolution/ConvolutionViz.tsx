import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { convolveDirect } from '../../audio/convolution-core';
import './convolution.css';

/** Silent, visual-only demo of direct-form convolution on a handful of samples. */

export interface ConvolutionVizProps {
  /**
   * `impulse`: the input is a single click, so the output is the impulse response itself.
   * `copies`: edit the input samples and step through "every sample triggers a scaled copy of the IR".
   */
  mode: 'impulse' | 'copies';
}

const X_LEN = 8;
const CELL = 38;
const ROW_H = 84;
const DOMAIN = 2; // every plot shows -2..2 so the scales are directly comparable
const COPY_COLORS = [
  '#4f8fd6',
  '#5aa469',
  '#b07acc',
  '#d6b84f',
  '#d65f5f',
  '#4fb6b6',
];
const OUT_COLOR = '#e5833a';

const IR_PRESETS = {
  identity: { label: 'Single impulse', h: [1] },
  echo: { label: 'Echo (half volume, 3 samples later)', h: [1, 0, 0, 0.5] },
  smear: { label: 'Smear (decaying)', h: [1, 0.7, 0.4, 0.2] },
} as const;
type PresetId = keyof typeof IR_PRESETS;

const X_CYCLE = [0, 1, 0.5, -0.5];

const fmt = (v: number) =>
  (Math.round(v * 100) / 100).toString().replace('-', '−');

function Stems(props: {
  values: ArrayLike<number>;
  offset?: number;
  color: string;
  dim?: boolean;
}): JSX.Element {
  const mid = ROW_H / 2;
  const amp = mid - 6;
  const items: JSX.Element[] = [];
  const off = props.offset ?? 0;
  for (let i = 0; i < props.values.length; i++) {
    const v = props.values[i];
    if (v === 0) continue;
    const x = (off + i + 0.5) * CELL;
    const y = mid - (Math.max(-DOMAIN, Math.min(DOMAIN, v)) / DOMAIN) * amp;
    items.push(
      <g key={i} opacity={props.dim ? 0.75 : 1}>
        <line
          x1={x}
          y1={mid}
          x2={x}
          y2={y}
          stroke={props.color}
          stroke-width="3"
        />
        <circle cx={x} cy={y} r="4" fill={props.color} />
      </g>,
    );
  }
  return <>{items}</>;
}

function Plot(props: {
  title: string;
  description: string;
  columns: number;
  children: JSX.Element | JSX.Element[];
}): JSX.Element {
  const w = props.columns * CELL;
  const mid = ROW_H / 2;
  return (
    <figure class="cv-plot">
      <figcaption>{props.title}</figcaption>
      <svg
        viewBox={`0 0 ${w} ${ROW_H}`}
        width="100%"
        style={{ maxWidth: `${w}px` }}
        role="img"
        aria-label={`${props.title}: ${props.description}`}
      >
        <line x1="0" y1={mid} x2={w} y2={mid} stroke="rgba(128,128,128,0.5)" />
        {Array.from({ length: props.columns }, (_, i) => (
          <text
            key={i}
            x={(i + 0.5) * CELL}
            y={ROW_H - 2}
            text-anchor="middle"
            font-size="9"
            fill="currentColor"
            opacity="0.5"
          >
            {i}
          </text>
        ))}
        {props.children}
      </svg>
    </figure>
  );
}

export default function ConvolutionViz(
  props: ConvolutionVizProps,
): JSX.Element {
  const impulseMode = props.mode === 'impulse';
  const [x, setX] = useState<number[]>(
    impulseMode ? [1, 0, 0, 0, 0, 0, 0, 0] : [1, 0, 0.5, 0, 0, 0, 0, 0],
  );
  const [preset, setPreset] = useState<PresetId>(
    impulseMode ? 'smear' : 'echo',
  );
  const [step, setStep] = useState(X_LEN);

  const h = IR_PRESETS[preset].h;
  const columns = X_LEN + 4 - 1;
  const processed = impulseMode ? X_LEN : step;

  const active = useMemo(
    () => x.map((v, i) => (i < processed ? v : 0)),
    [x, processed],
  );
  const y = useMemo(() => convolveDirect(active, h), [active, h]);
  const copies = useMemo(
    () =>
      active
        .map((v, k) => ({ k, v }))
        .filter(({ v }) => v !== 0)
        .map(({ k, v }) => ({ k, v, values: Array.from(h, (hv) => hv * v) })),
    [active, h],
  );

  return (
    <div class="cv-viz">
      <div class="cv-row">
        <label>
          Impulse response{' '}
          <select
            value={preset}
            onChange={(e) => setPreset(e.currentTarget.value as PresetId)}
          >
            {(Object.keys(IR_PRESETS) as PresetId[]).map((id) => (
              <option key={id} value={id}>
                {IR_PRESETS[id].label}
              </option>
            ))}
          </select>
        </label>
        {!impulseMode && (
          <label>
            Samples processed{' '}
            <input
              type="range"
              min="0"
              max={X_LEN}
              step="1"
              value={step}
              aria-valuetext={`${step} of ${X_LEN} input samples`}
              onInput={(e) => setStep(Number(e.currentTarget.value))}
            />{' '}
            <output>
              {step} of {X_LEN}
            </output>
          </label>
        )}
      </div>

      {!impulseMode && (
        <div class="cv-row">
          <span>Input samples (click one to change it):</span>
          {x.map((v, i) => (
            <button
              key={i}
              type="button"
              aria-label={`x[${i}] = ${fmt(v)}. Click to change.`}
              onClick={() =>
                setX(
                  x.map((old, j) =>
                    j === i
                      ? X_CYCLE[(X_CYCLE.indexOf(old) + 1) % X_CYCLE.length]
                      : old,
                  ),
                )
              }
            >
              {fmt(v)}
            </button>
          ))}
        </div>
      )}

      <Plot
        title={impulseMode ? 'Input: one click' : 'Input x'}
        description={`samples ${active.map(fmt).join(', ')}`}
        columns={columns}
      >
        <Stems values={impulseMode ? x : active} color="#8a8fa3" />
      </Plot>

      <Plot
        title="Impulse response h"
        description={`samples ${Array.from(h).map(fmt).join(', ')}`}
        columns={columns}
      >
        <Stems values={h} color="#4f8fd6" />
      </Plot>

      {!impulseMode && (
        <Plot
          title="One copy of h per input sample, scaled by that sample"
          description={
            copies.length === 0
              ? 'no copies yet'
              : copies
                  .map((c) => `copy at ${c.k} scaled by ${fmt(c.v)}`)
                  .join('; ')
          }
          columns={columns}
        >
          {copies.map((c, n) => (
            <Stems
              key={c.k}
              values={c.values}
              offset={c.k}
              color={COPY_COLORS[n % COPY_COLORS.length]}
              dim
            />
          ))}
        </Plot>
      )}

      <Plot
        title={
          impulseMode
            ? 'Output y: the impulse response comes back'
            : 'Output y = all the copies added up'
        }
        description={`samples ${Array.from(y).map(fmt).join(', ')}`}
        columns={columns}
      >
        <Stems values={y} color={OUT_COLOR} />
      </Plot>

      <p class="cv-readout" data-testid="viz-readout">
        N = {X_LEN} input samples, M = {h.length} IR samples, so the output has{' '}
        {X_LEN} + {h.length} − 1 = {X_LEN + h.length - 1} samples. y = [
        {Array.from(y).map(fmt).join(', ')}]
      </p>
    </div>
  );
}
