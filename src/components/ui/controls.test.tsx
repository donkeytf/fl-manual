import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { Knob } from './Knob';
import { Slider } from './Slider';
import type { Scale, UnitKind } from './mapping';

afterEach(cleanup);

interface HarnessProps {
  initial: number;
  min: number;
  max: number;
  step?: number;
  scale?: Scale['kind'];
  unit?: UnitKind;
  defaultValue?: number;
  onChange?: (v: number) => void;
}

function make(Comp: typeof Knob | typeof Slider) {
  return function Harness(p: HarnessProps) {
    const [v, setV] = useState(p.initial);
    return (
      <Comp
        label="Threshold"
        value={v}
        min={p.min}
        max={p.max}
        step={p.step}
        scale={p.scale}
        unit={p.unit ?? 'db'}
        defaultValue={p.defaultValue}
        onChange={(n: number) => {
          setV(n);
          p.onChange?.(n);
        }}
      />
    );
  };
}

describe.each([
  ['Knob', make(Knob)],
  ['Slider', make(Slider)],
])('%s', (_name, Harness) => {
  const slider = () => screen.getByRole('slider');

  it('exposes role=slider with aria values and a visible label', () => {
    render(<Harness initial={-12} min={-60} max={0} step={0.5} />);
    const el = slider();
    expect(el.getAttribute('aria-valuemin')).toBe('-60');
    expect(el.getAttribute('aria-valuemax')).toBe('0');
    expect(el.getAttribute('aria-valuenow')).toBe('-12');
    expect(el.getAttribute('aria-valuetext')).toBe('−12.0 dB');
    expect(
      el.getAttribute('aria-label') ?? el.getAttribute('aria-labelledby'),
    ).toBeTruthy();
    expect(el.getAttribute('tabindex')).toBe('0');
    expect(screen.getByText('Threshold')).toBeTruthy();
  });

  it('Arrow keys move by step', () => {
    render(<Harness initial={-12} min={-60} max={0} step={0.5} />);
    fireEvent.keyDown(slider(), { key: 'ArrowUp' });
    expect(slider().getAttribute('aria-valuenow')).toBe('-11.5');
    fireEvent.keyDown(slider(), { key: 'ArrowRight' });
    expect(slider().getAttribute('aria-valuenow')).toBe('-11');
    fireEvent.keyDown(slider(), { key: 'ArrowDown' });
    fireEvent.keyDown(slider(), { key: 'ArrowLeft' });
    expect(slider().getAttribute('aria-valuenow')).toBe('-12');
  });

  it('Shift+Arrow and PageUp/PageDown are coarse (10 steps)', () => {
    render(<Harness initial={-30} min={-60} max={0} step={0.5} />);
    fireEvent.keyDown(slider(), { key: 'ArrowUp', shiftKey: true });
    expect(slider().getAttribute('aria-valuenow')).toBe('-25');
    fireEvent.keyDown(slider(), { key: 'PageUp' });
    expect(slider().getAttribute('aria-valuenow')).toBe('-20');
    fireEvent.keyDown(slider(), { key: 'PageDown' });
    fireEvent.keyDown(slider(), { key: 'PageDown' });
    expect(slider().getAttribute('aria-valuenow')).toBe('-30');
  });

  it('Home/End jump to min/max and clamp', () => {
    render(<Harness initial={-30} min={-60} max={0} step={0.5} />);
    fireEvent.keyDown(slider(), { key: 'End' });
    expect(slider().getAttribute('aria-valuenow')).toBe('0');
    fireEvent.keyDown(slider(), { key: 'ArrowUp' });
    expect(slider().getAttribute('aria-valuenow')).toBe('0');
    fireEvent.keyDown(slider(), { key: 'Home' });
    expect(slider().getAttribute('aria-valuenow')).toBe('-60');
    fireEvent.keyDown(slider(), { key: 'ArrowDown' });
    expect(slider().getAttribute('aria-valuenow')).toBe('-60');
  });

  it('Enter and double-click reset to default', () => {
    render(
      <Harness initial={-30} min={-60} max={0} step={0.5} defaultValue={-18} />,
    );
    fireEvent.keyDown(slider(), { key: 'Enter' });
    expect(slider().getAttribute('aria-valuenow')).toBe('-18');
    fireEvent.keyDown(slider(), { key: 'Home' });
    fireEvent.dblClick(slider());
    expect(slider().getAttribute('aria-valuenow')).toBe('-18');
  });

  it('log scale (frequency) steps geometrically and formats as Hz/kHz', () => {
    const spy = vi.fn();
    render(
      <Harness
        initial={1000}
        min={20}
        max={20000}
        scale="log"
        unit="hz"
        onChange={spy}
      />,
    );
    expect(slider().getAttribute('aria-valuetext')).toBe('1 kHz');
    fireEvent.keyDown(slider(), { key: 'ArrowUp' });
    const next = spy.mock.calls[0][0] as number;
    expect(next).toBeGreaterThan(1000);
    expect(next).toBeLessThan(1100); // ~1% of a 3-decade range
  });

  it('does not emit onChange when value is unchanged', () => {
    const spy = vi.fn();
    render(<Harness initial={0} min={-60} max={0} step={1} onChange={spy} />);
    fireEvent.keyDown(slider(), { key: 'ArrowUp' });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Knob pointer drag', () => {
  it('vertical drag up increases the value', () => {
    const spy = vi.fn();
    const Harness = make(Knob);
    render(
      <Harness
        initial={50}
        min={0}
        max={100}
        step={1}
        unit="none"
        onChange={spy}
      />,
    );
    const el = screen.getByRole('slider');
    fireEvent.pointerDown(el, { clientY: 200, pointerId: 1, button: 0 });
    fireEvent.pointerMove(el, { clientY: 100, pointerId: 1 });
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls.at(-1)?.[0]).toBeGreaterThan(50);
    fireEvent.pointerMove(el, { clientY: 300, pointerId: 1 });
    expect(spy.mock.calls.at(-1)?.[0]).toBeLessThan(50);
    fireEvent.pointerUp(el, { pointerId: 1 });
    const n = spy.mock.calls.length;
    fireEvent.pointerMove(el, { clientY: 0, pointerId: 1 });
    expect(spy.mock.calls.length).toBe(n);
  });

  it('toggling Shift mid-drag re-anchors so the value does not jump', () => {
    const spy = vi.fn();
    const Harness = make(Knob);
    render(
      <Harness
        initial={50}
        min={0}
        max={100}
        step={1}
        unit="none"
        onChange={spy}
      />,
    );
    const el = screen.getByRole('slider');
    fireEvent.pointerDown(el, { clientY: 200, pointerId: 1, button: 0 });
    fireEvent.pointerMove(el, { clientY: 150, pointerId: 1 });
    const before = spy.mock.calls.at(-1)?.[0] as number; // 50 + 50/200*100 = 75
    expect(before).toBe(75);
    // Press Shift without moving the pointer: value must stay put.
    fireEvent.pointerMove(el, { clientY: 150, pointerId: 1, shiftKey: true });
    expect(spy.mock.calls.at(-1)?.[0]).toBe(before);
    // Fine drag: 10px up at 5x finer = +1.
    fireEvent.pointerMove(el, { clientY: 140, pointerId: 1, shiftKey: true });
    expect(spy.mock.calls.at(-1)?.[0]).toBe(before + 1);
    // Release Shift at the same position: still no jump.
    fireEvent.pointerMove(el, { clientY: 140, pointerId: 1 });
    expect(spy.mock.calls.at(-1)?.[0]).toBe(before + 1);
  });

  it('exposes aria-orientation (Knob vertical, Slider horizontal)', () => {
    const K = make(Knob);
    const S = make(Slider);
    const { unmount } = render(<K initial={5} min={0} max={10} />);
    expect(screen.getByRole('slider').getAttribute('aria-orientation')).toBe(
      'vertical',
    );
    unmount();
    render(<S initial={5} min={0} max={10} />);
    expect(screen.getByRole('slider').getAttribute('aria-orientation')).toBe(
      'horizontal',
    );
  });
});
