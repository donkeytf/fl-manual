import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { insecureContextMessage } from '../../audio/worklet-support';
import type { CompressionSession, SessionSnapshot } from './session';

vi.mock('./shared-session', () => ({
  getCompressionSession: () => {
    throw new Error('tests inject a session');
  },
}));

const { CompressorDemo } = await import('./CompressorDemo');

function fakeSession(over: Partial<SessionSnapshot> = {}) {
  const snap: SessionSnapshot = {
    activeId: null,
    playing: false,
    loadingId: null,
    error: null,
    errorId: null,
    bypassed: false,
    masterDb: -12,
    ...over,
  };
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    toggle: vi.fn(async () => {}),
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    update: vi.fn(async () => {}),
    setBypass: vi.fn(),
    setMasterDb: vi.fn(),
    readouts: () => null,
    scope: () => null,
  } satisfies CompressionSession;
}

afterEach(cleanup);

describe('CompressorDemo start errors', () => {
  it('shows an insecure-context failure as a caution callout on the demo', () => {
    const message = insecureContextMessage('http://10.0.110.180:4321');
    render(
      <CompressorDemo
        demo="threshold"
        session={fakeSession({ error: message, errorId: 'threshold' })}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.classList.contains('audio-error')).toBe(true);
    expect(alert.textContent).toContain('You opened http://10.0.110.180:4321.');
    expect(alert.textContent).toContain('npm run dev:lan');
  });

  it("does not show another demo's error", () => {
    render(
      <CompressorDemo
        demo="threshold"
        session={fakeSession({ error: 'boom', errorId: 'ratio' })}
      />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('CompressorDemo', () => {
  it('reveals only the section control and lists the fixed settings', () => {
    render(<CompressorDemo demo="threshold" session={fakeSession()} />);
    const sliders = screen
      .getAllByRole('slider')
      .map((el) => el.getAttribute('aria-labelledby'));
    const names = sliders.map(
      (id) => document.getElementById(id ?? '')?.textContent,
    );
    expect(names).toEqual(['Threshold', 'Master volume']);
    expect(screen.getByText(/Fixed in this demo:.*ratio 4\.0:1/)).toBeTruthy();
  });

  it('the playground shows every control', () => {
    render(<CompressorDemo demo="playground" session={fakeSession()} />);
    for (const label of [
      'Threshold',
      'Ratio',
      'Knee',
      'Attack',
      'Release',
      'Makeup gain',
      'RMS window',
      'Lookahead',
      'Mix (compressed share)',
    ])
      expect(screen.getByRole('slider', { name: label }), label).toBeTruthy();
    expect(screen.getByText('Detection')).toBeTruthy();
    expect(screen.getByLabelText(/Loudness matching/)).toBeTruthy();
    expect(screen.getByLabelText(/Sidechain/)).toBeTruthy();
  });

  it('Play hands the demo id, stem and settings to the shared session', () => {
    const s = fakeSession();
    render(<CompressorDemo demo="sidechain" session={s} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(s.toggle).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'sidechain',
        source: { stem: 'bass_140', keyStem: 'kick_140' },
      }),
    );
  });

  it('a preset updates the settings and shows what to listen for', () => {
    const s = fakeSession();
    render(<CompressorDemo demo="ratio" session={s} />);
    fireEvent.click(screen.getByRole('button', { name: 'Break it: 30:1' }));
    expect(s.update).toHaveBeenCalledWith(
      'ratio',
      expect.objectContaining({ ratio: 30 }),
      { reset: true }, // a preset restarts the loudness match from 0 dB
    );
    // the visible note (hidden sizer copies of every note sit in the same slot)
    const shown = screen
      .getByTestId('listen-slot')
      .querySelector('.cmp-listen:not(.cmp-listen-sizer)');
    expect(shown?.textContent).toMatch(/stop getting louder/);
  });

  it('the "Listen for" slot is rendered before and after a preset click, with every note as a sizer', () => {
    render(<CompressorDemo demo="ratio" session={fakeSession()} />);
    const slot = () => screen.getByTestId('listen-slot');
    const sizerTexts = () =>
      [...slot().querySelectorAll('.cmp-listen-sizer')].map(
        (e) => e.textContent,
      );
    const before = sizerTexts();
    expect(before.length).toBeGreaterThan(0);
    expect(slot().querySelector('.cmp-listen-hint')).toBeTruthy();
    for (const s of slot().querySelectorAll('.cmp-listen-sizer'))
      expect(s.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Break it: 30:1' }));
    expect(slot().querySelector('.cmp-listen-hint')).toBeNull();
    expect(sizerTexts()).toEqual(before);
  });

  it('stem and presets props override the config (task 3.2 hooks)', () => {
    const s = fakeSession();
    render(
      <CompressorDemo
        demo="knee"
        stem="drums_140"
        presets={[{ id: 'p', label: 'Custom', settings: { kneeDb: 3 } }]}
        session={s}
      />,
    );
    expect(screen.getByRole('button', { name: 'Custom' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Hard knee/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(s.toggle).toHaveBeenCalledWith(
      expect.objectContaining({ source: { stem: 'drums_140' } }),
    );
  });
});
