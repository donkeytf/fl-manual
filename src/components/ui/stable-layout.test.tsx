// Layout stability: status text (match badge, play buttons, limiter note, readouts) must not
// mount/unmount or change the width of its slot when the state changes. happy-dom does not
// lay out, so these tests check the structure that makes the width constant: the slot is
// always rendered and always holds the same hidden sizer texts.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/preact';
import type { MatchInfo } from '../../audio/engine';
import type {
  CompressionSession,
  LiveReadouts,
  SessionSnapshot,
} from '../compression/session';
import { NUMERIC_CONTROLS, formatMs, formatRatio } from '../compression/model';
import { PitchReadout } from '../synth/plots';
import { DEFAULT_SYNTH_PARAMS } from '../../audio/synth-params';
import { StableText } from './StableText';
import { formatValue } from './mapping';
import {
  MATCH_BADGE_SIZERS,
  type MatchBadgeState,
  formatMatchGain,
  matchBadge,
} from './match-badge';

const UI_CSS = resolve(process.cwd(), 'src/components/ui/ui.css');

vi.mock('../compression/shared-session', () => ({
  getCompressionSession: () => {
    throw new Error('tests inject a session');
  },
}));
const { CompressorDemo } = await import('../compression/CompressorDemo');

afterEach(cleanup);

const info = (over: Partial<MatchInfo>): MatchInfo => ({
  enabled: true,
  matched: false,
  measuring: true,
  gainDb: 0,
  targetDb: null,
  ...over,
});

describe('matchBadge', () => {
  it('maps engine state to idle / off / measuring / matched / limited', () => {
    const cases: [Parameters<typeof matchBadge>[0], MatchBadgeState][] = [
      [{ running: false, match: null }, 'idle'],
      [{ running: true, match: null }, 'idle'],
      [{ running: true, match: info({ enabled: false }) }, 'off'],
      [{ running: false, enabled: false, match: null }, 'off'],
      [{ running: true, match: info({}) }, 'measuring'],
      [
        {
          running: true,
          match: info({ measuring: false, matched: true, gainDb: -3 }),
        },
        'matched',
      ],
      [
        {
          running: true,
          match: info({ measuring: false, matched: false, gainDb: 24 }),
        },
        'limited',
      ],
    ];
    for (const [input, state] of cases)
      expect(matchBadge(input).state, JSON.stringify(input)).toBe(state);
  });

  it('every text the badge can show is no wider than its sizers (same characters or fewer)', () => {
    const longest = Math.max(...MATCH_BADGE_SIZERS.map((s) => s.length));
    for (let g = -24; g <= 24; g += 0.05) {
      const t = matchBadge({
        running: true,
        match: info({ measuring: false, matched: true, gainDb: g }),
      }).text;
      expect(t.length).toBeLessThanOrEqual(longest);
    }
    expect(formatMatchGain(-24)).toBe('−24.0 dB');
    expect(formatMatchGain(-0.01)).toBe('0.0 dB');
    expect(formatMatchGain(3.21)).toBe('+3.2 dB');
    // ear training hides the gain
    expect(
      matchBadge({
        running: true,
        showGain: false,
        match: info({ measuring: false, matched: true, gainDb: 5 }),
      }).text,
    ).toBe('Loudness matched');
  });
});

describe('StableText', () => {
  it('renders the text plus hidden, aria-hidden copies of every alternative', () => {
    const { container } = render(
      <button type="button">
        <StableText text="Stop" sizers={['Loading…', 'Stop', 'Play']} />
      </button>,
    );
    const sizers = [...container.querySelectorAll('.fl-stable-sizer')];
    expect(sizers.map((s) => s.textContent)).toEqual([
      'Loading…',
      'Stop',
      'Play',
    ]);
    for (const s of sizers) expect(s.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('the stylesheet stacks the copies in one grid cell and hides them', () => {
    const css = readFileSync(UI_CSS, 'utf8');
    expect(css).toMatch(/\.fl-stable \{[^}]*display: inline-grid/);
    expect(css).toMatch(/\.fl-stable > \* \{[^}]*grid-area: 1 \/ 1/);
    expect(css).toMatch(/\.fl-stable-sizer \{[^}]*visibility: hidden/);
  });
});

describe('numeric readouts fit their reserved width', () => {
  const css = readFileSync(UI_CSS, 'utf8');
  const minCh = Number(/\.fl-value \{[^}]*min-width: (\d+)ch/.exec(css)?.[1]);

  it('.fl-value is tabular, nowrap and has a ch-based min-width', () => {
    expect(minCh).toBeGreaterThanOrEqual(9);
    expect(css).toMatch(/\.fl-value \{[^}]*tabular-nums/);
    expect(css).toMatch(/\.fl-value \{[^}]*white-space: nowrap/);
  });

  it('the longest dB / Hz / ms / ratio values fit in that width', () => {
    const samples = [
      formatValue('db', -24),
      formatValue('db', -60),
      formatValue('db', -48, 0),
      formatValue('db', -Infinity),
      formatValue('hz', 20000),
      formatValue('hz', 12345.6),
      formatValue('hz', 999.9),
      formatValue('ms', 999.9),
      formatValue('ms', 2500),
      formatValue('ratio', 20),
      formatValue('pct', 1),
    ];
    for (const s of samples) expect(s.length, s).toBeLessThanOrEqual(minCh);
  });

  it('every compression control value fits, across its whole range', () => {
    for (const [key, spec] of Object.entries(NUMERIC_CONTROLS)) {
      for (let i = 0; i <= 200; i++) {
        const v = spec.min + ((spec.max - spec.min) * i) / 200;
        const text =
          key === 'ratio'
            ? formatRatio(v)
            : spec.unit === 'ms'
              ? formatMs(v)
              : formatValue(spec.unit ?? 'none', v, spec.decimals);
        expect(text.length, `${key} ${text}`).toBeLessThanOrEqual(minCh);
      }
    }
  });
});

describe('CompressorDemo keeps its status slots in every state', () => {
  function session(snap: SessionSnapshot, live: () => LiveReadouts | null) {
    return {
      subscribe: () => () => {},
      getSnapshot: () => snap,
      toggle: vi.fn(async () => {}),
      start: vi.fn(async () => {}),
      stop: vi.fn(),
      update: vi.fn(async () => {}),
      setBypass: vi.fn(),
      setMasterDb: vi.fn(),
      readouts: live,
      scope: () => null,
    } satisfies CompressionSession;
  }
  const readouts = (match: MatchInfo, limiterDb = 0): LiveReadouts => ({
    grDb: -3,
    inputPeakDb: -10,
    sidechainActive: false,
    before: { peakDb: -10, rmsDb: -18 },
    after: { peakDb: -12, rmsDb: -20 },
    match,
    limiterDb,
  });
  const shape = () => {
    const badge = screen.getByTestId('matched');
    const note = screen.getByTestId('limiter-note');
    return {
      sizers: [...badge.querySelectorAll('.fl-stable-sizer')].map(
        (s) => s.textContent,
      ),
      note: note.tagName,
      playSizers: [
        ...(screen
          .getByRole('button', { name: /Play|Stop|Loading/ })
          .querySelectorAll('.fl-stable-sizer') ?? []),
      ].map((s) => s.textContent),
    };
  };

  it('idle, measuring, matched and limiting render the same slots', async () => {
    const snap: SessionSnapshot = {
      activeId: null,
      playing: false,
      loadingId: null,
      error: null,
      errorId: null,
      bypassed: false,
      masterDb: -12,
    };
    const idle = render(
      <CompressorDemo demo="threshold" session={session(snap, () => null)} />,
    );
    expect(screen.getByTestId('matched').dataset.state).toBe('idle');
    expect(screen.getByTestId('limiter-note').dataset.active).toBe('false');
    expect(screen.getByTestId('limiter-note').getAttribute('aria-hidden')).toBe(
      'true',
    );
    const idleShape = shape();
    expect(idleShape.sizers).toEqual([...MATCH_BADGE_SIZERS]);
    idle.unmount();

    let live = readouts(info({}));
    const playing = { ...snap, activeId: 'threshold', playing: true };
    render(
      <CompressorDemo
        demo="threshold"
        session={session(playing, () => live)}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('matched').dataset.state).toBe('measuring'),
    );
    expect(shape()).toEqual(idleShape);

    live = readouts(info({ measuring: false, matched: true, gainDb: -4.2 }));
    await waitFor(() =>
      expect(screen.getByTestId('matched').dataset.state).toBe('matched'),
    );
    expect(screen.getByTestId('matched').textContent).toContain(
      'Matched: B −4.2 dB',
    );
    expect(shape()).toEqual(idleShape);

    live = readouts(
      info({ measuring: false, matched: true, gainDb: -4.2 }),
      -2.5,
    );
    await waitFor(() =>
      expect(screen.getByTestId('limiter-note').dataset.active).toBe('true'),
    );
    expect(screen.getByTestId('limiter-note').textContent).toContain('2.5 dB');
    expect(shape()).toEqual(idleShape);
  });
});

describe('synth pitch readout', () => {
  it('keeps the hint paragraph in place (hidden) while keys are held', () => {
    const { container, rerender } = render(
      <PitchReadout params={DEFAULT_SYNTH_PARAMS} notes={[]} />,
    );
    const hint = () => container.querySelector('.synth-pitch-hint');
    expect(hint()?.getAttribute('data-hidden')).toBe('false');
    rerender(<PitchReadout params={DEFAULT_SYNTH_PARAMS} notes={[60, 64]} />);
    expect(hint()?.getAttribute('data-hidden')).toBe('true');
  });
});
