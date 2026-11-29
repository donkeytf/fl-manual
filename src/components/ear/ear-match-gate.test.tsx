// Ear training must not let a level difference give the answer away: after each round's
// remeasure, the answer buttons stay disabled (but mounted) until the static match is set.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/preact';
import type { MatchInfo } from '../../audio/engine';
import type { EarGameSpec } from './EarGame';
import type { Round } from './logic';

const h = vi.hoisted(() => {
  const state = {
    match: {
      enabled: true,
      matched: true,
      measuring: false,
      gainDb: -3,
      targetDb: -3,
    } as MatchInfo,
    owner: null as string | null,
    listeners: [] as ((owner: string | null) => void)[],
  };
  const engine = {
    context: {},
    masterVolumeDb: -12,
    remeasure: vi.fn(() => {
      state.match = {
        ...state.match,
        matched: false,
        measuring: true,
        targetDb: null,
      };
    }),
    setBypass: vi.fn(),
    setProcessor: vi.fn(),
    play: vi.fn(),
    setMasterVolumeDb: vi.fn(),
    getMatchState: () => state.match,
    getLevels: () => ({ peakDb: -100, rmsDb: -100 }),
  };
  return { state, engine };
});

vi.mock('../eq/page-engine', () => ({
  audioBase: '/audio/',
  getManifest: async () => ({ stems: [] }),
  session: {
    get owner() {
      return h.state.owner;
    },
    engine: () => h.engine,
    claim: async (id: string) => {
      h.state.owner = id;
      for (const l of h.state.listeners) l(id);
      return h.engine;
    },
    loadStems: async () => {},
    release: () => {},
    subscribe: (l: (owner: string | null) => void) => {
      h.state.listeners.push(l);
      return () => {};
    },
  },
}));
vi.mock('../eq/stem-selection', () => ({
  resolveSelection: () => [],
  SONG_LABEL: { A: 'Song A', B: 'Song B' },
}));

const { EarGame } = await import('./EarGame');

const round = {
  game: 'compression',
  mode: 'which',
  compressedIsA: true,
  id: 1,
  level: 0,
  stem: { key: 'k', song: 'A', ids: [], label: 'drums' },
  params: {},
} as unknown as Round;

const spec = {
  id: 'gate-test',
  title: 'Gate test',
  intro: 'intro',
  createRig: async () => ({
    processor: { input: {}, output: {} },
    apply: () => {},
  }),
  generate: () => round,
  bypassFor: (side: string) => side === 'A',
  listenLabel: (side: string) => side,
  question: () => 'Which one is compressed?',
  answerLabel: (_r: Round, a: unknown) => String(a),
  feedback: () => <p>feedback</p>,
  describeLevel: () => 'easy',
} as unknown as EarGameSpec<Round>;

afterEach(cleanup);

describe('ear training answers wait for the loudness match', () => {
  it('answers are mounted but disabled while measuring, enabled once matched', async () => {
    render(<EarGame spec={spec} seed={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    const answers = await screen.findAllByRole('button', { name: /^\d [AB]$/ });
    expect(h.engine.remeasure).toHaveBeenCalled();
    expect(answers).toHaveLength(2);
    // the stale 'matched' from before the remeasure must not unlock them
    for (const b of answers)
      expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('matched').dataset.state).toBe('measuring');
    expect(screen.getByTestId('ear-feedback').textContent).toMatch(
      /unlock once A and B are loudness matched/,
    );
    // pressing a number key does nothing yet
    fireEvent.keyDown(answers[0], { key: '1' });
    expect(screen.queryByText('feedback')).toBeNull();

    h.state.match = { ...h.state.match, matched: true, measuring: false };
    await waitFor(() =>
      expect(screen.getByTestId('matched').dataset.state).toBe('matched'),
    );
    const live = screen.getAllByRole('button', { name: /^\d [AB]$/ });
    for (const b of live) expect((b as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(live[0]);
    expect(screen.getByTestId('ear-feedback').textContent).toContain(
      'feedback',
    );
  });
});
