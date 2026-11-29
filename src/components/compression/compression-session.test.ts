// Session wiring with a mock engine and AudioContext: one owner at a time, gesture-first
// start, the song rule, and the sidechain chain (bass compressed, kick keyed and heard).
import { describe, expect, it, vi } from 'vitest';
import type { AudioEngine } from '../../audio/engine';
import type { Manifest } from '../../audio/manifest';
import type { CompressorHandle } from '../../audio/compressor-node';
import { DEFAULT_SETTINGS, applySettings } from './model';
import { START_DELAY_SEC, createCompressionSession } from './session';

class Param {
  value = 0;
  setTargetAtTime = vi.fn((v: number) => {
    this.value = v;
  });
  setValueAtTime = vi.fn();
  cancelScheduledValues = vi.fn();
  linearRampToValueAtTime = vi.fn();
}

class Node {
  readonly kind: string;
  connections: { to: unknown; out?: number; in?: number }[] = [];
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(to: unknown, out?: number, input?: number) {
    this.connections.push({ to, out, in: input });
    return to;
  }
  disconnect() {
    this.connections = [];
  }
}

class Gain extends Node {
  gain = new Param();
  constructor() {
    super('gain');
  }
}
class Delay extends Node {
  delayTime = new Param();
  constructor() {
    super('delay');
  }
}
class Analyser extends Node {
  fftSize = 2048;
  constructor() {
    super('analyser');
  }
  getFloatTimeDomainData(buf: Float32Array) {
    buf.fill(0.5);
  }
}
class Source extends Node {
  buffer: unknown = null;
  loop = false;
  loopStart = -1;
  loopEnd = -1;
  start = vi.fn();
  stop = vi.fn();
  constructor() {
    super('source');
  }
}

function mockCtx() {
  const sources: Source[] = [];
  return {
    currentTime: 3,
    sampleRate: 44100,
    sources,
    createGain: () => new Gain(),
    createDelay: () => new Delay(),
    createAnalyser: () => new Analyser(),
    createBufferSource: () => {
      const s = new Source();
      sources.push(s);
      return s;
    },
  };
}

const MANIFEST: Manifest = {
  stems: [
    ['drums_140', 'A', 140],
    ['kick_140', 'A', 140],
    ['bass_140', 'A', 140],
    ['vocals_lead_150_dry', 'B', 150],
  ].map(([id, song, bpm]) => ({
    id: id as string,
    file: `${id}.wav`,
    song: song as 'A' | 'B',
    bpm: bpm as number,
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

function setup() {
  const ctx = mockCtx();
  const calls: string[] = [];
  let loaded: { id: string }[] = [];
  let state: AudioEngine['state'] = 'idle';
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
      return loaded.length ? { loopSeconds: 604800 / 44100 } : null;
    },
    limiterReductionDb: 0,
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
    setMatchingEnabled: vi.fn(),
    setMasterVolumeDb: vi.fn(),
    remeasure: vi.fn(() => calls.push('remeasure')),
    getMatchState: () => ({
      enabled: true,
      matched: true,
      measuring: false,
      gainDb: 1,
      targetDb: 1,
    }),
  } as unknown as AudioEngine;
  const comps: (CompressorHandle & { sc: unknown })[] = [];
  const createCompressor = vi.fn(
    async (_c: unknown, opts: { lookaheadMs?: number }) => {
      const node = new Node('compressor');
      const h = {
        node,
        input: node,
        output: node,
        latencySeconds:
          Math.round(((opts.lookaheadMs ?? 0) * 44100) / 1000) / 44100,
        params: {},
        meter: {
          gainReductionDb: -4,
          inputPeakDb: -10,
          outputPeakDb: -14,
          sidechainActive: false,
        },
        sc: null as unknown,
        setParams: vi.fn(),
        connectSidechain(src: unknown) {
          h.sc = src;
        },
        disconnectSidechain: vi.fn(),
        dispose: vi.fn(),
      };
      comps.push(h as unknown as CompressorHandle & { sc: unknown });
      return h as unknown as CompressorHandle;
    },
  );
  const decodeFile = vi.fn(
    async (_c: unknown, url: string) => ({ url }) as unknown as AudioBuffer,
  );
  const session = createCompressionSession({
    createEngine: () => engine,
    createCompressor,
    loadManifest: async () => MANIFEST,
    audioBase: () => '/audio/',
    decodeFile,
  });
  return { session, engine, ctx, calls, comps, createCompressor, decodeFile };
}

const settings = applySettings({ ...DEFAULT_SETTINGS }, {});

describe('compression session', () => {
  it('starts the engine before anything else, then loads, installs and plays', async () => {
    const t = setup();
    await t.session.toggle({
      id: 'a',
      source: { stem: 'drums_140' },
      settings,
    });
    expect(t.calls[0]).toBe('start');
    expect(t.calls).toContain('load:drums_140');
    expect(t.calls.indexOf('setProcessor')).toBeLessThan(
      t.calls.indexOf('play'),
    );
    expect(t.session.getSnapshot()).toMatchObject({
      activeId: 'a',
      playing: true,
    });
    expect(t.session.readouts('a')?.grDb).toBe(-4);
    expect(t.session.readouts('b')).toBeNull();
  });

  it('only one demo plays at a time: starting another stops the first', async () => {
    const t = setup();
    await t.session.start({ id: 'a', source: { stem: 'drums_140' }, settings });
    t.calls.length = 0;
    await t.session.start({
      id: 'b',
      source: { stem: 'vocals_lead_150_dry' },
      settings,
    });
    expect(t.calls[0]).toBe('stop');
    expect(t.calls).toContain('load:vocals_lead_150_dry');
    expect(t.session.getSnapshot().activeId).toBe('b');
    await t.session.toggle({
      id: 'b',
      source: { stem: 'vocals_lead_150_dry' },
      settings,
    });
    expect(t.session.getSnapshot().playing).toBe(false);
  });

  it('refuses a key stem from the other song before loading anything', async () => {
    const t = setup();
    await t.session.start({
      id: 'x',
      source: { stem: 'vocals_lead_150_dry', keyStem: 'kick_140' },
      settings,
    });
    expect(t.engine.loadStems).not.toHaveBeenCalled();
    expect(t.session.getSnapshot().error).toMatch(/different songs/);
  });

  it('sidechain: compresses its own bass copy, keys it with the kick, and plays both in sync', async () => {
    const t = setup();
    await t.session.start({
      id: 'sc',
      source: { stem: 'bass_140', keyStem: 'kick_140' },
      settings,
    });
    expect(t.calls).toContain('load:bass_140,kick_140'); // A = the dry full mix
    expect(t.decodeFile.mock.calls.map((c) => c[1])).toEqual([
      '/audio/bass_140.wav',
      '/audio/kick_140.wav',
    ]);
    const comp = t.comps[0];
    expect(comp.sc).toBeTruthy(); // kick gain feeds the sidechain input
    const [bassSrc, kickSrc] = t.ctx.sources;
    // stopping fades the own sources out over ~15 ms before the hard stop (no click)
    t.session.stop('sc');
    expect(bassSrc.stop).toHaveBeenCalledWith(expect.closeTo(3.02, 5));
    expect((bassSrc.buffer as { url: string }).url).toMatch(/bass/);
    expect((kickSrc.buffer as { url: string }).url).toMatch(/kick/);
    // the bass copy feeds a gain that goes into compressor input 0
    const bassIn = bassSrc.connections[0].to as Node;
    expect(
      bassIn.connections.some((c) => c.to === comp.node && c.in === 0),
    ).toBe(true);
    // the kick is keyed and heard, never fed to compressor input 0
    const keyGain = kickSrc.connections[0].to as Node;
    expect(keyGain).toBe(comp.sc);
    expect(keyGain.connections.some((c) => c.to === comp.node)).toBe(false);
    for (const s of [bassSrc, kickSrc]) {
      expect(s.start).toHaveBeenCalledWith(3 + START_DELAY_SEC, 0);
      expect(s.loop).toBe(true);
      expect(s.loopEnd).toBeCloseTo(604800 / 44100, 9);
    }
  });

  it('applies parameter changes as a diff, and rebuilds the node when lookahead changes', async () => {
    const t = setup();
    await t.session.start({ id: 'a', source: { stem: 'drums_140' }, settings });
    await t.session.update('a', applySettings(settings, { ratio: 8 }));
    expect(t.comps[0].setParams).toHaveBeenCalledWith({ ratio: 8 });
    await t.session.update(
      'a',
      applySettings(settings, { ratio: 8, lookaheadMs: 5 }),
    );
    expect(t.createCompressor).toHaveBeenCalledTimes(2);
    expect(t.createCompressor.mock.calls[1][1]).toMatchObject({
      lookaheadMs: 5,
    });
    expect(t.calls.filter((c) => c === 'setProcessor')).toHaveLength(2);
    // updates for a demo that does not own the engine are ignored
    await t.session.update('other', applySettings(settings, { ratio: 2 }));
    expect(t.comps[1].setParams).not.toHaveBeenCalled();
  });

  it('re-measures the loudness match once, 250 ms after the last parameter change', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      await t.session.start({
        id: 'a',
        source: { stem: 'drums_140' },
        settings,
      });
      for (const ratio of [3, 4, 5, 6]) {
        await t.session.update('a', applySettings(settings, { ratio }));
        vi.advanceTimersByTime(100);
      }
      expect(t.calls).not.toContain('remeasure');
      vi.advanceTimersByTime(150);
      expect(t.calls.filter((c) => c === 'remeasure')).toHaveLength(1);
      // a mix change counts too; the matching toggle alone does not
      await t.session.update(
        'a',
        applySettings(settings, { ratio: 6, mix: 0.5 }),
      );
      vi.advanceTimersByTime(250);
      expect(t.calls.filter((c) => c === 'remeasure')).toHaveLength(2);
      await t.session.update(
        'a',
        applySettings(settings, { ratio: 6, mix: 0.5, matching: false }),
      );
      vi.advanceTimersByTime(250);
      expect(t.calls.filter((c) => c === 'remeasure')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('parallel mix sets the wet and dry gains', async () => {
    const t = setup();
    await t.session.start({
      id: 'p',
      source: { stem: 'drums_140' },
      settings: applySettings(settings, { mix: 0.25 }),
    });
    const comp = t.comps[0];
    const wet = (comp.node as unknown as Node).connections[0].to as Gain;
    expect(wet.gain.value).toBe(0.25);
    await t.session.update('p', applySettings(settings, { mix: 0.75 }));
    expect(wet.gain.setTargetAtTime).toHaveBeenCalledWith(
      0.75,
      3,
      expect.any(Number),
    );
  });

  it('a preset resets the loudness match to 0 dB at once; a knob change holds it', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      await t.session.start({
        id: 'a',
        source: { stem: 'drums_140' },
        settings,
      });
      const rm = t.engine.remeasure as unknown as ReturnType<typeof vi.fn>;
      await t.session.update('a', applySettings(settings, { ratio: 30 }), {
        reset: true,
      });
      expect(rm).toHaveBeenCalledTimes(1);
      expect(rm).toHaveBeenLastCalledWith({ reset: true });
      await t.session.update('a', applySettings(settings, { ratio: 20 }));
      expect(rm).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(300);
      expect(rm).toHaveBeenCalledTimes(2);
      expect(rm.mock.calls[1]).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies settings changed while Play was still loading', async () => {
    const t = setup();
    const playing = t.session.start({
      id: 'a',
      source: { stem: 'drums_140' },
      settings,
    });
    expect(t.session.getSnapshot().loadingId).toBe('a');
    await t.session.update('a', applySettings(settings, { thresholdDb: -40 }));
    await playing;
    expect(t.comps[0].setParams).toHaveBeenCalledWith(
      expect.objectContaining({ thresholdDb: -40 }),
    );
  });
});
