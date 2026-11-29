// Session wiring with a mock engine and a stub chain: gesture-first start, Song B only,
// one owner at a time, the settings diff applied to the live chain, and the loudness match
// re-measured after every change that alters B, including a reorder.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioEngine } from '../../audio/engine';
import type { Manifest } from '../../audio/manifest';
import { DEFAULT_ORDER, type InsertStageId, moveStage } from './chain-plan';
import type { ChainBuffers, LessonChain } from './graph';
import { type ChainSettings, applySettings, defaultSettings } from './model';
import { START_DELAY_SEC, createVocalChainSession } from './session';

const MANIFEST: Manifest = {
  stems: [
    ['kick_140', 'A', 140],
    ['drums_140', 'A', 140],
    ['kick_150', 'B', 150],
    ['vocals_lead_150_dry', 'B', 150],
    ['vocals_150_wet', 'B', 150],
  ].map(([id, song, bpm]) => ({
    id: id as string,
    file: `${id}.flac`,
    song: song as 'A' | 'B',
    bpm: bpm as number,
    bars: 8,
    barsConfirmed: true,
    lengthSamples: 705600,
    sampleRate: 44100,
    channels: 2,
    dryWet: 'dry',
    peakDbfs: -6,
    gainDb: 0,
  })),
};

function stubChain(settings: ChainSettings) {
  let order: InsertStageId[] = [...settings.order];
  let resolveOrder: (() => void) | null = null;
  const chain = {
    input: {},
    output: {},
    latencySeconds: 0,
    get order() {
      return order;
    },
    reordering: false,
    applyParams: vi.fn(),
    setBypass: vi.fn(),
    setOrder: vi.fn(
      (next: InsertStageId[]) =>
        new Promise<void>((resolve) => {
          resolveOrder = () => {
            order = [...next];
            resolve();
          };
        }),
    ),
    startSources: vi.fn(),
    stopSources: vi.fn(),
    meters: () => ({ compressorGrDb: -5, deesserGrDb: -2 }),
    dispose: vi.fn(),
  };
  return {
    chain: chain as unknown as LessonChain & typeof chain,
    finishReorder: () => resolveOrder?.(),
  };
}

function setup() {
  const calls: string[] = [];
  let loaded: { id: string }[] = [];
  let state: AudioEngine['state'] = 'idle';
  const ctx = { currentTime: 2, sampleRate: 44100 };
  const engine = {
    get state() {
      return state;
    },
    get context() {
      return state === 'running' ? ctx : null;
    },
    get loadedStems() {
      return loaded;
    },
    get stemSet() {
      return loaded.length ? { loopSeconds: 16 } : null;
    },
    limiterReductionDb: -0.5,
    start: vi.fn(async () => {
      calls.push('start');
      state = 'running';
    }),
    loadStems: vi.fn(async (stems: { id: string }[]) => {
      calls.push(`load:${stems.map((s) => s.id).join(',')}`);
      loaded = stems;
    }),
    play: vi.fn(() => calls.push('play')),
    stop: vi.fn(() => calls.push('stop')),
    setProcessor: vi.fn(() => calls.push('setProcessor')),
    setBypass: vi.fn(),
    setMatchingEnabled: vi.fn((on: boolean) => calls.push(`matching:${on}`)),
    setMasterVolumeDb: vi.fn(),
    remeasure: vi.fn((o?: { reset?: boolean }) =>
      calls.push(o?.reset ? 'reset' : 'remeasure'),
    ),
    getMatchState: () => ({
      enabled: true,
      matched: true,
      measuring: false,
      gainDb: -2,
      targetDb: -2,
    }),
  } as unknown as AudioEngine;
  const chains: ReturnType<typeof stubChain>[] = [];
  const buildChain = vi.fn(
    async (_c: unknown, s: ChainSettings, _b: ChainBuffers) => {
      const c = stubChain(s);
      chains.push(c);
      return c.chain;
    },
  );
  const decodeFile = vi.fn(
    async (_c: unknown, url: string) => ({ url }) as unknown as AudioBuffer,
  );
  const session = createVocalChainSession({
    createEngine: () => engine,
    buildChain,
    loadManifest: async () => MANIFEST,
    audioBase: () => '/audio/',
    decodeFile,
  });
  return { session, engine, calls, chains, buildChain, decodeFile };
}

const base = defaultSettings();

afterEach(() => {
  vi.useRealTimers();
});

describe('vocal chain session', () => {
  it('starts the engine first, loads only the dry lead vocal, installs the chain and plays it', async () => {
    const t = setup();
    await t.session.toggle({ id: 'a', settings: base });
    expect(t.calls[0]).toBe('start');
    expect(t.calls).toContain('load:vocals_lead_150_dry');
    expect(t.calls.indexOf('setProcessor')).toBeLessThan(
      t.calls.indexOf('play'),
    );
    expect(t.decodeFile.mock.calls.map((c) => c[1])).toEqual([
      '/audio/vocals_lead_150_dry.flac',
    ]);
    const chain = t.chains[0].chain;
    expect(chain.startSources).toHaveBeenCalledWith(2 + START_DELAY_SEC, 16);
    expect(t.session.getSnapshot()).toMatchObject({
      activeId: 'a',
      playing: true,
    });
    expect(t.session.readouts('a')).toMatchObject({
      compressorGrDb: -5,
      deesserGrDb: -2,
      limiterDb: -0.5,
      order: [...DEFAULT_ORDER],
    });
    expect(t.session.readouts('b')).toBeNull();
  });

  it("backing adds Song B's kick (never a Song A stem) and hands both buffers to the chain", async () => {
    const t = setup();
    await t.session.start({
      id: 'a',
      settings: applySettings(base, { backing: true }),
    });
    expect(t.calls).toContain('load:vocals_lead_150_dry,kick_150');
    const [, , buffers] = t.buildChain.mock.calls[0];
    expect((buffers.vocal as unknown as { url: string }).url).toMatch(
      /vocals_lead_150_dry/,
    );
    expect((buffers.backing as unknown as { url: string }).url).toMatch(
      /kick_150/,
    );
    for (const c of t.calls) expect(c).not.toMatch(/_140/);
  });

  it('one demo at a time: starting another stops the first; toggling stops it', async () => {
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    t.calls.length = 0;
    await t.session.start({ id: 'b', settings: base });
    expect(t.calls[0]).toBe('stop');
    expect(t.chains[0].chain.stopSources).toHaveBeenCalled();
    expect(t.session.getSnapshot().activeId).toBe('b');
    await t.session.toggle({ id: 'b', settings: base });
    expect(t.session.getSnapshot().playing).toBe(false);
  });

  it('applies a diff: parameters, bypass and matching go to the live chain and engine', async () => {
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    const chain = t.chains[0].chain;
    const next = applySettings(base, {
      params: { deesser: { thresholdDb: -50 } },
      bypass: { sends: true },
      matching: false,
    });
    await t.session.update('a', next);
    expect(chain.applyParams).toHaveBeenCalledWith(next, ['deesser']);
    expect(chain.setBypass).toHaveBeenCalledWith('sends', true);
    expect(t.engine.setMatchingEnabled).toHaveBeenLastCalledWith(false);
    expect(chain.setOrder).not.toHaveBeenCalled();
    // a demo that does not own the engine is ignored
    await t.session.update('other', base);
    expect(chain.applyParams).toHaveBeenCalledTimes(1);
  });

  it('a reorder goes to the chain, then resets the match once the new order is wired', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    const { chain, finishReorder } = t.chains[0];
    t.calls.length = 0;
    const order = moveStage(DEFAULT_ORDER, 'saturation', -2);
    const p = t.session.update('a', applySettings(base, { order }));
    expect(chain.setOrder).toHaveBeenCalledWith(order);
    vi.advanceTimersByTime(300);
    // nothing yet: the old order is still wired
    expect(t.calls).toEqual([]);
    finishReorder();
    await p;
    // reset: the match gain ramps to 0 dB and a fresh measurement starts
    expect(t.calls).toEqual(['reset']);
    vi.advanceTimersByTime(1000);
    expect(t.calls).not.toContain('remeasure');
    expect(t.session.readouts('a')?.order).toEqual(order);
  });

  it("a knob drag during the rewire does not drop the reorder's match reset", async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    const { finishReorder } = t.chains[0];
    t.calls.length = 0;
    const reordered = applySettings(base, {
      order: moveStage(DEFAULT_ORDER, 'tone', -1),
    });
    const p = t.session.update('a', reordered);
    // a small update lands while the reorder is still in flight
    await t.session.update(
      'a',
      applySettings(reordered, { params: { tone: { airDb: 5 } } }),
    );
    finishReorder();
    await p;
    expect(t.calls).toEqual(['reset']);
    // the drag's debounced remeasure was superseded by the reset
    vi.advanceTimersByTime(1000);
    expect(t.calls).toEqual(['reset']);
  });

  it('stop during a reorder: the rewire still lands and resets once, without errors', async () => {
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    const { finishReorder } = t.chains[0];
    t.calls.length = 0;
    const p = t.session.update(
      'a',
      applySettings(base, { order: moveStage(DEFAULT_ORDER, 'tone', -1) }),
    );
    t.session.stop('a');
    finishReorder();
    await expect(p).resolves.toBeUndefined();
    expect(t.calls.filter((c) => c === 'reset')).toHaveLength(1);
  });

  it("a new chain (setProcessor) during a reorder cancels the old chain's pending reset", async () => {
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    const old = t.chains[0];
    const p = t.session.update(
      'a',
      applySettings(base, { order: moveStage(DEFAULT_ORDER, 'tone', -1) }),
    );
    await t.session.start({ id: 'b', settings: base }); // installs a new chain
    expect(t.engine.setProcessor).toHaveBeenCalledTimes(2);
    t.calls.length = 0;
    old.finishReorder(); // the old (disposed) chain's rewire resolves late
    await p;
    expect(t.calls).not.toContain('reset');
    // and a small update on the new chain does not pick up a stale reset
    await t.session.update(
      'b',
      applySettings(base, { params: { tone: { airDb: 5 } } }),
    );
    expect(t.calls).not.toContain('reset');
  });

  it('knob drags re-measure once, 250 ms after the last change, keeping the match gain', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    t.calls.length = 0;
    let s = base;
    for (const drive of [10, 12, 14, 16]) {
      s = applySettings(s, { params: { saturation: { driveDb: drive } } });
      await t.session.update('a', s);
      vi.advanceTimersByTime(100);
    }
    expect(t.calls).toEqual([]);
    vi.advanceTimersByTime(150);
    expect(t.calls).toEqual(['remeasure']);
    // the matching toggle alone changes nothing about B
    await t.session.update('a', applySettings(s, { matching: false }));
    vi.advanceTimersByTime(250);
    expect(t.calls).toEqual(['remeasure', 'matching:false']);
  });

  it('a stage bypass toggle resets the match at once (and drops a pending remeasure)', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    t.calls.length = 0;
    const dragged = applySettings(base, { params: { tone: { airDb: 5 } } });
    await t.session.update('a', dragged);
    await t.session.update(
      'a',
      applySettings(dragged, { bypass: { tone: true } }),
    );
    expect(t.calls).toEqual(['reset']);
    vi.advanceTimersByTime(1000);
    expect(t.calls).not.toContain('remeasure');
  });

  it('a preset (reset option) resets the match even when it only moves knobs', async () => {
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    t.calls.length = 0;
    await t.session.update(
      'a',
      applySettings(base, { params: { saturation: { driveDb: 24 } } }),
      { reset: true },
    );
    expect(t.calls).toEqual(['reset']);
  });

  it('never resets with matching off', async () => {
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    const off = applySettings(base, { matching: false });
    await t.session.update('a', off);
    t.calls.length = 0;
    await t.session.update('a', applySettings(off, { bypass: { tone: true } }));
    expect(t.calls).toEqual([]);
  });

  it('switching the backing on restarts with the new stem set', async () => {
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    await t.session.update('a', applySettings(base, { backing: true }));
    expect(t.buildChain).toHaveBeenCalledTimes(2);
    expect(t.calls).toContain('load:vocals_lead_150_dry,kick_150');
    expect(t.calls.filter((c) => c === 'setProcessor')).toHaveLength(2);
  });

  it('reports a failure on the demo that caused it', async () => {
    const t = setup();
    t.buildChain.mockRejectedValueOnce(new Error('boom'));
    await t.session.start({ id: 'a', settings: base });
    expect(t.session.getSnapshot()).toMatchObject({
      playing: false,
      error: 'boom',
      errorId: 'a',
    });
  });

  it('A/B and master volume go to the engine', async () => {
    const t = setup();
    await t.session.start({ id: 'a', settings: base });
    t.session.setBypass(true);
    expect(t.engine.setBypass).toHaveBeenLastCalledWith(true);
    expect(t.session.getSnapshot().bypassed).toBe(true);
    t.session.setMasterDb(-20);
    expect(t.engine.setMasterVolumeDb).toHaveBeenLastCalledWith(-20);
  });
});
