import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { logFrequencies } from '../../audio/eq-core';
import { formatValue } from '../ui/mapping';
import {
  FREQ_GRID,
  FREQ_MAX,
  FREQ_MIN,
  curvePath,
  dbToY,
  freqToX,
  spectrumPath,
  xToFreq,
  yToDb,
} from './plot-scale';
import './eq.css';

export interface PlotHandle {
  id: string;
  label: string;
  frequency: number;
  gainDb: number;
  /** false: the handle only moves left/right (filters without a gain). */
  hasGain: boolean;
}

export interface SpectrumLine {
  bins: Float32Array;
  sampleRate: number;
  fftSize: number;
  className: string;
}

export interface PlotRegion {
  from: number;
  to: number;
  label: string;
}

export interface ResponsePlotProps {
  label: string;
  /** Main (combined) curve in dB for the given frequencies. */
  curve: (freqs: Float32Array) => Float32Array;
  /** Optional dashed reference curve (e.g. the static setting of a dynamic band). */
  ghost?: (freqs: Float32Array) => Float32Array;
  /** Optional faint per-band curves. */
  bandCurves?: { id: string; fn: (freqs: Float32Array) => Float32Array }[];
  /** Analyser lines, polled every frame while `live`. */
  spectra?: () => SpectrumLine[];
  /** Re-render every animation frame (analyser running or a dynamic band moving). */
  live?: boolean;
  /** Plot range: +-range dB. Default 24. */
  range?: number;
  regions?: PlotRegion[];
  handles?: PlotHandle[];
  selected?: string | null;
  onSelect?: (id: string) => void;
  onDrag?: (id: string, frequency: number, gainDb: number) => void;
  /** Q change requests from the wheel or +/- keys: factor > 1 = narrower. */
  onQ?: (id: string, factor: number) => void;
  /** Double-click on empty plot space. */
  onAdd?: (frequency: number) => void;
  onRemove?: (id: string) => void;
  /** Version number: bump to redraw when inputs change outside the props. */
  version?: unknown;
}

const W = 640;
const H = 240;
const PAD_L = 34;
const PAD_B = 18;
const PW = W - PAD_L - 6;
const PH = H - PAD_B - 6;
const N_POINTS = 240;
const SEMITONE = 2 ** (1 / 12);

export function ResponsePlot(props: ResponsePlotProps): JSX.Element {
  const range = props.range ?? 24;
  const freqs = useMemo(() => logFrequencies(N_POINTS, FREQ_MIN, FREQ_MAX), []);
  const svg = useRef<SVGSVGElement>(null);
  const dragging = useRef<string | null>(null);
  const [, setFrame] = useState(0);

  useEffect(() => {
    if (!props.live) return;
    let id = 0;
    let last = 0;
    const tick = (now: number) => {
      if (now - last > 33) {
        last = now;
        setFrame((f) => f + 1);
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [props.live]);

  const x = (f: number) => PAD_L + freqToX(f, PW);
  const y = (db: number) => 6 + dbToY(db, PH, range);

  function toValues(e: PointerEvent | MouseEvent) {
    const r = svg.current?.getBoundingClientRect();
    if (!r || r.width === 0) return null;
    const vx = ((e.clientX - r.left) * W) / r.width - PAD_L;
    const vy = ((e.clientY - r.top) * H) / r.height - 6;
    return {
      frequency: xToFreq(Math.min(PW, Math.max(0, vx)), PW),
      gainDb: yToDb(vy, PH, range),
    };
  }

  const onPointerMove = (e: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    const id = dragging.current;
    if (!id || !props.onDrag) return;
    const v = toValues(e);
    const h = props.handles?.find((hh) => hh.id === id);
    if (v && h) props.onDrag(id, v.frequency, h.hasGain ? v.gainDb : h.gainDb);
  };
  const endDrag = () => {
    dragging.current = null;
  };

  const onKey =
    (h: PlotHandle) => (e: JSX.TargetedKeyboardEvent<SVGElement>) => {
      const coarse = e.shiftKey;
      let f = h.frequency;
      let g = h.gainDb;
      switch (e.key) {
        case 'ArrowRight':
          f *= coarse ? SEMITONE ** 4 : SEMITONE;
          break;
        case 'ArrowLeft':
          f /= coarse ? SEMITONE ** 4 : SEMITONE;
          break;
        case 'ArrowUp':
          if (!h.hasGain) return;
          g += coarse ? 3 : 0.5;
          break;
        case 'ArrowDown':
          if (!h.hasGain) return;
          g -= coarse ? 3 : 0.5;
          break;
        case '+':
        case '=':
        case 'PageUp':
          props.onQ?.(h.id, 1.2);
          e.preventDefault();
          return;
        case '-':
        case 'PageDown':
          props.onQ?.(h.id, 1 / 1.2);
          e.preventDefault();
          return;
        case 'Delete':
        case 'Backspace':
          props.onRemove?.(h.id);
          e.preventDefault();
          return;
        default:
          return;
      }
      e.preventDefault();
      props.onDrag?.(h.id, f, g);
    };

  const main = props.curve(freqs);
  const spectra = props.spectra?.() ?? [];
  const interactive = !!props.onDrag;

  return (
    <div class="eq-plot">
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label={props.label}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDblClick={(e) => {
          if (!props.onAdd || (e.target as Element).closest('.eq-handle'))
            return;
          const v = toValues(e);
          if (v) props.onAdd(v.frequency);
        }}
      >
        <rect class="eq-plot-bg" x={PAD_L} y={6} width={PW} height={PH} />
        {props.regions?.map((r, i) => (
          <g key={r.label} class={`eq-region eq-region-${i % 2}`}>
            <rect x={x(r.from)} y={6} width={x(r.to) - x(r.from)} height={PH} />
            <text x={(x(r.from) + x(r.to)) / 2} y={18} text-anchor="middle">
              {r.label}
            </text>
          </g>
        ))}
        <g class="eq-grid" aria-hidden="true">
          {FREQ_GRID.map((f) => (
            <g key={f}>
              <line x1={x(f)} x2={x(f)} y1={6} y2={6 + PH} />
              <text x={x(f)} y={H - 4} text-anchor="middle">
                {f >= 1000 ? `${f / 1000}k` : f}
              </text>
            </g>
          ))}
          {[-range, -range / 2, 0, range / 2, range].map((db) => (
            <g key={db}>
              <line
                x1={PAD_L}
                x2={PAD_L + PW}
                y1={y(db)}
                y2={y(db)}
                class={db === 0 ? 'eq-zero' : undefined}
              />
              <text x={PAD_L - 4} y={y(db) + 3} text-anchor="end">
                {db > 0 ? `+${db}` : db}
              </text>
            </g>
          ))}
        </g>
        {spectra.map((s, i) => (
          <path
            key={i}
            class={`eq-spectrum ${s.className}`}
            transform={`translate(${PAD_L} 6)`}
            d={spectrumPath(s.bins, s.sampleRate, s.fftSize, PW, PH)}
          />
        ))}
        {props.bandCurves?.map((b) => (
          <path
            key={b.id}
            class={`eq-band-curve${props.selected === b.id ? ' is-selected' : ''}`}
            transform={`translate(${PAD_L} 6)`}
            d={curvePath(freqs, b.fn(freqs), PW, PH, range)}
          />
        ))}
        {props.ghost && (
          <path
            class="eq-ghost"
            transform={`translate(${PAD_L} 6)`}
            d={curvePath(freqs, props.ghost(freqs), PW, PH, range)}
          />
        )}
        <path
          class="eq-curve"
          transform={`translate(${PAD_L} 6)`}
          d={curvePath(freqs, main, PW, PH, range)}
        />
        {props.handles?.map((h, i) => (
          <g
            key={h.id}
            class={`eq-handle${props.selected === h.id ? ' is-selected' : ''}`}
            tabIndex={interactive ? 0 : -1}
            role={interactive ? 'button' : undefined}
            aria-label={`${h.label}: ${formatValue('hz', h.frequency)}${h.hasGain ? `, ${formatValue('db', h.gainDb)}` : ''}. Arrows move it, plus and minus change Q${props.onRemove ? ', Delete removes it' : ''}.`}
            onKeyDown={interactive ? onKey(h) : undefined}
            onFocus={() => props.onSelect?.(h.id)}
            onPointerDown={(e) => {
              if (!interactive) return;
              e.preventDefault();
              props.onSelect?.(h.id);
              dragging.current = h.id;
              svg.current?.setPointerCapture?.(e.pointerId);
            }}
            onWheel={(e) => {
              if (!props.onQ) return;
              e.preventDefault();
              props.onQ(h.id, e.deltaY < 0 ? 1.1 : 1 / 1.1);
            }}
          >
            <circle
              cx={x(h.frequency)}
              cy={y(h.hasGain ? h.gainDb : 0)}
              r={9}
            />
            <text
              x={x(h.frequency)}
              y={y(h.hasGain ? h.gainDb : 0) + 4}
              text-anchor="middle"
              aria-hidden="true"
            >
              {i + 1}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
