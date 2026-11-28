import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const gates: Array<() => void> = [];
  const loaded: Array<{ id: string }> = [];
  const engine = {
    state: 'suspended',
    context: {},
    get loadedStems() {
      return loaded;
    },
    start: vi.fn(
      () =>
        new Promise<void>((res) => {
          gates.push(() => {
            engine.state = 'running';
            res();
          });
        }),
    ),
    loadStems: vi.fn(async (stems: Array<{ id: string }>) => {
      loaded.length = 0;
      loaded.push(...stems);
    }),
    setProcessor: vi.fn(),
    setBypass: vi.fn(),
    setMasterVolumeDb: vi.fn(),
    play: vi.fn(),
    stop: vi.fn(),
    remeasure: vi.fn(),
  };
  return { gates, engine, createProc: vi.fn((..._args: unknown[]) => ({})) };
});

vi.mock('../../audio', () => ({
  createAudioEngine: () => h.engine,
  loadManifest: async () => ({
    stems: [
      { id: 'vocals_lead_150_dry' },
      { id: 'drums_140' },
      { id: 'kick_140' },
    ],
  }),
}));
vi.mock('../../audio/convolution-engine', () => ({
  createConvolutionProcessor: h.createProc,
}));

import { player } from './player';

beforeEach(() => {
  vi.clearAllMocks();
  h.gates.length = 0;
});

describe('player.toggle', () => {
  it('lets only the latest of rapid clicks across demos finish loading', async () => {
    const irA = Float32Array.of(1);
    const irB = Float32Array.of(1, 1);
    const a = player.toggle('demo-a', 'drums-a', irA, 0.5);
    const b = player.toggle('demo-b', 'kick-a', irB, 0.5);
    for (const g of h.gates) g(); // both engine.start() calls resolve
    await Promise.all([a, b]);
    expect(h.createProc).toHaveBeenCalledTimes(1);
    expect(h.createProc.mock.calls[0][1]).toMatchObject({ ir: irB });
    expect(h.engine.play).toHaveBeenCalledTimes(1);
    const snap = player.getSnapshot();
    expect(snap.activeId).toBe('demo-b');
    expect(snap.source).toBe('kick-a');
    expect(snap.playing).toBe(true);
    expect(snap.loading).toBe(false);
  });

  it('a superseded load that fails does not overwrite the newer state', async () => {
    h.engine.loadStems.mockRejectedValueOnce(new Error('boom'));
    h.engine.state = 'running';
    h.engine.loadedStems.length = 0;
    const a = player.toggle('demo-c', 'drums-a', Float32Array.of(1), 0.5);
    const b = player.toggle('demo-d', 'kick-a', Float32Array.of(1), 0.5);
    await Promise.all([a, b]);
    const snap = player.getSnapshot();
    expect(snap.activeId).toBe('demo-d');
    expect(snap.error).toBeNull();
  });
});

describe('loudness-match remeasure', () => {
  it('re-measures 250 ms after the last mix or IR change of the active demo only', async () => {
    const proc = { setIr: vi.fn(), setMix: vi.fn() };
    h.createProc.mockReturnValueOnce(proc);
    h.engine.state = 'running';
    await player.toggle('demo-r', 'drums-a', Float32Array.of(1), 0.5);
    vi.useFakeTimers();
    try {
      player.setMix('demo-r', 0.6);
      vi.advanceTimersByTime(200);
      player.setIr('demo-r', Float32Array.of(1, 0.5));
      vi.advanceTimersByTime(200);
      expect(h.engine.remeasure).not.toHaveBeenCalled();
      vi.advanceTimersByTime(50);
      expect(h.engine.remeasure).toHaveBeenCalledTimes(1);
      expect(proc.setMix).toHaveBeenCalledWith(0.6);
      // another demo's controls do nothing
      player.setMix('someone-else', 0.1);
      vi.advanceTimersByTime(1000);
      expect(h.engine.remeasure).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
