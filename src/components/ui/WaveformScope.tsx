import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import './ui.css';

export interface WaveformScopeProps {
  before: Float32Array;
  after: Float32Array;
  width?: number;
  height?: number;
  beforeLabel?: string;
  afterLabel?: string;
  class?: string;
}

const BEFORE = '#8a8fa3';
const AFTER = '#e5833a';

/** Min/max envelope per pixel column so long buffers stay cheap and peaks are not lost. */
export function drawTrace(
  ctx: CanvasRenderingContext2D,
  data: Float32Array,
  w: number,
  h: number,
  color: string,
): void {
  if (data.length === 0) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  const mid = h / 2;
  const amp = h / 2 - 2;
  for (let x = 0; x < w; x++) {
    const a = Math.floor((x / w) * data.length);
    const b = Math.max(a + 1, Math.floor(((x + 1) / w) * data.length));
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = a; i < b && i < data.length; i++) {
      const v = data[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    ctx.moveTo(x + 0.5, mid - Math.min(1, hi) * amp);
    ctx.lineTo(x + 0.5, mid - Math.max(-1, lo) * amp);
  }
  ctx.stroke();
}

/** Canvas with two overlaid traces (before / after) and a legend. */
export function WaveformScope(props: WaveformScopeProps): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = props.width ?? 480;
  const h = props.height ?? 140;
  const beforeLabel = props.beforeLabel ?? 'Before';
  const afterLabel = props.afterLabel ?? 'After';

  useEffect(() => {
    const ctx = ref.current?.getContext?.('2d');
    if (!ctx) return; // no canvas support (e.g. test DOM)
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(128,128,128,0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2 + 0.5);
    ctx.lineTo(w, h / 2 + 0.5);
    ctx.stroke();
    drawTrace(ctx, props.before, w, h, BEFORE);
    drawTrace(ctx, props.after, w, h, AFTER);
  }, [props.before, props.after, w, h]);

  return (
    <figure class={`fl-ui fl-scope ${props.class ?? ''}`}>
      <canvas
        ref={ref}
        width={w}
        height={h}
        role="img"
        aria-label={`Waveform: ${beforeLabel} and ${afterLabel} overlaid`}
      />
      <figcaption class="fl-legend">
        <span class="fl-key" style={{ background: BEFORE }} />{' '}
        <span>{beforeLabel}</span>{' '}
        <span class="fl-key" style={{ background: AFTER }} />{' '}
        <span>{afterLabel}</span>
      </figcaption>
    </figure>
  );
}
