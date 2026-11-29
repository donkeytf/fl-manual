import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { DEMO_CONFIGS, demoPresets } from './demos';
import { BLOCK_BADGE_SIZERS, NO_COMPARE, totalBadge } from './match';
import { BLOCK_IDS, BLOCK_INFO, type GrowlSettings, isBypassed } from './model';
import type { GrowlSession, Readouts, SessionSnapshot } from './session';

vi.mock('./shared-session', () => ({
  getGrowlSession: () => {
    throw new Error('tests inject a session');
  },
}));

const { GrowlBuilder, abText } = await import('./GrowlBuilder');
const { ResampleDemo } = await import('./ResampleDemo');

function fakeSession(
  over: Partial<SessionSnapshot> = {},
  readouts: Readouts | null = null,
) {
  const snap: SessionSnapshot = {
    status: 'off',
    owner: null,
    riff: false,
    loops: false,
    masterDb: -12,
    error: null,
    ...over,
  };
  return {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    claim: vi.fn(async () => true),
    update: vi.fn(
      (_o: string, _s: GrowlSettings, _x?: { reset?: boolean }) => {},
    ),
    noteOn: vi.fn(async () => {}),
    noteOff: vi.fn(),
    toggleRiff: vi.fn(async () => {}),
    stopRiff: vi.fn(),
    playLoops: vi.fn(async () => true),
    setHearB: vi.fn(),
    stopLoops: vi.fn(),
    setMasterDb: vi.fn(),
    readouts: () => readouts,
  } satisfies GrowlSession;
}

const lastUpdate = (s: ReturnType<typeof fakeSession>) =>
  s.update.mock.calls.at(-1)!;

afterEach(cleanup);

describe('GrowlBuilder', () => {
  it('lists every block in signal order, each with an On/Bypassed toggle and a matched badge', () => {
    render(<GrowlBuilder demo="playground" session={fakeSession()} />);
    const rows = [...document.querySelectorAll('.gb-strip > li')].map(
      (li) => (li as HTMLElement).dataset.block,
    );
    expect(rows).toEqual([...BLOCK_IDS]);
    for (const id of BLOCK_IDS) {
      const b = screen.getByTestId(`toggle-${id}`);
      expect(screen.getByRole('button', { name: BLOCK_INFO[id].name })).toBe(b);
      const badge = screen.getByTestId(`match-${id}`);
      // StableText: the badge reserves the width of every text it can show
      const sizers = [...badge.querySelectorAll('.fl-stable-sizer')].map(
        (n) => n.textContent,
      );
      expect(sizers).toEqual([...BLOCK_BADGE_SIZERS]);
      // the playground compares nothing until you toggle a block
      expect(badge.textContent).toContain('Plain bypass');
    }
  });

  it('a block toggle updates the live chain (not a reset)', () => {
    const s = fakeSession();
    render(<GrowlBuilder demo="formant" session={s} />);
    fireEvent.click(screen.getByTestId('toggle-comb'));
    const [id, settings, opts] = lastUpdate(s);
    expect(id).toBe('formant');
    expect(isBypassed(settings, 'comb')).toBe(false);
    expect(opts).toEqual({ reset: false });
    expect(screen.getByTestId('toggle-comb').textContent).toContain('On');
  });

  it('a preset is a reset (the match starts afresh) and its note fills a fixed-height slot', () => {
    const s = fakeSession();
    render(<GrowlBuilder demo="wobble" session={s} />);
    const slot = screen.getByTestId('listen-slot');
    const sizers = slot.querySelectorAll('.gb-listen-sizer');
    expect(sizers).toHaveLength(demoPresets('wobble').length);
    const p = demoPresets('wobble')[2];
    fireEvent.click(screen.getByRole('button', { name: p.label }));
    expect(lastUpdate(s)[1]).toEqual({ ...p.settings, compare: 'formant' });
    expect(lastUpdate(s)[2]).toEqual({ reset: true });
    expect(slot.textContent).toContain(p.listenFor);
  });

  it('the A/B button flips the section block and keeps a fixed width', () => {
    const s = fakeSession();
    render(<GrowlBuilder demo="sub" session={s} />);
    const ab = screen.getByTestId('ab');
    expect(ab.textContent).toContain(abText('sub', false));
    fireEvent.click(ab);
    expect(isBypassed(lastUpdate(s)[1], 'sub')).toBe(false);
    // one width for every A/B text it can show
    expect(ab.querySelectorAll('.fl-stable-sizer')).toHaveLength(13);
  });

  it('the vowel LFO offers the synced rates, and a rate change re-syncs the chain', () => {
    const s = fakeSession();
    render(<GrowlBuilder demo="wobble" session={s} />);
    fireEvent.click(screen.getByLabelText(/1\/16 triplet/));
    expect(lastUpdate(s)[1].lfo).toBe('1/16T');
  });

  it('notes are hold-to-play (pointer and keyboard) and the riff button toggles the riff', () => {
    const s = fakeSession();
    render(<GrowlBuilder demo="fm" session={s} />);
    const e1 = screen.getByRole('button', { name: 'E1' });
    fireEvent.pointerDown(e1, { pointerId: 1 });
    expect(s.noteOn).toHaveBeenCalledWith(
      'fm',
      expect.anything(),
      expect.closeTo(41.2, 1),
    );
    fireEvent.pointerUp(e1, { pointerId: 1 });
    expect(s.noteOff).toHaveBeenCalledWith('fm');
    fireEvent.keyDown(screen.getByRole('button', { name: 'A1' }), { key: ' ' });
    expect(s.noteOn).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: /Play riff/ }));
    expect(s.toggleRiff).toHaveBeenCalledWith('fm', expect.anything());
  });

  it('shows the live per-block match: trim when matched, measuring while measuring', () => {
    const info = (o: object) => ({
      enabled: true,
      matched: false,
      measuring: false,
      trimDb: 0,
      ...o,
    });
    const readouts: Readouts = {
      limiterDb: 0,
      blocks: {
        fm: info({ matched: true, trimDb: 3.2 }),
        distortion: info({ matched: true, trimDb: -7.9 }),
        formant: info({ measuring: true }),
        comb: info({ matched: true }),
        filter: info({ matched: true }),
        sub: info({ matched: true }),
      },
    };
    let ticks = 0;
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb) => {
        if (ticks++ === 0) cb(0); // one frame of live readouts
        return 0;
      });
    render(
      <GrowlBuilder
        demo="formant"
        session={fakeSession({ status: 'on', owner: 'formant' }, readouts)}
      />,
    );
    raf.mockRestore();
    const text = (id: string) =>
      screen.getByTestId(id).querySelector('.fl-stable-text')!.textContent;
    // only the compared block (the vowel filter here) is matched; the others are plain bypasses
    expect(text('match-formant')).toBe('Measuring…');
    expect(text('match-fm')).toBe('Plain bypass');
    expect(text('match-distortion')).toBe('Plain bypass');
    expect(text('matched')).toBe(totalBadge('measuring', 'formant'));
  });

  it('in the playground the block you toggle becomes the compared one; a preset clears it', () => {
    const s = fakeSession();
    render(<GrowlBuilder demo="playground" session={s} />);
    const ab = screen.getByTestId('ab') as HTMLButtonElement;
    expect(ab.disabled).toBe(true);
    expect(screen.getByTestId('matched').textContent).toContain(NO_COMPARE);
    fireEvent.click(screen.getByTestId('toggle-comb'));
    expect(lastUpdate(s)[1].compare).toBe('comb');
    expect(ab.disabled).toBe(false);
    expect(screen.getByTestId('match-comb').textContent).toContain(
      'Matched bypass',
    );
    fireEvent.click(screen.getByRole('button', { name: '1. Sine' }));
    expect(lastUpdate(s)[1].compare).toBeNull();
  });

  it('a section always compares its own block', () => {
    const s = fakeSession();
    render(<GrowlBuilder demo="comb" session={s} />);
    fireEvent.click(screen.getByTestId('toggle-fm'));
    expect(lastUpdate(s)[1].compare).toBe('comb');
  });

  it('only the playground shows the matching switch and the growl level', () => {
    render(<GrowlBuilder demo="comb" session={fakeSession()} />);
    expect(screen.queryByLabelText('Loudness matching')).toBeNull();
    cleanup();
    const s = fakeSession();
    render(<GrowlBuilder demo="playground" session={s} />);
    fireEvent.click(screen.getByLabelText('Loudness matching'));
    expect(lastUpdate(s)[1].matching).toBe(false);
    expect(lastUpdate(s)[2]).toEqual({ reset: true });
    expect(DEMO_CONFIGS.playground.advanced).toBe(true);
  });
});

describe('ResampleDemo', () => {
  it('plays both loops with pass 2 matched, and the A/B switches between them', () => {
    const s = fakeSession();
    render(<ResampleDemo session={s} />);
    fireEvent.click(screen.getByRole('button', { name: /Play the loops/ }));
    const [owner, req] = s.playLoops.mock.calls[0] as unknown as [
      string,
      { a: Float32Array; b: Float32Array; gainBDb: number; hearB: boolean },
    ];
    expect(owner).toBe('resample');
    expect(req.a.length).toBe(req.b.length);
    expect(Number.isFinite(req.gainBDb)).toBe(true);
    expect(req.hearB).toBe(true);
    fireEvent.click(screen.getByTestId('ab'));
    expect(s.setHearB).toHaveBeenCalledWith('resample', false);
    expect(screen.getByTestId('matched').textContent).toMatch(/Pass 2 matched/);
  });
});
