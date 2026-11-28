/**
 * Small SVG plots for the compression lesson. Envelope and detector plots are offline
 * simulations that call the worklet's own maths (via model.ts); the level history is fed
 * from the live meters.
 */
import type { JSX } from 'preact';
import { useMemo } from 'preact/hooks';
import {
  type DemoSettings,
  bucketMin,
  formatDb,
  formatMs,
  levelSpreadDb,
  simulateDetection,
  simulateEnvelope,
} from './model';

const W = 480;
const H = 170;
const PAD_L = 34;
const PAD_R = 8;
const PAD_T = 10;
const PAD_B = 22;

interface Axis {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function scaler(a: Axis) {
  const iw = W - PAD_L - PAD_R;
  const ih = H - PAD_T - PAD_B;
  const clampY = (v: number) => Math.min(a.y1, Math.max(a.y0, v));
  return {
    x: (v: number) => PAD_L + ((v - a.x0) / (a.x1 - a.x0)) * iw,
    y: (v: number) => PAD_T + (1 - (clampY(v) - a.y0) / (a.y1 - a.y0)) * ih,
  };
}

function path(
  xs: readonly number[],
  ys: readonly number[],
  s: ReturnType<typeof scaler>,
) {
  let d = '';
  for (let i = 0; i < xs.length; i++)
    d += `${i ? 'L' : 'M'}${s.x(xs[i]).toFixed(1)} ${s.y(ys[i]).toFixed(1)}`;
  return d;
}

function Grid(props: {
  axis: Axis;
  yTicks: number[];
  xTicks: number[];
  xUnit: string;
}) {
  const s = scaler(props.axis);
  return (
    <g class="cmp-grid">
      {props.yTicks.map((t) => (
        <g key={`y${t}`}>
          <line x1={PAD_L} x2={W - PAD_R} y1={s.y(t)} y2={s.y(t)} />
          <text x={PAD_L - 4} y={s.y(t) + 3} text-anchor="end">
            {t}
          </text>
        </g>
      ))}
      {props.xTicks.map((t) => (
        <text key={`x${t}`} x={s.x(t)} y={H - 6} text-anchor="middle">
          {t}
          {props.xUnit}
        </text>
      ))}
    </g>
  );
}

function downsample(xs: number[], ys: number[], n: number) {
  const ysB = bucketMin(ys, n);
  if (ysB.length === ys.length) return { xs, ys };
  const xsB = ysB.map(
    (_, i) => xs[Math.floor(((i + 0.5) / ysB.length) * xs.length)],
  );
  return { xs: xsB, ys: ysB };
}

/** Gain reduction over time for a burst 20 dB over the threshold (attack / release). */
export function EnvelopePlot(props: { settings: DemoSettings }): JSX.Element {
  const { attackMs, releaseMs, thresholdDb, ratio, kneeDb } = props.settings;
  const sim = useMemo(
    () => simulateEnvelope(props.settings),
    [attackMs, releaseMs, thresholdDb, ratio, kneeDb],
  );
  const total = sim.tMs[sim.tMs.length - 1];
  const axis: Axis = { x0: 0, x1: total, y0: -24, y1: 0 };
  const s = scaler(axis);
  const gr = downsample(sim.tMs, sim.grDb, 360);
  const target = downsample(sim.tMs, sim.targetDb, 360);
  const ticks: number[] = [];
  for (let t = 0; t <= total; t += 100) ticks.push(t);
  return (
    <figure class="cmp-plot">
      <figcaption>
        Gain reduction (dB) over time for a test burst 20 dB over the threshold
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Simulated gain reduction: attack ${formatMs(attackMs)}, release ${formatMs(releaseMs)}`}
      >
        <rect
          class="cmp-burst"
          x={s.x(sim.burstStartMs)}
          y={PAD_T}
          width={s.x(sim.burstEndMs) - s.x(sim.burstStartMs)}
          height={H - PAD_T - PAD_B}
        />
        <Grid
          axis={axis}
          yTicks={[0, -6, -12, -18, -24]}
          xTicks={ticks}
          xUnit=""
        />
        <path class="cmp-target" d={path(target.xs, target.ys, s)} />
        <path class="cmp-trace" d={path(gr.xs, gr.ys, s)} />
      </svg>
      <p class="cmp-legend">
        <span class="cmp-key cmp-key-burst" /> loud burst{' '}
        <span class="cmp-key cmp-key-target" /> what the curve asks for{' '}
        <span class="cmp-key cmp-key-trace" /> what you get (ms on the axis)
      </p>
    </figure>
  );
}

/** Peak versus RMS detection on a synthetic hit followed by a sustained tone. */
export function DetectorPlot(props: { settings: DemoSettings }): JSX.Element {
  const st = props.settings;
  const sim = useMemo(
    () => simulateDetection(st),
    [st.attackMs, st.releaseMs, st.thresholdDb, st.ratio, st.kneeDb, st.rmsMs],
  );
  const total = sim.tMs[sim.tMs.length - 1];
  const axis: Axis = { x0: 0, x1: total, y0: -24, y1: 0 };
  const s = scaler(axis);
  const peak = downsample(sim.tMs, sim.peakGrDb, 360);
  const rms = downsample(sim.tMs, sim.rmsGrDb, 360);
  const ticks = [0, 50, 100, 150, 200, 250, 300].filter((t) => t <= total);
  const peakActive = st.detection === 'peak';
  // waveform strip at the top of the plot area, for orientation
  const waveY = (v: number) => PAD_T + 14 - v * 14;
  const wave = downsample(
    sim.tMs,
    sim.signal.map((v) => -Math.abs(v)),
    360,
  );
  return (
    <figure class="cmp-plot">
      <figcaption>
        Gain reduction (dB) for a drum-like hit, then a steady tone: peak versus
        RMS detection
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Simulated gain reduction with peak and RMS detection, RMS window ${formatMs(st.rmsMs)}`}
      >
        <Grid
          axis={axis}
          yTicks={[0, -6, -12, -18, -24]}
          xTicks={ticks}
          xUnit=""
        />
        <path
          class="cmp-wave"
          d={wave.xs
            .map(
              (x, i) =>
                `M${s.x(x).toFixed(1)} ${waveY(-wave.ys[i]).toFixed(1)}L${s.x(x).toFixed(1)} ${waveY(wave.ys[i]).toFixed(1)}`,
            )
            .join('')}
        />
        <path
          class={peakActive ? 'cmp-trace' : 'cmp-trace-dim'}
          d={path(peak.xs, peak.ys, s)}
        />
        <path
          class={peakActive ? 'cmp-trace-alt-dim' : 'cmp-trace-alt'}
          d={path(rms.xs, rms.ys, s)}
        />
      </svg>
      <p class="cmp-legend">
        <span class="cmp-key cmp-key-trace" /> peak detection{' '}
        <span class="cmp-key cmp-key-alt" /> RMS detection ({formatMs(st.rmsMs)}
        ) — thicker line = the mode you picked
      </p>
    </figure>
  );
}

export interface HistoryPoint {
  inDb: number;
  outDb: number;
}

/** Rolling short-term peak level before and after the compressor, with the spread. */
export function LevelHistory(props: {
  points: HistoryPoint[];
  seconds: number;
}): JSX.Element {
  const axis: Axis = {
    x0: 0,
    x1: Math.max(1, props.points.length - 1),
    y0: -60,
    y1: 0,
  };
  const s = scaler(axis);
  const xs = props.points.map((_, i) => i);
  const ins = props.points.map((p) => p.inDb);
  const outs = props.points.map((p) => p.outDb);
  const spreadIn = levelSpreadDb(ins);
  const spreadOut = levelSpreadDb(outs);
  return (
    <figure class="cmp-plot">
      <figcaption>
        Level over the last {props.seconds} seconds (dBFS)
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Level history before and after compression"
      >
        <Grid
          axis={axis}
          yTicks={[0, -12, -24, -36, -48, -60]}
          xTicks={[]}
          xUnit=""
        />
        {xs.length > 1 && <path class="cmp-before" d={path(xs, ins, s)} />}
        {xs.length > 1 && <path class="cmp-trace" d={path(xs, outs, s)} />}
      </svg>
      <p class="cmp-legend">
        <span class="cmp-key cmp-key-before" /> before{' '}
        <span class="cmp-key cmp-key-trace" /> after.{' '}
        <span data-testid="spread">
          Level spread: {formatDb(spreadIn, 0)} before, {formatDb(spreadOut, 0)}{' '}
          after
        </span>
      </p>
    </figure>
  );
}
