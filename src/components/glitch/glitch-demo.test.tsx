import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/preact';
import { GLITCH_STAGE_ORDER } from '../../audio/glitch-chain-core';
import { MATCH_BADGE_SIZERS } from '../ui/match-badge';
import { DEMO_CONFIGS, DEMO_IDS } from './demos';
import type { GlitchSettings } from './model';
import type { GlitchSession, Readouts, SessionSnapshot } from './session';

vi.mock('./shared-session', () => ({
  getGlitchSession: () => {
    throw new Error('tests inject a session');
  },
}));

const { GlitchDemo, AB_TEXT } = await import('./GlitchDemo');

function fakeSession(
  over: Partial<SessionSnapshot> = {},
  readouts: Readouts | null = null,
) {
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
    toggle: vi.fn(async (_id: string, _s: GlitchSettings) => {}),
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    update: vi.fn(
      async (_id: string, _s: GlitchSettings, _o?: { reset?: boolean }) => {},
    ),
    setBypass: vi.fn(),
    setMasterDb: vi.fn(),
    readouts: () => readouts,
  } satisfies GlitchSession;
}

const lastUpdate = (s: ReturnType<typeof fakeSession>) =>
  s.update.mock.calls.at(-1)!;
const steps = () =>
  [
    ...screen.getByTestId('step-grid').querySelectorAll('button'),
  ] as HTMLButtonElement[];

afterEach(cleanup);

describe('GlitchDemo', () => {
  it.each(DEMO_IDS)(
    '%s renders its presets, the chain strip and a fixed-width badge',
    (id) => {
      render(<GlitchDemo demo={id} session={fakeSession()} />);
      for (const p of DEMO_CONFIGS[id].presets)
        expect(screen.getByRole('button', { name: p.label })).toBeTruthy();
      const rows = [...document.querySelectorAll('.gl-strip > li')].map(
        (li) => (li as HTMLElement).dataset.stage,
      );
      expect(rows).toEqual([...GLITCH_STAGE_ORDER]);
      const sizers = [
        ...screen.getByTestId('match').querySelectorAll('.fl-stable-sizer'),
      ].map((n) => n.textContent);
      expect(sizers).toEqual([...MATCH_BADGE_SIZERS]);
      // the listen-for slot reserves the height of every preset's note
      expect(
        screen.getByTestId('listen-slot').querySelectorAll('.gl-listen-sizer'),
      ).toHaveLength(DEMO_CONFIGS[id].presets.length);
    },
  );

  it('a preset is a large change (reset), a knob or toggle is not', () => {
    const s = fakeSession();
    render(<GlitchDemo demo="stutter" session={s} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stutter roll' }));
    expect(lastUpdate(s)[2]).toEqual({ reset: true });
    fireEvent.click(screen.getByTestId('toggle-crush'));
    const [, settings, opts] = lastUpdate(s);
    expect(settings.chain.bypass.crush).toBe(false);
    expect(opts).toEqual({ reset: false });
  });

  it('switching the source is a reset', () => {
    const s = fakeSession();
    render(<GlitchDemo demo="granular" session={s} />);
    fireEvent.click(screen.getByLabelText(/Resampled growl/));
    const [, settings, opts] = lastUpdate(s);
    expect(settings.source).toBe('growl');
    expect(opts).toEqual({ reset: true });
  });

  it('the step grid is one tab stop; arrows, Home and End move focus; Delete clears', () => {
    const s = fakeSession();
    render(<GlitchDemo demo="stutter" session={s} />);
    const b = steps();
    expect(b).toHaveLength(16);
    expect(b.filter((x) => x.tabIndex === 0)).toHaveLength(1);
    expect(screen.getByRole('toolbar')).toBeTruthy();
    b[0].focus();
    fireEvent.keyDown(b[0], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(b[1]);
    fireEvent.keyDown(b[1], { key: 'End' });
    expect(document.activeElement).toBe(b[15]);
    expect(b[15].tabIndex).toBe(0);
    fireEvent.keyDown(b[15], { key: 'Home' });
    expect(document.activeElement).toBe(b[0]);
    // step 13 holds the 1/8 stutter of the starting preset: Delete clears it
    fireEvent.keyDown(b[12], { key: 'Delete' });
    expect(lastUpdate(s)[1].chain.pattern[12]).toEqual({ fx: 'off' });
  });

  it('clicking a step paints the brush; its name says position and effect', () => {
    const s = fakeSession();
    render(<GlitchDemo demo="sequencer" session={s} />);
    expect(steps()[12].getAttribute('aria-label')).toBe(
      'Step 13, beat 4: stutter, 1/32',
    );
    fireEvent.click(
      screen.getByLabelText(/Reverse/, { selector: 'input[type=radio]' }),
    );
    fireEvent.click(steps()[2]);
    const [, settings] = lastUpdate(s);
    expect(settings.chain.pattern[2]).toEqual({ fx: 'reverse' });
    expect(settings.chain.bypass.reverse).toBe(false);
  });

  it('shows the playhead without changing any text', async () => {
    const readouts: Readouts = {
      match: {
        enabled: true,
        matched: true,
        measuring: false,
        gainDb: -1.5,
        targetDb: -1.5,
      },
      limiterDb: 0,
      step: 4,
    };
    vi.useFakeTimers();
    render(
      <GlitchDemo
        demo="stutter"
        session={fakeSession({ activeId: 'stutter', playing: true }, readouts)}
      />,
    );
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    vi.useRealTimers();
    expect(steps()[4].dataset.playing).toBe('true');
    expect(screen.getByTestId('match').textContent).toContain(
      'Matched: B −1.5 dB',
    );
  });

  it('the A/B button says what B is: glitched, or the dry source plus ear candy', () => {
    render(<GlitchDemo demo="placement" session={fakeSession()} />);
    expect(screen.getByTestId('ab').textContent).toContain(AB_TEXT.b);
    cleanup();
    render(
      <GlitchDemo demo="crush" session={fakeSession({ bypassed: true })} />,
    );
    expect(screen.getByTestId('ab').textContent).toContain(AB_TEXT.a);
  });

  it('play toggles through the session with the current settings', () => {
    const s = fakeSession();
    render(<GlitchDemo demo="crush" session={s} />);
    fireEvent.click(screen.getByRole('button', { name: /Play/ }));
    expect(s.toggle).toHaveBeenCalledWith(
      'crush',
      expect.objectContaining({ source: 'synths' }),
    );
  });
});
