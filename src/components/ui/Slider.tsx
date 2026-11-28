import type { JSX } from 'preact';
import { useRef } from 'preact/hooks';
import { useSliderControl, type ControlProps } from './useSliderControl';
import { clamp } from './mapping';
import './ui.css';

export function Slider(props: ControlProps): JSX.Element {
  const c = useSliderControl(props, 'horizontal');
  const track = useRef<HTMLDivElement>(null);

  const setFromPointer = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    c.commit(c.fromNorm(clamp((clientX - r.left) / r.width, 0, 1)));
  };

  const onPointerDown = (e: JSX.TargetedPointerEvent<HTMLElement>) => {
    if (props.disabled || (e.button !== undefined && e.button > 0)) return;
    c.drag.current = { x: e.clientX, y: e.clientY, norm: c.norm };
    c.capture(e);
    setFromPointer(e.clientX);
  };
  const onPointerMove = (e: JSX.TargetedPointerEvent<HTMLElement>) => {
    if (c.drag.current) setFromPointer(e.clientX);
  };

  return (
    <div class={`fl-ui fl-slider ${props.class ?? ''}`}>
      <span id={c.labelId} class="fl-label">
        {props.label}
      </span>
      <div
        {...c.ariaProps}
        class="fl-slider-body"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={c.endDrag}
        onPointerCancel={c.endDrag}
      >
        <div class="fl-slider-track" ref={track}>
          <div class="fl-slider-fill" style={{ width: `${c.norm * 100}%` }} />
          <div class="fl-slider-thumb" style={{ left: `${c.norm * 100}%` }} />
        </div>
      </div>
      <output class="fl-value">{c.text}</output>
    </div>
  );
}
