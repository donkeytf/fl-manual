import type { JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { tapIndexFromPointer } from '../../audio/convolution-core';
import { DRAWN_SPAN_S, DRAWN_TAP_COUNT } from '../../audio/convolution-presets';

export interface TapEditorProps {
  taps: number[];
  onChange: (taps: number[]) => void;
  width?: number;
  height?: number;
}

/** Starting pattern for the drawing demo: the direct sound and three fading echoes. */
export const THREE_ECHOES = (() => {
  const t = new Array<number>(DRAWN_TAP_COUNT).fill(0);
  t[0] = 1;
  t[10] = 0.6;
  t[20] = 0.36;
  t[30] = 0.22;
  return t;
})();

const DECAYING_CLUSTER = (() => {
  const t = new Array<number>(DRAWN_TAP_COUNT).fill(0);
  for (let i = 0; i < 16; i++) t[i] = (i % 2 === 0 ? 1 : -1) * 0.9 ** i * 0.9;
  return t;
})();

/** "Draw your own IR": click or drag to set the height of each of the taps; every tap is one echo. */
export function TapEditor(props: TapEditorProps): JSX.Element {
  const w = props.width ?? 560;
  const h = props.height ?? 130;
  const ref = useRef<HTMLCanvasElement>(null);
  const dragging = useRef(false);
  const taps =
    props.taps.length === DRAWN_TAP_COUNT
      ? props.taps
      : new Array<number>(DRAWN_TAP_COUNT).fill(0);

  useEffect(() => {
    const ctx = ref.current?.getContext?.('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(128,128,128,0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2 + 0.5);
    ctx.lineTo(w, h / 2 + 0.5);
    ctx.stroke();
    ctx.strokeStyle = '#e5833a';
    ctx.fillStyle = '#e5833a';
    ctx.lineWidth = 2;
    const col = w / DRAWN_TAP_COUNT;
    taps.forEach((v, i) => {
      const x = (i + 0.5) * col;
      const y = h / 2 - v * (h / 2 - 3);
      ctx.beginPath();
      ctx.moveTo(x, h / 2);
      ctx.lineTo(x, y);
      ctx.stroke();
      if (v !== 0) {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }, [taps, w, h]);

  const apply = (e: JSX.TargetedPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const { index, value } = tapIndexFromPointer(
      e.clientX - r.left,
      e.clientY - r.top,
      r.width,
      r.height,
      DRAWN_TAP_COUNT,
    );
    const snapped = Math.abs(value) < 0.06 ? 0 : value; // near the centre line = no tap
    const next = taps.slice();
    next[index] = snapped;
    props.onChange(next);
  };

  return (
    <div class="cv-taps">
      <canvas
        ref={ref}
        width={w}
        height={h}
        class="cv-taps-canvas"
        role="img"
        aria-label={`Drawing area: ${DRAWN_TAP_COUNT} taps over ${DRAWN_SPAN_S * 1000} milliseconds. Drag to set tap heights; the buttons below load ready-made patterns.`}
        onPointerDown={(e) => {
          dragging.current = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          apply(e);
        }}
        onPointerMove={(e) => {
          if (dragging.current) apply(e);
        }}
        onPointerUp={() => {
          dragging.current = false;
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
      />
      <div class="cv-row">
        <span>
          Each spike is one copy of the sound, {DRAWN_SPAN_S * 1000} ms across.
          Height is volume, below the line flips the sound upside down.
        </span>
      </div>
      <div class="cv-row">
        <button
          type="button"
          onClick={() => props.onChange(THREE_ECHOES.slice())}
        >
          Three echoes
        </button>
        <button
          type="button"
          onClick={() => props.onChange(DECAYING_CLUSTER.slice())}
        >
          Decaying flutter
        </button>
        <button
          type="button"
          onClick={() => props.onChange(new Array(DRAWN_TAP_COUNT).fill(0))}
        >
          Clear
        </button>
      </div>
    </div>
  );
}
