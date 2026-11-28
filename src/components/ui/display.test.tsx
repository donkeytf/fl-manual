import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/preact';
import { LevelMeter } from './LevelMeter';
import { GainReductionMeter } from './GainReductionMeter';
import { TransferCurve } from './TransferCurve';
import { WaveformScope } from './WaveformScope';

afterEach(cleanup);

describe('LevelMeter', () => {
  it('reports peak/rms as a meter with dBFS text', () => {
    render(<LevelMeter label="Out" peakDb={-6} rmsDb={-18} />);
    const m = screen.getByRole('meter');
    expect(m.getAttribute('aria-valuemin')).toBe('-60');
    expect(m.getAttribute('aria-valuemax')).toBe('0');
    expect(m.getAttribute('aria-valuenow')).toBe('-6');
    expect(m.getAttribute('aria-valuetext')).toContain('−6.0 dB');
    expect(screen.getByText('Out')).toBeTruthy();
  });

  it('polls getLevels on requestAnimationFrame', () => {
    const cbs: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      cbs.push(cb),
    );
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const getLevels = vi.fn(() => ({ peakDb: -3, rmsDb: -12 }));
    render(<LevelMeter label="Poll" getLevels={getLevels} />);
    cbs.shift()?.(16);
    expect(getLevels).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('GainReductionMeter', () => {
  it('shows reduction as negative dB on a 0..-24 range', () => {
    render(<GainReductionMeter label="GR" reductionDb={-6} />);
    const m = screen.getByRole('meter');
    expect(m.getAttribute('aria-valuemin')).toBe('-24');
    expect(m.getAttribute('aria-valuemax')).toBe('0');
    expect(m.getAttribute('aria-valuenow')).toBe('-6');
    expect(m.getAttribute('aria-valuetext')).toBe('−6.0 dB');
  });
  it('clamps beyond range', () => {
    render(<GainReductionMeter label="GR" reductionDb={-40} />);
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('-24');
  });
});

describe('TransferCurve', () => {
  it('draws curve, 1:1 reference, threshold and level dot', () => {
    const { container } = render(
      <TransferCurve
        fn={(x) => x}
        thresholdDb={-18}
        currentInDb={-30}
        label="Transfer curve"
      />,
    );
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain(
      'Transfer curve',
    );
    expect(container.querySelector('[data-part="reference"]')).toBeTruthy();
    expect(
      container.querySelector('[data-part="curve"]')?.getAttribute('d'),
    ).toMatch(/^M/);
    expect(container.querySelector('[data-part="threshold"]')).toBeTruthy();
    expect(container.querySelector('[data-part="dot"]')).toBeTruthy();
  });
  it('omits optional parts', () => {
    const { container } = render(<TransferCurve fn={(x) => x} label="t" />);
    expect(container.querySelector('[data-part="threshold"]')).toBeNull();
    expect(container.querySelector('[data-part="dot"]')).toBeNull();
  });
});

describe('WaveformScope', () => {
  it('renders a canvas with a legend naming both traces', () => {
    const { container } = render(
      <WaveformScope
        before={new Float32Array([0, 0.5, -0.5])}
        after={new Float32Array([0, 0.2, -0.2])}
      />,
    );
    expect(container.querySelector('canvas')).toBeTruthy();
    expect(screen.getByText('Before')).toBeTruthy();
    expect(screen.getByText('After')).toBeTruthy();
  });
});
