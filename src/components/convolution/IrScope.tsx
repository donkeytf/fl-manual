import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { drawTrace } from '../ui/WaveformScope';
import { estimateRt60, irPeak } from '../../audio/convolution-core';

export interface IrScopeProps {
  ir: Float32Array;
  sampleRate: number;
  width?: number;
  height?: number;
  /** Show the measured RT60 (only meaningful for decaying tails). */
  showRt60?: boolean;
}

const COLOR = '#e5833a';

function formatSeconds(s: number): string {
  return s < 1
    ? `${(s * 1000).toFixed(s < 0.01 ? 2 : 0)} ms`
    : `${s.toFixed(2)} s`;
}

/** Waveform of an impulse response, scaled to fit (the IR's peak fills the height), with its length. */
export function IrScope(props: IrScopeProps): JSX.Element {
  const { ir, sampleRate } = props;
  const w = props.width ?? 560;
  const h = props.height ?? 120;
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const ctx = ref.current?.getContext?.('2d');
    if (!ctx) return; // no canvas (test DOM)
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(128,128,128,0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2 + 0.5);
    ctx.lineTo(w, h / 2 + 0.5);
    ctx.stroke();
    const peak = irPeak(ir);
    const scaled = new Float32Array(ir.length);
    if (peak > 0) for (let i = 0; i < ir.length; i++) scaled[i] = ir[i] / peak;
    drawTrace(ctx, scaled, w, h, COLOR);
  }, [ir, w, h]);

  const seconds = ir.length / sampleRate;
  const rt60 = props.showRt60 ? estimateRt60(ir, sampleRate) : NaN;
  return (
    <figure class="cv-scope">
      <canvas
        ref={ref}
        width={w}
        height={h}
        role="img"
        aria-label={`Impulse response, ${formatSeconds(seconds)} long, ${ir.length} samples`}
      />
      <figcaption>
        <span>Impulse response (scaled to fit). Time runs left to right.</span>{' '}
        <strong data-testid="ir-length">
          {formatSeconds(seconds)} ({ir.length.toLocaleString('en-US')} samples)
        </strong>
        {props.showRt60 && (
          // Kept in place (hidden) while there is no estimate, so the caption does not
          // re-wrap and move the controls below it while you drag.
          <span
            class="cv-rt60"
            data-testid={Number.isFinite(rt60) ? 'ir-rt60' : undefined}
            data-hidden={!Number.isFinite(rt60)}
            aria-hidden={!Number.isFinite(rt60)}
          >
            {' '}
            · measured RT60 about{' '}
            {Number.isFinite(rt60) ? rt60.toFixed(2) : '0.00'} s
          </span>
        )}
      </figcaption>
    </figure>
  );
}
