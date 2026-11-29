import { describe, expect, it, vi } from 'vitest';
import type { BassChain } from '../../audio/bass';
import { createAudioEngine } from '../../audio/engine';
import {
  MockGain,
  type MockNode,
  MockWorkletNode,
} from '../../audio/test-support/mock-audio-context';
import { SynthMockContext } from '../../audio/synth-mock-context';
import {
  type MatchTimers,
  attachRigToEngine,
  chainPatch,
  createGrowlRig,
} from './graph';
import { PRESETS, applySettings, bypassPatch } from './model';
import { CROSSOVER_Q_DB } from './render';

function fakeChain(ctx: SynthMockContext) {
  const output = new MockGain(ctx);
  const stage = () => ({ remeasure: vi.fn(), setMatchedBypass: vi.fn() });
  const chain = {
    input: new MockGain(ctx),
    output,
    latencySeconds: 48 / 44100,
    stages: {
      distortion: stage(),
      formant: stage(),
      comb: stage(),
      filter: stage(),
    },
    applyPreset: vi.fn(),
    setParams: vi.fn(),
    setMatchedBypass: vi.fn(),
    getMatchStates: vi.fn(),
    noteOn: vi.fn(),
    noteOff: vi.fn(),
    dispose: vi.fn(),
  };
  return chain;
}

function fakeTimers(): MatchTimers & { ticks: (() => void)[] } {
  const ticks: (() => void)[] = [];
  return {
    ticks,
    setInterval: (fn) => {
      ticks.push(fn);
      return ticks.length;
    },
    clearInterval: () => {},
    now: () => 0,
  };
}

async function setup(settings = PRESETS.subFull.settings) {
  const ctx = new SynthMockContext();
  const chain = fakeChain(ctx);
  const rig = await createGrowlRig(
    ctx as unknown as BaseAudioContext,
    settings,
    async () => chain as unknown as BassChain,
    fakeTimers(),
  );
  return { ctx, chain, rig };
}

const gainOf = (n: AudioNode) => (n as unknown as MockGain).gain.value;

describe('growl rig graph', () => {
  it('chain -> fm trim -> dry or high-passed split (+ delayed sine sub) -> out', async () => {
    const { ctx, chain } = await setup();
    const fmTrim = chain.output.outputs[0] as MockNode;
    const kinds = (n: MockNode) => n.outputs.map((o) => o.kind).sort();
    expect(fmTrim.kind).toBe('gain');
    expect(kinds(fmTrim)).toEqual(['biquad', 'biquad', 'gain']); // HP, K-weighting tap, dry
    const hp = ctx.nodes.filter(
      (n) =>
        n.kind === 'biquad' &&
        (n as unknown as BiquadFilterNode).type === 'highpass' &&
        (n as unknown as { Q: { value: number } }).Q.value === CROSSOVER_Q_DB,
    );
    expect(hp).toHaveLength(2);
    expect((hp[0] as unknown as BiquadFilterNode).frequency.value).toBe(120);
    const osc = ctx.nodes.find((n) => n.kind === 'oscillator') as unknown as {
      type: string;
      startCalls: number[];
    };
    expect(osc.type).toBe('sine');
    expect(osc.startCalls).toHaveLength(1);
    const delay = ctx.nodes.find(
      (n) => n.kind === 'delay',
    ) as unknown as DelayNode;
    expect(delay.delayTime.value).toBeCloseTo(48 / 44100, 12);
  });

  it('a bypassed split plays the dry growl (at its trim), an active one the split only', async () => {
    const { chain, rig } = await setup(PRESETS.subFull.settings); // split bypassed
    const fmTrim = chain.output.outputs[0] as MockNode;
    const dry = fmTrim.outputs.find((o) => o.kind === 'gain')!;
    expect(gainOf(dry as unknown as AudioNode)).toBe(1); // trim 0 dB before measuring
    rig.update(applySettings(rig.settings, bypassPatch('sub', false)), false);
    expect(gainOf(dry as unknown as AudioNode)).toBe(0);
  });

  it('the FM trim applies only while the FM is bypassed', async () => {
    const { chain, rig } = await setup(PRESETS.walkSine.settings); // FM bypassed
    const fmTrim = chain.output.outputs[0] as unknown as AudioNode;
    rig.setFmTrimDb(6);
    expect(gainOf(fmTrim)).toBeCloseTo(10 ** (6 / 20), 9);
    rig.update(applySettings(rig.settings, bypassPatch('fm', false)), false);
    rig.setFmTrimDb(6);
    expect(gainOf(fmTrim)).toBe(1);
  });

  it('presets go through applyPreset (which resets the stage trims) and reset the split match', async () => {
    const { chain, rig } = await setup();
    rig.setMatchTarget('sub', true);
    rig.update(PRESETS.walkTalk.settings, true);
    expect(chain.applyPreset).toHaveBeenCalledWith(
      PRESETS.walkTalk.settings.chain,
    );
    expect(rig.subMatchState().measuring).toBe(true);
    expect(rig.subMatchState().trimDb).toBe(0);
  });

  it('a knob drag sends only the changed block', async () => {
    const { chain, rig } = await setup(PRESETS.walkTalk.settings);
    rig.update(
      applySettings(rig.settings, { chain: { comb: { feedback: 0.3 } } }),
      false,
    );
    const patch = chain.setParams.mock.calls[0][0];
    expect(Object.keys(patch)).toEqual(['comb']);
  });

  it('matches only the compared block: the others are plain unity bypasses', async () => {
    const { chain, rig } = await setup();
    rig.setMatchTarget('formant', true);
    expect(chain.setMatchedBypass).toHaveBeenLastCalledWith(false);
    expect(chain.stages.formant.setMatchedBypass).toHaveBeenLastCalledWith(
      true,
    );
    expect(chain.stages.formant.remeasure).toHaveBeenCalledWith({
      reset: true,
    });
    for (const id of ['distortion', 'comb', 'filter'] as const)
      expect(chain.stages[id].setMatchedBypass).not.toHaveBeenCalled();
    expect(rig.subMatchState().enabled).toBe(false);
    rig.setMatchTarget('sub', true);
    expect(rig.subMatchState()).toMatchObject({
      enabled: true,
      measuring: true,
    });
    rig.setMatchTarget(null, true);
    expect(rig.subMatchState().enabled).toBe(false);
    rig.setMatchTarget('formant', false);
    expect(chain.stages.formant.setMatchedBypass).toHaveBeenCalledTimes(1);
  });

  it('notes reach the chain and re-pitch the sine sub', async () => {
    const { ctx, chain, rig } = await setup();
    rig.noteOn(55);
    expect(chain.noteOn).toHaveBeenCalledWith(55);
    const osc = ctx.nodes.find((n) => n.kind === 'oscillator') as unknown as {
      frequency: { value: number };
    };
    expect(osc.frequency.value).toBe(55);
    rig.noteOff();
    expect(chain.noteOff).toHaveBeenCalled();
    rig.dispose();
    expect(chain.dispose).toHaveBeenCalled();
  });
});

describe('chainPatch', () => {
  it('is empty for equal settings and names only what changed', () => {
    const a = PRESETS.walkTalk.settings.chain;
    expect(chainPatch(a, a)).toEqual({});
    const b = applySettings(PRESETS.walkTalk.settings, {
      chain: { levelDb: -3, filter: { cutoffHz: 900 } },
    }).chain;
    expect(Object.keys(chainPatch(a, b)).sort()).toEqual(['filter', 'levelDb']);
  });
});

describe('attachRigToEngine', () => {
  it('plugs the rig into the processor slot, with the A/B on B and engine matching off; detach restores them', async () => {
    const ctx = new SynthMockContext();
    const engine = createAudioEngine({
      limiterModuleUrl: '/limiter.js',
      AudioContextCtor: function () {
        return ctx;
      } as unknown as typeof AudioContext,
      AudioWorkletNodeCtor:
        MockWorkletNode as unknown as typeof AudioWorkletNode,
      hasUserActivation: () => true,
    });
    const { rig } = await (async () => {
      const chain = fakeChain(ctx);
      return {
        rig: await createGrowlRig(
          ctx as unknown as BaseAudioContext,
          PRESETS.walkTalk.settings,
          async () => chain as unknown as BassChain,
          fakeTimers(),
        ),
      };
    })();
    expect(() => attachRigToEngine(engine, rig)).toThrow(/Start the engine/);
    await engine.start();
    engine.setBypass(true);
    const detach = attachRigToEngine(engine, rig);
    expect(engine.bypassed).toBe(false);
    expect(engine.getMatchState().enabled).toBe(false);
    detach();
    expect(engine.bypassed).toBe(true);
    expect(engine.getMatchState().enabled).toBe(true);
  });
});
