import { describe, expect, it, vi } from 'vitest';
import type { BassChain } from '../../audio/bass';
import { createAudioEngine } from '../../audio/engine';
import { SynthMockContext } from '../../audio/synth-mock-context';
import {
  MockGain,
  MockWorkletNode,
} from '../../audio/test-support/mock-audio-context';
import { REMEASURE_DEBOUNCE_MS } from '../../audio/remeasure';
import {
  type GrowlSettings,
  PRESETS,
  applySettings,
  bypassPatch,
} from './model';
import type { RiffClock } from './riff';
import { createGrowlSession } from './session';

const STAGE_INFO = {
  enabled: true,
  matched: true,
  measuring: false,
  trimDb: -2,
};

function fakeChain(ctx: SynthMockContext) {
  const stage = () => ({ remeasure: vi.fn(), setMatchedBypass: vi.fn() });
  return {
    input: new MockGain(ctx),
    output: new MockGain(ctx),
    latencySeconds: 0.001,
    stages: {
      distortion: stage(),
      formant: stage(),
      comb: stage(),
      filter: stage(),
    },
    applyPreset: vi.fn(),
    setParams: vi.fn(),
    setMatchedBypass: vi.fn(),
    getMatchStates: vi.fn(() => ({
      distortion: STAGE_INFO,
      formant: STAGE_INFO,
      comb: STAGE_INFO,
      filter: STAGE_INFO,
    })),
    noteOn: vi.fn(),
    noteOff: vi.fn(),
    dispose: vi.fn(),
  };
}

function setup() {
  const ctx = new SynthMockContext();
  const chain = fakeChain(ctx);
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const clock: RiffClock = {
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { fn, at: now + ms / 1000 };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      const i = timers.indexOf(h as (typeof timers)[0]);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const advance = (s: number) => {
    const to = now + s;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > to) break;
      timers.shift();
      now = t.at;
      t.fn();
    }
    now = to;
  };
  const computeFmTrim = vi.fn(() => ({ trimDb: 4, limited: false }));
  const engine = createAudioEngine({
    limiterModuleUrl: '/limiter.js',
    AudioContextCtor: function () {
      return ctx;
    } as unknown as typeof AudioContext,
    AudioWorkletNodeCtor: MockWorkletNode as unknown as typeof AudioWorkletNode,
    hasUserActivation: () => true,
  });
  const session = createGrowlSession({
    createEngine: () => engine,
    createChain: async () => chain as unknown as BassChain,
    computeFmTrim,
    clock,
    matchTimers: {
      setInterval: () => 1,
      clearInterval: () => {},
      now: () => 0,
    },
  });
  return { ctx, chain, engine, session, computeFmTrim, advance };
}

const FM_LOW: GrowlSettings = { ...PRESETS.fmLow.settings, compare: 'fm' };

describe('growl session', () => {
  it('claims from a gesture: starts the engine, attaches the rig (A/B on B, engine matching off), sends the preset', async () => {
    const { session, engine, chain } = setup();
    expect(session.getSnapshot().status).toBe('off');
    expect(await session.claim('fm', FM_LOW)).toBe(true);
    expect(engine.state).toBe('running');
    expect(engine.bypassed).toBe(false);
    expect(engine.getMatchState().enabled).toBe(false);
    expect(chain.applyPreset).toHaveBeenCalledWith(
      PRESETS.fmLow.settings.chain,
    );
    // only the compared block (FM here, matched offline) is matched; the stages are unity
    expect(chain.setMatchedBypass).toHaveBeenLastCalledWith(false);
    expect(session.getSnapshot()).toMatchObject({ status: 'on', owner: 'fm' });
  });

  it('measures the FM trim at once after a preset, and debounced after a knob drag', async () => {
    const { session, computeFmTrim, advance } = setup();
    await session.claim('fm', FM_LOW);
    expect(session.readouts('fm')!.blocks.fm.measuring).toBe(true);
    advance(0);
    expect(computeFmTrim).toHaveBeenCalledTimes(1);
    const r = session.readouts('fm')!;
    expect(r.blocks.fm).toEqual({
      enabled: true,
      matched: true,
      measuring: false,
      trimDb: 4,
    });
    expect(r.blocks.formant).toEqual(STAGE_INFO);
    expect(r.blocks.sub.enabled).toBe(false);

    let s = FM_LOW;
    for (const index of [2, 3, 4]) {
      s = applySettings(s, { chain: { fm: { index } } });
      session.update('fm', s);
      advance(0.05);
    }
    expect(computeFmTrim).toHaveBeenCalledTimes(1);
    advance(REMEASURE_DEBOUNCE_MS / 1000);
    expect(computeFmTrim).toHaveBeenCalledTimes(2);
    expect(computeFmTrim).toHaveBeenLastCalledWith(s);
  });

  it("a mode switch resets that stage's match; matching off reaches every block", async () => {
    const { session, chain } = setup();
    const s = { ...PRESETS.distSoft.settings, compare: 'distortion' as const };
    await session.claim('d', s);
    expect(chain.stages.distortion.setMatchedBypass).toHaveBeenLastCalledWith(
      true,
    );
    const t = applySettings(s, { chain: { distortion: { mode: 'hard' } } });
    session.update('d', t);
    expect(chain.stages.distortion.remeasure).toHaveBeenCalledWith({
      reset: true,
    });
    const calls = chain.stages.distortion.setMatchedBypass.mock.calls.length;
    session.update('d', applySettings(t, { matching: false }));
    expect(chain.setMatchedBypass).toHaveBeenLastCalledWith(false);
    expect(chain.stages.distortion.setMatchedBypass.mock.calls.length).toBe(
      calls,
    );
    expect(session.readouts('d')!.blocks.fm.enabled).toBe(false);
  });

  it('only the owner can play or change the sound', async () => {
    const { session, chain } = setup();
    await session.claim('a', PRESETS.walkTalk.settings);
    session.update('b', PRESETS.walkSine.settings);
    expect(chain.setParams).not.toHaveBeenCalled();
    expect(session.readouts('b')).toBeNull();
    await session.noteOn('b', PRESETS.walkSine.settings, 55);
    expect(session.getSnapshot().owner).toBe('b');
    expect(chain.noteOn).toHaveBeenLastCalledWith(55);
    const offs = chain.noteOff.mock.calls.length; // the claim released the old owner's note
    session.noteOff('a');
    expect(chain.noteOff.mock.calls.length).toBe(offs);
    session.noteOff('b');
    expect(chain.noteOff).toHaveBeenCalled();
  });

  it('the riff loops through the rig and a held note stops it', async () => {
    const { session, chain, advance } = setup();
    await session.toggleRiff('w', PRESETS.wob8.settings);
    expect(session.getSnapshot().riff).toBe(true);
    advance(2);
    expect(chain.noteOn.mock.calls.length).toBeGreaterThanOrEqual(5);
    await session.noteOn('w', PRESETS.wob8.settings, 41.2);
    expect(session.getSnapshot().riff).toBe(false);
    await session.toggleRiff('w', PRESETS.wob8.settings);
    await session.toggleRiff('w', PRESETS.wob8.settings);
    expect(session.getSnapshot().riff).toBe(false);
  });

  it('a block toggle is a large change for the FM trim', async () => {
    const { session, computeFmTrim, advance } = setup();
    const s = { ...PRESETS.walkTalk.settings, compare: 'fm' as const };
    await session.claim('p', s);
    advance(0);
    session.update('p', applySettings(s, bypassPatch('comb', false)));
    advance(0);
    expect(computeFmTrim).toHaveBeenCalledTimes(2);
  });

  it('plays the resampling loops in sync through the engine, A/B switchable', async () => {
    const { session, ctx } = setup();
    const copied: number[] = [];
    Object.assign(ctx, {
      createBuffer: (_ch: number, length: number, sampleRate: number) => ({
        length,
        sampleRate,
        copyToChannel: (d: Float32Array) => copied.push(d.length),
      }),
    });
    const a = new Float32Array(100).fill(0.1);
    const b = new Float32Array(100).fill(0.2);
    expect(
      await session.playLoops('r', { a, b, gainBDb: -6, hearB: true }),
    ).toBe(true);
    expect(session.getSnapshot()).toMatchObject({ owner: 'r', loops: true });
    expect(copied).toEqual([100, 100]);
    const sources = ctx.nodes.filter((n) => n.kind === 'source') as unknown as {
      loop: boolean;
      startCalls: [number, number | undefined][];
    }[];
    expect(sources).toHaveLength(2);
    expect(sources.every((s) => s.loop)).toBe(true);
    expect(sources[0].startCalls[0][0]).toBe(sources[1].startCalls[0][0]);
    session.setHearB('r', false);
    session.stopLoops('r');
    expect(session.getSnapshot().loops).toBe(false);
  });
});
