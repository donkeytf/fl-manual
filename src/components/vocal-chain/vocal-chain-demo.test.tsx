import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { DEFAULT_ORDER, INSERT_STAGE_IDS } from './chain-plan';
import { DEMO_CONFIGS } from './demos';
import { type ChainSettings, STAGE_INFO } from './model';
import type { SessionSnapshot, VocalChainSession } from './session';

vi.mock('./shared-session', () => ({
  getVocalChainSession: () => {
    throw new Error('tests inject a session');
  },
}));

const { VocalChainDemo } = await import('./VocalChainDemo');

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
    update: vi.fn(
      async (_id: string, _s: ChainSettings, _o?: { reset?: boolean }) => {},
    ),
    setBypass: vi.fn(),
    setMasterDb: vi.fn(),
    readouts: () => null,
  } satisfies VocalChainSession;
}

/** Stage ids of the strip rows, top to bottom. */
const stripOrder = () =>
  [...document.querySelectorAll('.vc-strip > li')].map(
    (li) => (li as HTMLElement).dataset.stage,
  );
const lastUpdate = (s: ReturnType<typeof fakeSession>) =>
  s.update.mock.calls.at(-1)![1];

afterEach(cleanup);

describe('VocalChainDemo', () => {
  it('lists every insert stage in order, plus the sends, each with an audible on/off toggle', () => {
    render(<VocalChainDemo demo="overview" session={fakeSession()} />);
    expect(stripOrder()).toEqual([...DEFAULT_ORDER]);
    for (const id of [...INSERT_STAGE_IDS, 'sends'] as const) {
      const b = screen.getByTestId(`toggle-${id}`);
      expect(b.getAttribute('aria-pressed')).toBe('true');
      // accessible name = the visible stage name; the state is aria-pressed
      expect(
        screen.getByRole('button', {
          name: STAGE_INFO[id].name,
          pressed: true,
        }),
      ).toBe(b);
    }
  });

  it('a stage toggle bypasses that stage on the live chain', () => {
    const s = fakeSession();
    render(<VocalChainDemo demo="deesser" session={s} />);
    const b = screen.getByTestId('toggle-deesser');
    fireEvent.click(b);
    expect(lastUpdate(s).bypass.deesser).toBe(true);
    expect(s.update.mock.calls.at(-1)![2]).toEqual({ reset: false });
    expect(b.getAttribute('aria-pressed')).toBe('false');
    expect(b.textContent).toContain('Bypassed');
  });

  it('a stage section opens its panel with 1 to 3 controls and a "listen for" line', () => {
    render(<VocalChainDemo demo="compression" session={fakeSession()} />);
    const panels = document.querySelectorAll('.vc-panel');
    expect(panels).toHaveLength(1);
    const panel = panels[0] as HTMLElement;
    expect(panel.dataset.stage).toBe('compressor');
    expect(panel.querySelectorAll('[role="slider"]')).toHaveLength(3);
    expect(panel.textContent).toContain(STAGE_INFO.compressor.listenFor);
    // stages after the compressor start bypassed in this section
    expect(
      screen.getByTestId('toggle-deesser').getAttribute('aria-pressed'),
    ).toBe('false');
    expect(
      screen.getByTestId('toggle-cleanup').getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('stage sections cannot reorder; the order demo and playground can', () => {
    render(<VocalChainDemo demo="tone" session={fakeSession()} />);
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull();
    cleanup();
    render(<VocalChainDemo demo="playground" session={fakeSession()} />);
    expect(screen.getAllByRole('button', { name: /^Move / })).toHaveLength(10);
  });

  it('up/down buttons reorder the chain, send the new order, keep focus and announce the move', () => {
    const s = fakeSession();
    render(<VocalChainDemo demo="playground" session={s} />);
    const up = screen.getByRole('button', { name: 'Move De-esser earlier' });
    up.focus();
    fireEvent.click(up);
    expect(stripOrder()).toEqual([
      'cleanup',
      'deesser',
      'compressor',
      'saturation',
      'tone',
    ]);
    expect(lastUpdate(s).order).toEqual(stripOrder());
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Move De-esser earlier' }),
    );
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe(
      'De-esser moved to position 2 of 5.',
    );
    // at the top, "earlier" is disabled and focus moves to "later"
    fireEvent.click(
      screen.getByRole('button', { name: 'Move De-esser earlier' }),
    );
    expect(stripOrder()[0]).toBe('deesser');
    const earlier = screen.getByRole('button', {
      name: 'Move De-esser earlier',
    }) as HTMLButtonElement;
    expect(earlier.disabled).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Move De-esser later' }),
    );
  });

  it('the move buttons are real buttons (keyboard: Tab to them, Enter or Space)', () => {
    render(<VocalChainDemo demo="order" session={fakeSession()} />);
    for (const b of screen.getAllByRole('button', { name: /^Move / }))
      expect(b.tagName).toBe('BUTTON');
    const first = screen.getByRole('button', {
      name: 'Move Clean-up EQ earlier',
    }) as HTMLButtonElement;
    const last = screen.getByRole('button', {
      name: 'Move Tone EQ later',
    }) as HTMLButtonElement;
    expect(first.disabled).toBe(true);
    expect(last.disabled).toBe(true);
  });

  it('stage panels keep their place when the order changes (no layout shift)', () => {
    render(<VocalChainDemo demo="playground" session={fakeSession()} />);
    const panels = () =>
      [...document.querySelectorAll('.vc-panel')].map(
        (p) => (p as HTMLElement).dataset.stage,
      );
    const before = panels();
    fireEvent.click(
      screen.getByRole('button', { name: 'Move Tone EQ earlier' }),
    );
    expect(panels()).toEqual(before);
  });

  it('order presets set the order and show what to listen for', () => {
    const s = fakeSession();
    render(<VocalChainDemo demo="order" session={s} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Saturation → compressor' }),
    );
    expect(stripOrder().indexOf('saturation')).toBeLessThan(
      stripOrder().indexOf('compressor'),
    );
    expect(lastUpdate(s).params.saturation.driveDb).toBe(22);
    // a preset is a large change: the session resets the loudness match
    expect(s.update.mock.calls.at(-1)![2]).toEqual({ reset: true });
    fireEvent.click(
      screen.getByRole('button', { name: 'Compressor → saturation' }),
    );
    expect(stripOrder().indexOf('compressor')).toBeLessThan(
      stripOrder().indexOf('saturation'),
    );
    const slot = screen.getByTestId('listen-slot');
    expect(slot.textContent).toContain('more even from word to word');
    // a preset that changes the order is announced
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe(
      'Chain order is now Clean-up EQ, Compressor, De-esser, Saturation, Tone EQ.',
    );
  });

  it('the listen slot holds a hidden copy of every note, so picking one never resizes it', () => {
    render(<VocalChainDemo demo="order" session={fakeSession()} />);
    const sizers = screen
      .getByTestId('listen-slot')
      .querySelectorAll('.vc-listen-sizer');
    expect(sizers).toHaveLength(DEMO_CONFIGS.order.presets.length);
    for (const el of sizers)
      expect(el.getAttribute('aria-hidden')).toBe('true');
  });

  it('status texts use StableText with every alternative as a sizer', () => {
    render(<VocalChainDemo demo="sends" session={fakeSession()} />);
    const toggle = screen.getByTestId('toggle-sends');
    const sizers = [...toggle.querySelectorAll('.fl-stable-sizer')].map(
      (e) => e.textContent,
    );
    expect(sizers).toEqual(['On', 'Bypassed']);
    const badge = screen.getByTestId('matched');
    expect(badge.querySelectorAll('.fl-stable-sizer').length).toBeGreaterThan(
      3,
    );
    expect(screen.getByTestId('limiter-note').getAttribute('aria-hidden')).toBe(
      'true',
    );
  });

  it('Play hands the demo id and its settings to the session; backing restarts while playing', () => {
    const s = fakeSession();
    render(<VocalChainDemo demo="sends" session={s} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(s.toggle).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sends' }),
    );
    cleanup();
    const playing = fakeSession({ activeId: 'sends', playing: true });
    render(<VocalChainDemo demo="sends" session={playing} />);
    fireEvent.click(screen.getByLabelText(/Song B kick/));
    expect(playing.start).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({ backing: true }),
      }),
    );
  });

  it('shows a start error on the demo that failed, not on the others', () => {
    render(
      <VocalChainDemo
        demo="tone"
        session={fakeSession({ error: 'boom', errorId: 'tone' })}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('boom');
    cleanup();
    render(
      <VocalChainDemo
        demo="tone"
        session={fakeSession({ error: 'boom', errorId: 'sends' })}
      />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
