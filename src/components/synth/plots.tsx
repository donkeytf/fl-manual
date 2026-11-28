import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import {
  basicShapesTable,
  centsToRatio,
  keytrackedCutoff,
  lfoValue,
  lowpassMagnitude,
  midiToHz,
  morphPartials,
  partialAmplitudes,
  pulseWidthTable,
  renderCycle,
  renderEnvelope,
  resonanceToQ,
  syncedRateHz,
  unisonSpread,
  waveformPartials,
  type AdsrParams,
  type Partials,
  type Wavetable,
} from '../../audio/synth-core';
import type { SynthParams, WavetableId } from '../../audio/synth-params';
import { noteName } from './keyboard-map';

const GREY = '#8a8fa3';
const ORANGE = '#e5833a';
const BLUE = '#4a90d9';
const GRID = 'rgba(128,128,128,0.35)';
const SR = 44100;

const tables = new Map<WavetableId, Wavetable>();
function table(id: WavetableId): Wavetable {
  let t = tables.get(id);
  if (!t) {
    t = id === 'pulse-width' ? pulseWidthTable(256, 16) : basicShapesTable(256);
    tables.set(id, t);
  }
  return t;
}

/** The partials the synth uses for these settings (before band-limiting for a pitch). */
export function partialsFor(p: SynthParams): Partials {
  return p.waveSource === 'basic'
    ? waveformPartials(p.waveform, p.harmonics)
    : morphPartials(table(p.wavetable).frames, p.wavetablePosition);
}

interface CanvasProps {
  label: string;
  width?: number;
  height?: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  deps: unknown[];
}

function PlotCanvas(props: CanvasProps): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = props.width ?? 480;
  const h = props.height ?? 140;
  useEffect(() => {
    const ctx = ref.current?.getContext?.('2d');
    if (!ctx) return; // no canvas (test DOM)
    ctx.clearRect(0, 0, w, h);
    props.draw(ctx, w, h);
  }, props.deps);
  return (
    <figure class="synth-plot">
      <canvas
        ref={ref}
        width={w}
        height={h}
        role="img"
        aria-label={props.label}
      />
      <figcaption>{props.label}</figcaption>
    </figure>
  );
}

function line(
  ctx: CanvasRenderingContext2D,
  pts: [number, number][],
  color: string,
  width = 1.5,
) {
  if (pts.length === 0) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
  ctx.stroke();
}

function hline(ctx: CanvasRenderingContext2D, y: number, w: number) {
  ctx.strokeStyle = GRID;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y + 0.5);
  ctx.lineTo(w, y + 0.5);
  ctx.stroke();
}

function text(
  ctx: CanvasRenderingContext2D,
  s: string,
  x: number,
  y: number,
  color = GREY,
) {
  ctx.fillStyle = color;
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(s, x, y);
}

/** Two cycles of the current waveform, scaled to its peak. */
export function WavePlot({ params }: { params: SynthParams }): JSX.Element {
  const partials = partialsFor(params);
  const key = JSON.stringify([
    params.waveSource,
    params.waveform,
    params.harmonics,
    params.wavetable,
    params.wavetablePosition,
  ]);
  return (
    <PlotCanvas
      label="Waveform: two cycles of the oscillator"
      deps={[key]}
      draw={(ctx, w, h) => {
        const cycle = renderCycle(partials, 512);
        let peak = 0;
        for (const v of cycle) peak = Math.max(peak, Math.abs(v));
        const scale = peak > 0 ? 1 / peak : 1;
        hline(ctx, h / 2, w);
        const pts: [number, number][] = [];
        for (let x = 0; x < w; x++) {
          const i = Math.floor(((x / w) * 2 * 512) % 512);
          pts.push([x, h / 2 - cycle[i] * scale * (h / 2 - 6)]);
        }
        line(ctx, pts, ORANGE);
      }}
    />
  );
}

/**
 * Harmonic spectrum for a reference note (log frequency, dB), with the low-pass response and the
 * filtered harmonics when `showFilter` is set. Static: no envelope or LFO movement.
 */
export function SpectrumPlot({
  params,
  showFilter,
  note = 45,
}: {
  params: SynthParams;
  showFilter: boolean;
  note?: number;
}): JSX.Element {
  const f0 =
    midiToHz(note + 12 * params.octave + params.semitones) *
    centsToRatio(params.fineCents);
  const cutoff = keytrackedCutoff(
    params.cutoffHz,
    params.keytrack,
    note + 12 * params.octave + params.semitones,
  );
  const q = resonanceToQ(params.resonance);
  const key = JSON.stringify([
    partialsFor(params).imag.length,
    params,
    showFilter,
    note,
  ]);
  return (
    <PlotCanvas
      label={`Harmonics of ${noteName(note)} (${f0.toFixed(1)} Hz)${showFilter ? ' and the low-pass filter response' : ''}`}
      height={160}
      deps={[key]}
      draw={(ctx, w, h) => {
        const minF = 20;
        const maxF = 20000;
        const xOf = (f: number) =>
          (Math.log(f / minF) / Math.log(maxF / minF)) * w;
        const minDb = -60;
        const maxDb = 24;
        const yOf = (db: number) =>
          h - ((Math.max(minDb, db) - minDb) / (maxDb - minDb)) * h;
        for (const db of [0, -24, -48]) {
          hline(ctx, yOf(db), w);
          text(ctx, `${db} dB`, 2, yOf(db) - 2);
        }
        for (const f of [100, 1000, 10000])
          text(ctx, f >= 1000 ? `${f / 1000}k` : `${f}`, xOf(f) + 2, h - 2);
        const amps = partialAmplitudes(partialsFor(params));
        let ref = 0;
        for (let k = 1; k < amps.length; k++) ref = Math.max(ref, amps[k]);
        if (ref === 0) return;
        for (let k = 1; k < amps.length; k++) {
          const f = k * f0;
          if (f >= SR / 2 || f > maxF) break;
          if (amps[k] === 0) continue;
          const db = 20 * Math.log10(amps[k] / ref);
          const x = xOf(f);
          ctx.fillStyle = showFilter ? GREY : ORANGE;
          ctx.fillRect(x - 1, yOf(db), 2, h - yOf(db));
          if (showFilter) {
            const post =
              db + 20 * Math.log10(lowpassMagnitude(f, cutoff, q, SR));
            ctx.fillStyle = ORANGE;
            ctx.fillRect(x - 1, yOf(post), 2, h - yOf(post));
          }
        }
        if (showFilter) {
          const pts: [number, number][] = [];
          for (let x = 0; x <= w; x += 2) {
            const f = minF * (maxF / minF) ** (x / w);
            pts.push([
              x,
              yOf(20 * Math.log10(lowpassMagnitude(f, cutoff, q, SR))),
            ]);
          }
          line(ctx, pts, BLUE, 2);
        }
      }}
    />
  );
}

/** Amp envelope (orange) and filter envelope (blue) for a key held 0.5 s past the decay. */
export function EnvelopePlot({
  amp,
  filter,
  filterAmountOct,
}: {
  amp: AdsrParams;
  filter?: AdsrParams;
  filterAmountOct?: number;
}): JSX.Element {
  const hold = 0.5;
  const longest = (e: AdsrParams) => e.attack + e.decay + hold + e.release;
  const total = Math.max(longest(amp), filter ? longest(filter) : 0, 0.05);
  return (
    <PlotCanvas
      label={`Envelopes: key held for ${(Math.max(amp.attack + amp.decay, filter ? filter.attack + filter.decay : 0) + hold).toFixed(2)} s, then released`}
      deps={[JSON.stringify([amp, filter, filterAmountOct])]}
      draw={(ctx, w, h) => {
        const draw = (e: AdsrParams, color: string, sign: number) => {
          const sr = w / total;
          const off = e.attack + e.decay + hold;
          const data = renderEnvelope(
            e,
            [
              { time: 0, gate: true },
              { time: off, gate: false },
            ],
            sr,
            w,
          );
          const pts: [number, number][] = [];
          data.forEach((v, x) => {
            const y = sign >= 0 ? h - 4 - v * (h - 12) : 4 + v * (h - 12);
            pts.push([x, y]);
          });
          line(ctx, pts, color);
        };
        hline(ctx, h - 4, w);
        draw(amp, ORANGE, 1);
        if (filter)
          draw(
            filter,
            BLUE,
            filterAmountOct === undefined || filterAmountOct >= 0 ? 1 : -1,
          );
        text(ctx, `${total.toFixed(2)} s`, w - 44, 12);
      }}
    />
  );
}

/** Two cycles of the LFO, with its period. */
export function LfoPlot({ params }: { params: SynthParams }): JSX.Element {
  const rate = params.lfoSync
    ? syncedRateHz(params.bpm, params.lfoDivision)
    : params.lfoRateHz;
  const periodMs = 1000 / rate;
  return (
    <PlotCanvas
      label={`LFO: ${params.lfoShape}, ${rate.toFixed(2)} Hz, one cycle = ${periodMs.toFixed(0)} ms`}
      deps={[params.lfoShape, rate]}
      draw={(ctx, w, h) => {
        hline(ctx, h / 2, w);
        const pts: [number, number][] = [];
        for (let x = 0; x <= w; x++) {
          pts.push([
            x,
            h / 2 - lfoValue(params.lfoShape, (x / w) * 2) * (h / 2 - 6),
          ]);
        }
        line(ctx, pts, ORANGE);
        text(ctx, `${(periodMs * 2).toFixed(0)} ms`, w - 52, 12);
      }}
    />
  );
}

/** Unison copies: pan left to right, detune up and down (±50 cents). */
export function UnisonPlot({ params }: { params: SynthParams }): JSX.Element {
  const voices = unisonSpread(
    params.unisonVoices,
    params.unisonDetuneCents,
    params.unisonWidth,
  );
  return (
    <PlotCanvas
      label={`Unison: ${voices.length} copies, detune ${voices.map((v) => `${v.cents >= 0 ? '+' : '−'}${Math.abs(v.cents).toFixed(1)}`).join(', ')} cents`}
      deps={[params.unisonVoices, params.unisonDetuneCents, params.unisonWidth]}
      draw={(ctx, w, h) => {
        hline(ctx, h / 2, w);
        ctx.strokeStyle = GRID;
        ctx.beginPath();
        ctx.moveTo(w / 2 + 0.5, 0);
        ctx.lineTo(w / 2 + 0.5, h);
        ctx.stroke();
        text(ctx, 'L', 4, h / 2 - 4);
        text(ctx, 'R', w - 10, h / 2 - 4);
        text(ctx, '+50 ct', w / 2 + 4, 12);
        text(ctx, '−50 ct', w / 2 + 4, h - 4);
        ctx.fillStyle = ORANGE;
        for (const v of voices) {
          const x = w / 2 + v.pan * (w / 2 - 12);
          const y = h / 2 - (v.cents / 50) * (h / 2 - 8);
          ctx.beginPath();
          ctx.arc(x, y, 5, 0, 2 * Math.PI);
          ctx.fill();
        }
      }}
    />
  );
}

/** Text readout: what frequency each held key plays. */
export function PitchReadout({
  params,
  notes,
}: {
  params: SynthParams;
  notes: number[];
}): JSX.Element {
  const shown = notes.length > 0 ? notes : [69];
  return (
    <div class="synth-pitch" aria-live="polite">
      {/* Always rendered (hidden while keys are held) and the list has a fixed height,
          so pressing keys never moves the keyboard. */}
      <p class="synth-pitch-hint" data-hidden={notes.length > 0}>
        Play a key. For example, A4 (MIDI 69):
      </p>
      <ul>
        {shown.map((n) => {
          const sounding = n + 12 * params.octave + params.semitones;
          const hz = midiToHz(sounding) * centsToRatio(params.fineCents);
          return (
            <li key={n}>
              Key {noteName(n)} → sounds as {noteName(sounding)}
              {params.fineCents !== 0 &&
                ` ${params.fineCents > 0 ? '+' : '−'}${Math.abs(params.fineCents).toFixed(0)} cents`}{' '}
              = <strong>{hz.toFixed(2)} Hz</strong> (MIDI {sounding})
            </li>
          );
        })}
      </ul>
    </div>
  );
}
