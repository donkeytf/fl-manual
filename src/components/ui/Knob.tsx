import type { JSX } from 'preact';
import { useSliderControl, type ControlProps } from './useSliderControl';
import { clamp } from './mapping';
import './ui.css';

/** Pixels of vertical drag for the full range (Shift = 5x finer). */
const DRAG_PX = 200;
const SWEEP = 270; // degrees
const START = 135; // degrees, measured clockwise from 12 o'clock... (bottom-left)

function polar(cx: number, cy: number, r: number, deg: number) {
  const a = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

function arc(
  cx: number,
  cy: number,
  r: number,
  from: number,
  to: number,
): string {
  const s = polar(cx, cy, r, from);
  const e = polar(cx, cy, r, to);
  const large = to - from > 180 ? 1 : 0;
  return `M${s.x.toFixed(2)} ${s.y.toFixed(2)}A${r} ${r} 0 ${large} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
}

export function Knob(props: ControlProps): JSX.Element {
  const c = useSliderControl(props, 'vertical');
  const endDeg = START + SWEEP * c.norm;

  const onPointerDown = (e: JSX.TargetedPointerEvent<HTMLElement>) => {
    if (props.disabled || (e.button !== undefined && e.button > 0)) return;
    c.drag.current = {
      y: e.clientY,
      x: e.clientX,
      norm: c.norm,
      fine: !!e.shiftKey,
    };
    c.capture(e);
  };
  const onPointerMove = (e: JSX.TargetedPointerEvent<HTMLElement>) => {
    const d = c.drag.current;
    if (!d) return;
    const fine = !!e.shiftKey;
    // Shift changes the drag sensitivity; re-anchor so the value does not jump.
    if (d.fine !== fine) {
      d.y = e.clientY;
      d.norm = c.norm;
      d.fine = fine;
    }
    const px = fine ? DRAG_PX * 5 : DRAG_PX;
    c.commit(c.fromNorm(clamp(d.norm + (d.y - e.clientY) / px, 0, 1)));
  };

  return (
    <div class={`fl-ui fl-knob ${props.class ?? ''}`}>
      <span id={c.labelId} class="fl-label">
        {props.label}
      </span>
      <div
        {...c.ariaProps}
        class="fl-knob-body"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={c.endDrag}
        onPointerCancel={c.endDrag}
      >
        <svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">
          <path d={arc(24, 24, 19, START, START + SWEEP)} class="fl-track" />
          {c.norm > 0 && (
            <path d={arc(24, 24, 19, START, endDeg)} class="fl-fill" />
          )}
          <line
            x1="24"
            y1="24"
            x2={polar(24, 24, 13, endDeg).x}
            y2={polar(24, 24, 13, endDeg).y}
            class="fl-pointer"
          />
        </svg>
      </div>
      <output class="fl-value">{c.text}</output>
    </div>
  );
}
