import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAudioEngine } from '../../audio/engine';
import type { GlitchChain } from '../../audio/glitch-graph';
import type { Manifest } from '../../audio/manifest';
import { REMEASURE_DEBOUNCE_MS } from '../../audio/remeasure';
import {
  MockAudioContext,
  MockBuffer,
  MockGain,
  MockNode,
  MockWorkletNode,
  fakeStemFetch,
} from '../../audio/test-support/mock-audio-context';
import { initialSettings } from './demos';
import { growlAwareFetch, growlStemInfo } from './growl-source';
import {
  GROWL_STEM_ID,
  PRESETS,
  SYNTHS_STEM,
  applySettings,
  presetSettings,
} from './model';
import { createGlitchSession, stepAt } from './session';

class Ctx extends MockAudioContext {
  constructor() {
    super({ sampleRate: 44100 });
  }
  createChannelMerger() {
    return new MockNode(this, 'merger');
  }
  async decodeAudioData() {
    return new MockBuffer(604800, this.sampleRate);
  }
}

const SYNTHS = {
  id: SYNTHS_STEM,
  file: `${SYNTHS_STEM}.flac`,
  song: 'A' as const,
  bpm: 140,
  bars: 8,
  barsConfirmed: true,
  lengthSamples: 604800,
  sampleRate: 44100,
  channels: 2,
  dryWet: 'wet',
  peakDbfs: -6,
  gainDb: 0,
};
const VOCALS_B = {
  ...SYNTHS,
  id: 'vocals_150_wet',
  file: 'vocals_150_wet.flac',
  song: 'B' as const,
  bpm: 150,
};

function fakeChain(ctx: Ctx) {
  return {
    input: new MockGain(ctx),
    output: new MockGain(ctx),
    latencySeconds: 0,
    applyPreset: vi.fn(),
    setTransportStart: vi.fn(),
    syncToEngine: vi.fn(),
    dispose: vi.fn(),
  };
}

function setup() {
  const ctx = new Ctx();
  const chain = fakeChain(ctx);
  const fetched: string[] = [];
  const engine = createAudioEngine({
    limiterModuleUrl: '/limiter.js',
    AudioContextCtor: function () {
      return ctx;
    } as unknown as typeof AudioContext,
    AudioWorkletNodeCtor: MockWorkletNode as unknown as typeof AudioWorkletNode,
    hasUserActivation: () => true,
    fetch: growlAwareFetch(
      fakeStemFetch(604800, fetched) as unknown as typeof fetch,
      () => new Float32Array(75600),
    ),
  });
  const manifest: Manifest = { stems: [SYNTHS, VOCALS_B] };
  const createChain = vi.fn(async () => chain as unknown as GlitchChain);
  const session = createGlitchSession({
    createEngine: () => engine,
    createChain,
    loadManifest: async () => manifest,
    audioBase: () => '/audio/',
    growlStem: () => growlStemInfo(75600),
  });
  return { ctx, chain, engine, session, createChain, fetched };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('glitch session', () => {
  it('starts from a gesture: loads only the Song A synths stem, attaches the rig, keeps matching ON, plays', async () => {
    const { session, engine, chain, fetched } = setup();
    const s = initialSettings('stutter');
    await session.start('stutter', s);
    expect(engine.state).toBe('running');
    expect(engine.loadedStems.map((x) => x.id)).toEqual([SYNTHS_STEM]);
    expect(fetched).toEqual([`/audio/${SYNTHS_STEM}.flac`]);
    expect(engine.getMatchState().enabled).toBe(true);
    expect(engine.getMatchState().measuring).toBe(true);
    expect(chain.applyPreset).toHaveBeenLastCalledWith(s.chain);
    expect(engine.isPlaying).toBe(true);
    expect(session.getSnapshot()).toMatchObject({
      activeId: 'stutter',
      playing: true,
      error: null,
    });
  });

  it('follows the transport: play posts bar 1 to the glitch stages, stop clears it', async () => {
    const { session, engine, chain } = setup();
    await session.start('stutter', initialSettings('stutter'));
    expect(chain.setTransportStart).toHaveBeenLastCalledWith(
      engine.transportStartTime,
    );
    session.stop('stutter');
    expect(chain.setTransportStart).toHaveBeenLastCalledWith(null);
  });

  it('a preset re-measures from 0 dB at once; a knob drag re-measures debounced, holding the gain', async () => {
    const { session, engine } = setup();
    const s = initialSettings('stutter');
    await session.start('stutter', s);
    const remeasure = vi.spyOn(engine, 'remeasure');
    await session.update('stutter', presetSettings(PRESETS.stutterRoll, s), {
      reset: true,
    });
    expect(remeasure).toHaveBeenLastCalledWith({ reset: true });
    remeasure.mockClear();
    await session.update(
      'stutter',
      applySettings(s, { chain: { stutter: { decayDb: 4 } } }),
    );
    expect(remeasure).not.toHaveBeenCalled();
    vi.advanceTimersByTime(REMEASURE_DEBOUNCE_MS + 1);
    expect(remeasure).toHaveBeenCalledTimes(1);
    expect(remeasure.mock.calls[0]).toEqual([]);
  });

  it('a source change loads the growl bounce (from memory) and re-measures from 0 dB', async () => {
    const { session, engine, fetched, createChain } = setup();
    const s = initialSettings('granular');
    await session.start('granular', s);
    const remeasure = vi.spyOn(engine, 'remeasure');
    await session.update('granular', applySettings(s, { source: 'growl' }), {
      reset: true,
    });
    expect(engine.loadedStems.map((x) => x.id)).toEqual([GROWL_STEM_ID]);
    expect(fetched).toEqual([`/audio/${SYNTHS_STEM}.flac`]); // the growl never hits the network
    expect(remeasure).toHaveBeenCalledWith({ reset: true });
    expect(engine.isPlaying).toBe(true);
    expect(createChain).toHaveBeenCalledTimes(1); // the rig is reused
  });

  it('matching off switches the engine match off and stops re-measuring', async () => {
    const { session, engine } = setup();
    const s = initialSettings('playground');
    await session.start('playground', s);
    await session.update('playground', applySettings(s, { matching: false }));
    expect(engine.getMatchState().enabled).toBe(false);
  });

  it('only one demo plays: starting another stops the first and resets the A/B to B', async () => {
    const { session, engine } = setup();
    await session.start('stutter', initialSettings('stutter'));
    session.setBypass(true);
    expect(engine.bypassed).toBe(true);
    await session.start('crush', initialSettings('crush'));
    expect(session.getSnapshot()).toMatchObject({
      activeId: 'crush',
      playing: true,
      bypassed: false,
    });
    expect(engine.bypassed).toBe(false);
    expect(session.readouts('stutter')).toBeNull();
    expect(session.readouts('crush')).not.toBeNull();
  });

  it('updates sent while loading are applied after the start', async () => {
    const { session, chain } = setup();
    const s = initialSettings('stutter');
    const p = session.start('stutter', s);
    const late = applySettings(s, { chain: { stutter: { repeats: 3 } } });
    await session.update('stutter', late);
    await p;
    expect(chain.applyPreset).toHaveBeenLastCalledWith(late.chain);
  });

  it.each(['replaced', 'closed'] as const)(
    'when the engine slot is %s: the transport listener goes first, then the chain is disposed',
    async (how) => {
      const { session, engine, chain, createChain } = setup();
      const log: string[] = [];
      const orig = engine.onTransportChange.bind(engine);
      vi.spyOn(engine, 'onTransportChange').mockImplementation((fn) => {
        const off = orig(fn);
        return () => {
          log.push('unfollow');
          off();
        };
      });
      chain.dispose.mockImplementation(() => log.push('dispose'));
      await session.start('stutter', initialSettings('stutter'));
      if (how === 'replaced') engine.setProcessor(null);
      else await engine.close();
      expect(log.slice(0, 2)).toEqual(['unfollow', 'dispose']);
      if (how === 'replaced') {
        // a disposed rig never hears the transport again, and the next start builds a new one
        chain.setTransportStart.mockClear();
        engine.play();
        expect(chain.setTransportStart).not.toHaveBeenCalled();
        await session.start('stutter', initialSettings('stutter'));
        expect(createChain).toHaveBeenCalledTimes(2);
      }
    },
  );

  it('a failed start shows the error on its own demo', async () => {
    const { session, createChain } = setup();
    createChain.mockRejectedValueOnce(new Error('worklet failed'));
    await session.start('stutter', initialSettings('stutter'));
    expect(session.getSnapshot()).toMatchObject({
      errorId: 'stutter',
      error: 'worklet failed',
      playing: false,
    });
  });
});

describe('playhead step', () => {
  it('counts 1/16 steps from bar 1 at 140 bpm and wraps every bar', () => {
    const step = 60 / 140 / 4;
    expect(stepAt(0.5, 1, 140)).toBeNull();
    expect(stepAt(1, 1, 140)).toBe(0);
    expect(stepAt(1 + step * 5.5, 1, 140)).toBe(5);
    expect(stepAt(1 + step * 17.2, 1, 140)).toBe(1);
    expect(stepAt(3, null, 140)).toBeNull();
  });
});
