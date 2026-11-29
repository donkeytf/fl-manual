/**
 * SVG plots for the multiband lesson. Both keep a fixed size and a fixed legend, so a
 * changing value never moves the layout.
 *
 * - BandResponsePlot: each band's response (bands-core maths, exactly what the splitter
 *   does) shifted by its makeup and live gain reduction, plus the summed output. With no
 *   compression and every band on, the sum is a flat line at 0 dB.
 * - GrHistory: gain reduction per band over the last few seconds, from the live meters.
 */
import type { JSX } from 'preact';
import { useMemo } from 'preact/hooks';
import {
  BAND_NAMES,
  type MbSettings,
  bandCurveDb,
  bandCurves,
  maskGains,
  summedCurveDb,
} from './model';

const W = 480;
const H = 180;
const PAD_L = 34;
const PAD_R = 8;
const PAD_T = 10;
const PAD_B = 22;
const IW = W - PAD_L - PAD_R;
const IH = H - PAD_T - PAD_B;

const BAND_CLASS = ['mb-band-low', 'mb-band-mid', 'mb-band-high'] as const;

function yScale(y0: number, y1: number) {
  return (v: number) => {
    const c = Math.min(y1, Math.max(y0, v));
    return PAD_T + (1 - (c - y0) / (y1 - y0)) * IH;
  };
}

function polyline(xs: readonly number[], ys: readonly number[]): string {
  let d = '';
  for (let i = 0; i < xs.length; i++)
    d += `${i ? 'L' : 'M'}${xs[i].toFixed(1)} ${ys[i].toFixed(1)}`;
  return d;
}

function GridY(props: { ticks: number[]; y: (v: number) => number }) {
  return (
    <g class="cmp-grid">
      {props.ticks.map((t) => (
        <g key={t}>
          <line x1={PAD_L} x2={W - PAD_R} y1={props.y(t)} y2={props.y(t)} />
          <text x={PAD_L - 4} y={props.y(t) + 3} text-anchor="end">
            {t}
          </text>
        </g>
      ))}
    </g>
  );
}

const FREQ_TICKS: [number, string][] = [
  [50, '50'],
  [100, '100'],
  [200, '200'],
  [500, '500'],
  [1000, '1k'],
  [2000, '2k'],
  [5000, '5k'],
  [10000, '10k'],
];

const fx = (f: number) =>
  PAD_L + (Math.log(f / 20) / Math.log(20000 / 20)) * IW;

export interface BandResponsePlotProps {
  settings: MbSettings;
  /** Live gain reduction per band, dB (<= 0); zeros when idle. */
  bandGrDb: readonly number[];
  /** Live gain reduction of the single compressor, dB (<= 0). */
  singleGrDb: number;
}

/** Band responses with live gain, plus the summed output (what you hear as B). */
export function BandResponsePlot(props: BandResponsePlotProps): JSX.Element {
  const s = props.settings;
  const curves = useMemo(
    () => bandCurves(s.crossovers),
    [s.crossovers[0], s.crossovers[1]],
  );
  const y = yScale(-36, 12);
  const xs = curves.freqs.map(fx);
  const single = s.mode === 'single';
  const masks = single ? [1, 1, 1] : maskGains(s);
  const gains = single
    ? [0, 1, 2].map(() => s.single.makeupDb + props.singleGrDb)
    : s.bands.map((b, k) => b.makeupDb + (props.bandGrDb[k] ?? 0));
  const sum = summedCurveDb(curves, gains, masks);
  return (
    <figure class="cmp-plot mb-plot">
      <figcaption>
        Frequency response (dB): each band with its makeup and live gain
        reduction, and the sum you hear
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Band responses and their sum"
      >
        <GridY ticks={[12, 0, -12, -24, -36]} y={y} />
        <g class="cmp-grid">
          {FREQ_TICKS.map(([f, t]) => (
            <text key={f} x={fx(f)} y={H - 6} text-anchor="middle">
              {t}
            </text>
          ))}
        </g>
        {[0, 1].map((i) => (
          <line
            key={i}
            class="mb-xo"
            x1={fx(s.crossovers[i])}
            x2={fx(s.crossovers[i])}
            y1={PAD_T}
            y2={H - PAD_B}
          />
        ))}
        {[0, 1, 2].map((k) => (
          <path
            key={k}
            class={`mb-curve ${BAND_CLASS[k]}`}
            data-off={single || masks[k] === 0}
            d={polyline(xs, bandCurveDb(curves, k, gains[k]).map(y))}
          />
        ))}
        <path class="mb-sum" d={polyline(xs, sum.map(y))} />
      </svg>
      <p class="cmp-legend">
        {[0, 1, 2].map((k) => (
          <span key={k}>
            <span class={`cmp-key mb-key ${BAND_CLASS[k]}`} />{' '}
            {BAND_NAMES[k].toLowerCase()}{' '}
          </span>
        ))}
        <span class="cmp-key mb-key-sum" /> sum (dashed lines: crossovers;
        faded: band not heard)
      </p>
    </figure>
  );
}

export interface GrPoint {
  /** Gain reduction per band, dB (<= 0). In single mode all three are the single GR. */
  bands: number[];
}

/** Gain reduction per band over the last `seconds` seconds. */
export function GrHistory(props: {
  points: GrPoint[];
  seconds: number;
}): JSX.Element {
  const y = yScale(-24, 0);
  const n = Math.max(2, props.points.length);
  const x = (i: number) => PAD_L + (i / (n - 1)) * IW;
  const xs = props.points.map((_, i) => x(i));
  return (
    <figure class="cmp-plot mb-plot">
      <figcaption>
        Gain reduction per band over the last {props.seconds} seconds (dB)
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Gain reduction history per band"
      >
        <GridY ticks={[0, -6, -12, -18, -24]} y={y} />
        {props.points.length > 1 &&
          [0, 1, 2].map((k) => (
            <path
              key={k}
              class={`mb-curve ${BAND_CLASS[k]}`}
              d={polyline(
                xs,
                props.points.map((p) => y(p.bands[k] ?? 0)),
              )}
            />
          ))}
      </svg>
      <p class="cmp-legend">
        {[0, 1, 2].map((k) => (
          <span key={k}>
            <span class={`cmp-key mb-key ${BAND_CLASS[k]}`} />{' '}
            {BAND_NAMES[k].toLowerCase()}{' '}
          </span>
        ))}
        (with one compressor, all three lines are the same line)
      </p>
    </figure>
  );
}
