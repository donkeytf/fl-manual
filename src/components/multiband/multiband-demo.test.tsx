// MultibandDemo with an injected fake session: progressive reveal per section, Play hands
// the source and settings to the session, presets and controls call update(), solo shows
// the "matching paused" badge, and every changing status sits in a fixed-width slot.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import type { MatchInfo } from '../../audio/engine';
import { MATCH_PAUSED_TEXT, MB_BADGE_SIZERS } from './model';
import type { MbReadouts, MbSnapshot, MultibandSession } from './session';

vi.mock('./shared-session', () => ({
  getMultibandSession: () => {
    throw new Error('tests inject a session');
  },
}));

const { MultibandDemo } = await import('./MultibandDemo');

function fakeSession(
  over: Partial<MbSnapshot> = {},
  readouts: MbReadouts | null = null,
) {
  const snap: MbSnapshot = {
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
    update: vi.fn(),
    setBypass: vi.fn(),
    setMasterDb: vi.fn(),
    readouts: () => readouts,
  } satisfies MultibandSession;
}

const sliderNames = () =>
  screen
    .getAllByRole('slider')
    .map(
      (el) =>
        document.getElementById(el.getAttribute('aria-labelledby') ?? '')
          ?.textContent,
    );

afterEach(cleanup);

describe('MultibandDemo', () => {
  it('the crossover demo reveals the two crossovers and solo/mute only', () => {
    render(<MultibandDemo demo="mb-crossovers" session={fakeSession()} />);
    expect(sliderNames()).toEqual([
      'Low / mid crossover',
      'Mid / high crossover',
      'Master volume',
    ]);
    expect(screen.getByRole('button', { name: 'Solo low band' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mute high band' })).toBeTruthy();
    expect(screen.getByText(/Fixed in this demo:.*ratio 1\.0:1/)).toBeTruthy();
  });

  it('the threshold/ratio demo shows those two knobs in each of the three bands', () => {
    render(<MultibandDemo demo="mb-threshold-ratio" session={fakeSession()} />);
    expect(sliderNames()).toEqual([
      'Threshold',
      'Ratio',
      'Threshold',
      'Ratio',
      'Threshold',
      'Ratio',
      'Master volume',
    ]);
    for (const band of ['Low', 'Mid', 'High'])
      expect(screen.getByRole('group', { name: `${band} band` })).toBeTruthy();
    expect(screen.getAllByRole('meter')).toHaveLength(3);
  });

  it('the playground shows every control, the mode switch and matching', () => {
    render(<MultibandDemo demo="mb-playground" session={fakeSession()} />);
    const names = sliderNames();
    for (const l of ['Threshold', 'Ratio', 'Attack', 'Release', 'Makeup'])
      expect(
        names.filter((n) => n === l),
        l,
      ).toHaveLength(4); // 3 bands + single
    expect(names).toContain('Low / mid crossover');
    expect(screen.getByLabelText('Three bands (multiband)')).toBeTruthy();
    expect(screen.getByLabelText(/Loudness matching/)).toBeTruthy();
    expect(
      screen.getByRole('group', { name: 'Single-band compressor' }),
    ).toBeTruthy();
  });

  it('Play hands the demo id, Song A source and settings to the session', () => {
    const s = fakeSession();
    render(<MultibandDemo demo="mb-why" session={s} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(s.toggle).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'mb-why',
        source: 'mix',
        settings: expect.objectContaining({ mode: 'single' }),
      }),
    );
  });

  it('a mode switch and a preset update the session; the note says what to hear', () => {
    const s = fakeSession();
    render(<MultibandDemo demo="mb-why" session={s} />);
    fireEvent.click(screen.getByLabelText('Three bands (multiband)'));
    expect(s.update).toHaveBeenLastCalledWith(
      'mb-why',
      expect.objectContaining({ mode: 'multi' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Break it: one compressor, slammed' }),
    );
    expect(s.update).toHaveBeenLastCalledWith(
      'mb-why',
      expect.objectContaining({
        mode: 'single',
        single: expect.objectContaining({ ratio: 10 }),
      }),
      { reset: true }, // a preset restarts the loudness match from 0 dB
    );
    const shown = screen
      .getByTestId('listen-slot')
      .querySelector('.cmp-listen:not(.cmp-listen-sizer)');
    expect(shown?.textContent).toMatch(/breathes to the kick/);
  });

  it('a preset with its own source restarts a playing demo on that source', () => {
    const s = fakeSession({ activeId: 'mb-timing', playing: true });
    render(<MultibandDemo demo="mb-timing" session={s} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Break it: fast lows (bass)' }),
    );
    expect(s.start).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mb-timing', source: 'bass_140' }),
    );
  });

  it('solo pauses matching: the badge says so, inside the same fixed-width slot', () => {
    const s = fakeSession();
    render(<MultibandDemo demo="mb-crossovers" session={s} />);
    const badge = screen.getByTestId('matched');
    const sizers = () =>
      [...badge.querySelectorAll('.fl-stable-sizer')].map((e) => e.textContent);
    const before = sizers();
    expect(before).toEqual([...MB_BADGE_SIZERS]);
    fireEvent.click(screen.getByRole('button', { name: 'Solo mid band' }));
    expect(s.update).toHaveBeenLastCalledWith(
      'mb-crossovers',
      expect.objectContaining({
        bands: [
          expect.objectContaining({ solo: false }),
          expect.objectContaining({ solo: true }),
          expect.objectContaining({ solo: false }),
        ],
      }),
    );
    expect(badge.querySelector('.fl-stable-text')?.textContent).toBe(
      MATCH_PAUSED_TEXT,
    );
    expect(sizers()).toEqual(before);
  });

  it('keeps every status slot rendered and fixed-width while idle and while playing', () => {
    const match: MatchInfo = {
      enabled: true,
      matched: true,
      measuring: false,
      gainDb: -2,
      targetDb: -2,
    };
    const idle = render(
      <MultibandDemo demo="mb-break" session={fakeSession()} />,
    );
    const stableCount = idle.container.querySelectorAll('.fl-stable').length;
    expect(screen.getByTestId('limiter-note')).toBeTruthy();
    // band ranges use StableText with sizers
    for (const r of idle.container.querySelectorAll('.mb-range'))
      expect(r.querySelector('.fl-stable-sizer')).toBeTruthy();
    cleanup();
    const playing = render(
      <MultibandDemo
        demo="mb-break"
        session={fakeSession(
          { activeId: 'mb-break', playing: true },
          {
            bandGrDb: [-3, -6, -9],
            singleGrDb: 0,
            match,
            limiterDb: -2,
          },
        )}
      />,
    );
    expect(playing.container.querySelectorAll('.fl-stable').length).toBe(
      stableCount,
    );
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('shows a start error on its own demo only', () => {
    render(
      <MultibandDemo
        demo="mb-timing"
        session={fakeSession({ error: 'boom', errorId: 'mb-why' })}
      />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();
    render(
      <MultibandDemo
        demo="mb-timing"
        session={fakeSession({ error: 'boom', errorId: 'mb-timing' })}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('boom');
  });
});
