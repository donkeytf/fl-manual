// Session wiring with a mock engine and the mock AudioContext: gesture-first start, Song A
// only, the chain (3 band compressors inserted in the LR4 splitter plus one single-band
// compressor, zero latency), control changes routed to the right node, remeasure() after a
// change, and matching paused while a band is soloed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioEngine } from '../../audio/engine';
import type { Manifest } from '../../audio/manifest';
import type { CompressorHandle } from '../../audio/compressor-node';
import { REMEASURE_DEBOUNCE_MS } from '../../audio/remeasure';
import {
  MockAudioContext,
  MockBiquad,
  MockGain,
  MockNode,
} from '../../audio/test-support/mock-audio-context';
import { soloOnly } from './demos';
import { applyPatch, defaultSettings } from './model';
import { createMultibandSession } from './session';

const MANIFEST: Manifest = {
  stems: (
    [
      ['drums_140', 'A', 140],
      ['bass_140', 'A', 140],
      ['synths_140_wet', 'A', 140],
      ['kick_140', 'A', 140],
      ['vocals_lead_150_dry', 'B', 150],
    ] as const
  ).map(([id, song, bpm]) => ({
    id,
    file: `${id}.flac`,
    song,
    bpm,
    bars: 8,
    barsConfirmed: true,
    lengthSamples: 604800,
    sampleRate: 44100,
    channels: 2,
    dryWet: 'dry',
    peakDbfs: -6,
    gainDb: 0,
  })),
};

type MockComp = CompressorHandle & {
  setParams: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  opts: Record<string, unknown>;
};

function setup(manifest: Manifest = MANIFEST) {
  const ctx = new MockAudioContext({ sampleRate: 44100 });
  ctx.state = 'running';
  const calls: string[] = [];
  let loaded: { id: string }[] = [];
  let state: AudioEngine['state'] = 'idle';
  let processor: unknown = null;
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
    setProcessor: vi.fn((p: unknown) => {
      calls.push('setProcessor');
      processor = p;
    }),
    setBypass: vi.fn(),
    setMatchingEnabled: vi.fn((on: boolean) => calls.push(`matching:${on}`)),
    setMasterVolumeDb: vi.fn(),
    remeasure: vi.fn(() => calls.push('remeasure')),
    getMatchState: () => ({
      enabled: true,
      matched: true,
      measuring: false,
      gainDb: 1.5,
      targetDb: 1.5,
    }),
  } as unknown as AudioEngine;
  const comps: MockComp[] = [];
  const createCompressor = vi.fn(
    async (_c: unknown, opts: Record<string, unknown>) => {
      const node = new MockNode(ctx, 'compressor');
      const h = {
        node,
        input: node,
        output: node,
        latencySeconds: 0,
        params: {},
        opts,
        meter: {
          gainReductionDb: -(comps.length + 1),
          inputPeakDb: -10,
          outputPeakDb: -14,
          sidechainActive: false,
        },
        setParams: vi.fn(),
        connectSidechain: vi.fn(),
        disconnectSidechain: vi.fn(),
        dispose: vi.fn(),
      };
      comps.push(h as unknown as MockComp);
      return h as unknown as CompressorHandle;
    },
  );
  const session = createMultibandSession({
    createEngine: () => engine,
    createCompressor,
    loadManifest: async () => manifest,
    audioBase: () => '/audio/',
  });
  return {
    session,
    engine,
    ctx,
    calls,
    comps,
    createCompressor,
    processor: () => processor as Record<string, unknown> | null,
  };
}

const settings = defaultSettings();

afterEach(() => {
  vi.useRealTimers();
});

describe('multiband session', () => {
  it('starts the engine first, loads the Song A mix, installs the chain and plays', async () => {
    const t = setup();
    await t.session.toggle({ id: 'a', source: 'mix', settings });
    expect(t.calls[0]).toBe('start');
    expect(t.calls).toEqual([
      'start',
      'stop',
      'load:drums_140,bass_140,synths_140_wet',
      'setProcessor',
      'matching:true',
      'play',
    ]);
    expect(t.session.getSnapshot()).toMatchObject({
      activeId: 'a',
      playing: true,
      error: null,
    });
  });

  it('builds 3 band compressors and 1 single compressor, all with zero lookahead', async () => {
    const t = setup();
    await t.session.start({ id: 'a', source: 'mix', settings });
    expect(t.createCompressor).toHaveBeenCalledTimes(4);
    for (const c of t.comps) {
      expect(c.opts.lookaheadMs).toBe(0);
      expect(c.opts.sidechain).toBe(false);
      expect(c.opts.kneeDb).toBe(6);
    }
    const p = t.processor();
    expect(p?.latencySeconds).toBe(0);
    // each band compressor sits between a band output and its mask
    const biquads = t.ctx.nodes.filter((n) => n instanceof MockBiquad);
    expect(biquads.length).toBeGreaterThan(0);
    for (const c of t.comps.slice(0, 3)) {
      const into = t.ctx.nodes.filter((n) =>
        n.outputs.includes(c.input as never),
      );
      expect(into, 'one band output feeds the compressor').toHaveLength(1);
      expect(c.output as unknown as MockNode).toBeInstanceOf(MockNode);
      expect((c.output as unknown as MockNode).outputs[0]).toBeInstanceOf(
        MockGain,
      );
    }
    // the single compressor is fed by the chain input directly
    const input = p?.input as MockNode;
    expect(input.outputs).toContain(t.comps[3].input);
  });

  it('routes control changes to the right node and remeasures after the last one', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.session.start({ id: 'a', source: 'mix', settings });
    const next = applyPatch(settings, {
      bands: [{}, { thresholdDb: -40 }, {}],
    });
    t.session.update('a', next);
    expect(t.comps[1].setParams).toHaveBeenCalledWith(
      expect.objectContaining({ thresholdDb: -40, kneeDb: 6 }),
    );
    expect(t.comps[0].setParams).not.toHaveBeenCalled();
    expect(t.comps[3].setParams).not.toHaveBeenCalled();
    expect(t.calls).not.toContain('remeasure');
    vi.advanceTimersByTime(REMEASURE_DEBOUNCE_MS + 1);
    expect(t.calls.filter((c) => c === 'remeasure')).toHaveLength(1);
  });

  it('moves a crossover on every stage of that crossover', async () => {
    const t = setup();
    await t.session.start({ id: 'a', source: 'mix', settings });
    t.session.update(
      'a',
      applyPatch(settings, { crossovers: [undefined, 4000] }),
    );
    const moved = t.ctx.nodes
      .filter((n): n is MockBiquad => n instanceof MockBiquad)
      .filter((b) => b.frequency.events.some((e) => e.value === 4000));
    // c1 of a 3-band split: LP·LP (mid band), HP·HP (high band), AP (low band)
    expect(moved).toHaveLength(5);
  });

  it('switches mode by crossfading, without rebuilding the chain', async () => {
    const t = setup();
    await t.session.start({ id: 'a', source: 'mix', settings });
    const before = t.createCompressor.mock.calls.length;
    t.session.update('a', applyPatch(settings, { mode: 'single' }));
    expect(t.createCompressor.mock.calls.length).toBe(before);
    expect(t.calls.filter((c) => c === 'setProcessor')).toHaveLength(1);
    const output = t.processor()?.output as MockNode;
    const feeders = t.ctx.nodes.filter(
      (n): n is MockGain => n instanceof MockGain && n.outputs.includes(output),
    );
    expect(feeders.map((g) => g.gain.value).sort()).toEqual([0, 1]);
  });

  it('a mode switch or a preset resets the match to 0 dB at once; a knob drag holds it', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.session.start({ id: 'a', source: 'mix', settings });
    const rm = t.engine.remeasure as unknown as ReturnType<typeof vi.fn>;
    const single = applyPatch(settings, { mode: 'single' });
    t.session.update('a', single);
    expect(rm).toHaveBeenLastCalledWith({ reset: true });
    const preset = applyPatch(single, { single: { ratio: 10 } });
    t.session.update('a', preset, { reset: true });
    expect(rm).toHaveBeenCalledTimes(2);
    expect(rm).toHaveBeenLastCalledWith({ reset: true });
    // a knob drag: debounced, and the held gain is kept (no reset option)
    t.session.update('a', applyPatch(preset, { single: { ratio: 11 } }));
    expect(rm).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(REMEASURE_DEBOUNCE_MS + 1);
    expect(rm).toHaveBeenCalledTimes(3);
    expect(rm.mock.calls[2]).toEqual([]);
  });

  it('a source change rebuilds the chain, which resets the match (setProcessor)', async () => {
    const t = setup();
    await t.session.start({ id: 'a', source: 'mix', settings });
    await t.session.start({ id: 'a', source: 'bass_140', settings });
    expect(t.calls.filter((c) => c === 'setProcessor')).toHaveLength(2);
    expect(t.calls.indexOf('load:bass_140')).toBeLessThan(
      t.calls.lastIndexOf('setProcessor'),
    );
  });

  it('applies settings changed while Play was still loading', async () => {
    const t = setup();
    const playing = t.session.start({ id: 'a', source: 'mix', settings });
    expect(t.session.getSnapshot().loadingId).toBe('a');
    const late = applyPatch(settings, {
      mode: 'single',
      bands: [{ thresholdDb: -40 }, {}, {}],
    });
    t.session.update('a', late, { reset: true });
    await playing;
    expect(t.comps[0].setParams).toHaveBeenCalledWith(
      expect.objectContaining({ thresholdDb: -40 }),
    );
    const output = t.processor()?.output as MockNode;
    const feeders = t.ctx.nodes.filter(
      (n): n is MockGain => n instanceof MockGain && n.outputs.includes(output),
    );
    // the single path is now the one you hear
    expect(feeders.map((g) => g.gain.value).sort()).toEqual([0, 1]);
    expect(t.engine.remeasure).toHaveBeenCalledWith({ reset: true });
  });

  it('pauses matching while a band is soloed and resumes it after', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.session.start({ id: 'a', source: 'mix', settings });
    const solo = applyPatch(settings, { bands: soloOnly(0) });
    t.session.update('a', solo);
    expect(t.calls.at(-1)).toBe('matching:false');
    vi.advanceTimersByTime(1000);
    expect(t.calls).not.toContain('remeasure');
    t.session.update('a', applyPatch(solo, { bands: soloOnly(-1) }));
    expect(t.calls.at(-1)).toBe('matching:true');
  });

  it('reports per-band and single gain reduction, the match and the limiter', async () => {
    const t = setup();
    expect(t.session.readouts('a')).toBeNull();
    await t.session.start({ id: 'a', source: 'drums_140', settings });
    expect(t.session.readouts('a')).toEqual({
      bandGrDb: [-1, -2, -3],
      singleGrDb: -4,
      match: expect.objectContaining({ matched: true, gainDb: 1.5 }),
      limiterDb: -0.5,
    });
    expect(t.session.readouts('other')).toBeNull();
  });

  it('only one demo owns the engine; another demo’s update is ignored', async () => {
    const t = setup();
    await t.session.start({ id: 'a', source: 'mix', settings });
    await t.session.start({ id: 'b', source: 'bass_140', settings });
    expect(t.session.getSnapshot().activeId).toBe('b');
    expect(t.calls).toContain('load:bass_140');
    // the previous chain was replaced through setProcessor (which disposes it)
    expect(t.calls.filter((c) => c === 'setProcessor')).toHaveLength(2);
    t.session.update('a', applyPatch(settings, { mode: 'single' }));
    for (const c of t.comps) expect(c.setParams).not.toHaveBeenCalled();
    t.session.stop('b');
    expect(t.session.getSnapshot().playing).toBe(false);
  });

  it('refuses to play a stem the manifest marks as Song B, and shows the error', async () => {
    const bad: Manifest = {
      stems: MANIFEST.stems.map((s) =>
        s.id === 'synths_140_wet' ? { ...s, song: 'B' as const } : s,
      ),
    };
    const t = setup(bad);
    await t.session.start({ id: 'a', source: 'mix', settings });
    const snap = t.session.getSnapshot();
    expect(snap.playing).toBe(false);
    expect(snap.errorId).toBe('a');
    expect(snap.error).toMatch(/Song A and Song B never play together/);
    expect(t.engine.loadStems).not.toHaveBeenCalled();
  });
});
