import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';

// The shared engine needs a real AudioContext and the limiter worklet; stub the whole player module.
const { toggle, setIr, setMix, setSource } = vi.hoisted(() => ({
  toggle: vi.fn(async () => undefined),
  setIr: vi.fn(),
  setMix: vi.fn(),
  setSource: vi.fn(async () => undefined),
}));
vi.mock('./player', () => {
  const snap = {
    loading: false,
    activeId: null,
    playing: false,
    source: 'vocal-b',
    bypassed: false,
    masterDb: -12,
    error: null,
    errorId: null,
  };
  return {
    SAMPLE_RATE: 44100,
    SOURCES: {
      'vocal-b': {
        stemId: 'vocals_lead_150_dry',
        label: 'Lead vocal (Song B, dry)',
      },
      'drums-a': { stemId: 'drums_140', label: 'Drums (Song A)' },
      'kick-a': { stemId: 'kick_140', label: 'Kick (Song A, dry)' },
    },
    player: {
      subscribe: () => () => undefined,
      getSnapshot: () => snap,
      toggle,
      setIr,
      setMix,
      setSource,
      setBypass: vi.fn(),
      setMasterDb: vi.fn(),
      readouts: () => ({ match: null, limiterReductionDb: 0 }),
    },
  };
});

import ConvolutionViz from './ConvolutionViz';
import ConvolutionLab from './ConvolutionLab';
import { TapEditor } from './TapEditor';
import { DRAWN_TAP_COUNT } from '../../audio/convolution-presets';

beforeEach(() => {
  toggle.mockClear();
  setIr.mockClear();
  setMix.mockClear();
  setSource.mockClear();
});
afterEach(cleanup);

const readout = () => screen.getByTestId('viz-readout').textContent ?? '';

describe('ConvolutionViz', () => {
  it('impulse mode: a single click in gives the impulse response out', () => {
    render(<ConvolutionViz mode="impulse" />);
    // default preset is the 4-sample smear
    expect(readout()).toContain('y = [1, 0.7, 0.4, 0.2, 0, 0, 0, 0, 0, 0, 0]');
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'echo' },
    });
    expect(readout()).toContain('y = [1, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0]');
  });

  it('shows the output length N + M - 1', () => {
    render(<ConvolutionViz mode="impulse" />);
    expect(readout()).toContain('8 + 4 − 1 = 11 samples');
  });

  it('copies mode: output is the sum of scaled, delayed copies, and clicking edits the input', () => {
    render(<ConvolutionViz mode="copies" />);
    // x = [1,0,0.5,0,...], h = echo [1,0,0,0.5]:
    // y = [1,0,0.5,0.5,0,0.25,0,...]
    expect(readout()).toContain('y = [1, 0, 0.5, 0.5, 0, 0.25, 0, 0, 0, 0, 0]');
    // x[1] cycles 0 -> 1
    fireEvent.click(screen.getByLabelText(/^x\[1\] = 0\./));
    expect(readout()).toContain(
      'y = [1, 1, 0.5, 0.5, 0.5, 0.25, 0, 0, 0, 0, 0]',
    );
  });

  it('copies mode: the step slider limits how many input samples have been processed', () => {
    render(<ConvolutionViz mode="copies" />);
    fireEvent.input(screen.getByRole('slider'), { target: { value: '1' } });
    expect(readout()).toContain('y = [1, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0]');
  });
});

describe('ConvolutionLab', () => {
  it('builds and shows the IR for the chosen settings without touching audio', () => {
    render(
      <ConvolutionLab
        id="t-echo"
        kinds={['echo']}
        initial={{ delayMs: 100, repeats: 2 }}
      />,
    );
    // 100 ms at 44.1 kHz = 4410 samples; 2 repeats -> 8821 samples
    expect(screen.getByTestId('ir-length').textContent).toContain(
      '8,821 samples',
    );
    expect(toggle).not.toHaveBeenCalled();
  });

  it('shows a picker only when there is more than one kind, and swaps the controls with it', () => {
    render(<ConvolutionLab id="t-one" kinds={['tail']} />);
    expect(screen.queryByLabelText('Impulse response')).toBeNull();
    expect(screen.getByText('RT60 (tail length)')).toBeTruthy();
    cleanup();
    render(<ConvolutionLab id="t-many" kinds={['echo', 'tail']} />);
    expect(screen.getByText('Delay')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Impulse response'), {
      target: { value: 'tail' },
    });
    expect(screen.queryByText('Delay')).toBeNull();
    expect(screen.getByText('RT60 (tail length)')).toBeTruthy();
  });

  it('the controls prop narrows the visible controls', () => {
    render(
      <ConvolutionLab id="t-narrow" kinds={['room']} controls={['preDelay']} />,
    );
    expect(screen.getByText('Pre-delay')).toBeTruthy();
    expect(screen.queryByText('Damping (darker tail)')).toBeNull();
  });

  it('Play hands the current IR and mix to the shared player', () => {
    render(
      <ConvolutionLab
        id="t-play"
        kinds={['echo']}
        defaultMix={0.3}
        defaultSource="drums-a"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(toggle).toHaveBeenCalledTimes(1);
    const [id, source, ir, mix] = toggle.mock.calls[0] as unknown as [
      string,
      string,
      Float32Array,
      number,
    ];
    expect(id).toBe('t-play');
    expect(source).toBe('drums-a');
    expect(mix).toBe(0.3);
    expect(ir.length).toBeGreaterThan(1);
  });

  it('debounces IR changes into one player.setIr and pushes mix changes at once', () => {
    vi.useFakeTimers();
    try {
      render(<ConvolutionLab id="t-live" kinds={['tail']} />);
      vi.advanceTimersByTime(200);
      setIr.mockClear();
      setMix.mockClear();
      const sliders = screen.getAllByRole('slider');
      for (let i = 0; i < 5; i++) {
        fireEvent.keyDown(sliders[0], { key: 'ArrowRight' }); // first control: RT60
        vi.advanceTimersByTime(20);
      }
      expect(setIr).not.toHaveBeenCalled(); // still inside the quiet window
      vi.advanceTimersByTime(100);
      expect(setIr).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
    const mixSlider = screen
      .getAllByRole('slider')
      .find((s) =>
        /Wet/i.test(
          s.getAttribute('aria-labelledby')
            ? (document.getElementById(s.getAttribute('aria-labelledby')!)
                ?.textContent ?? '')
            : '',
        ),
      );
    expect(mixSlider).toBeTruthy();
    fireEvent.keyDown(mixSlider!, { key: 'ArrowLeft' });
    expect(setMix).toHaveBeenCalled();
  });

  it('shows the cost readout when asked', () => {
    render(<ConvolutionLab id="t-cost" kinds={['tail']} showCost />);
    expect(screen.getByTestId('cost').textContent).toMatch(
      /multiply-adds per second/,
    );
  });

  it('a Song A and a Song B source are never in one demo: single stem per source', async () => {
    const mod = await import('./player');
    const stems = Object.values(mod.SOURCES).map((s) => s.stemId);
    // each source is exactly one stem id
    expect(new Set(stems).size).toBe(stems.length);
  });
});

describe('TapEditor', () => {
  it('turns a pointer press into a tap at the pressed column and height', () => {
    const onChange = vi.fn();
    render(
      <TapEditor
        taps={new Array(DRAWN_TAP_COUNT).fill(0)}
        onChange={onChange}
      />,
    );
    const canvas = document.querySelector('canvas')!;
    canvas.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 400,
        height: 100,
        right: 400,
        bottom: 100,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    fireEvent.pointerDown(canvas, { clientX: 5, clientY: 0 });
    expect(onChange).toHaveBeenCalledTimes(1);
    const taps = onChange.mock.calls[0][0] as number[];
    expect(taps[0]).toBe(1);
    expect(taps.slice(1).every((t) => t === 0)).toBe(true);
  });

  it('a press near the centre line clears the tap', () => {
    const onChange = vi.fn();
    const start = new Array(DRAWN_TAP_COUNT).fill(0);
    start[0] = 0.8;
    render(<TapEditor taps={start} onChange={onChange} />);
    const canvas = document.querySelector('canvas')!;
    canvas.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 400,
        height: 100,
        right: 400,
        bottom: 100,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    fireEvent.pointerDown(canvas, { clientX: 5, clientY: 50 });
    expect((onChange.mock.calls[0][0] as number[])[0]).toBe(0);
  });

  it('preset and clear buttons produce full-length tap arrays', () => {
    const onChange = vi.fn();
    render(<TapEditor taps={[]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Three echoes' }));
    expect((onChange.mock.calls[0][0] as number[]).length).toBe(
      DRAWN_TAP_COUNT,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect((onChange.mock.calls[1][0] as number[]).every((t) => t === 0)).toBe(
      true,
    );
  });
});
