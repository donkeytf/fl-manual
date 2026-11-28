import { describe, expect, it } from 'vitest';
import {
  bandPaths,
  stageCoefficients,
  toWebAudioBiquad,
  webAudioBiquadCoefficients,
} from './bands-core';
import { createBandSplitter } from './bands-node';
import { createAudioEngine } from './engine';
import {
  MockAudioContext,
  MockBiquad,
  MockGain,
  MockNode,
  MockWorkletNode,
} from './test-support/mock-audio-context';

function setup(sampleRate = 44100) {
  const ctx = new MockAudioContext({ sampleRate });
  return { ctx, asCtx: ctx as unknown as BaseAudioContext };
}

/** All node paths from `from` to `to` in the mock graph (it must be a tree, so one path). */
function paths(from: MockNode, to: MockNode): MockNode[][] {
  if (from === to) return [[to]];
  const out: MockNode[][] = [];
  for (const next of from.outputs)
    for (const p of paths(next, to)) out.push([from, ...p]);
  return out;
}

function biquadsOnPath(from: unknown, to: unknown) {
  const ps = paths(from as MockNode, to as MockNode);
  expect(ps).toHaveLength(1);
  return ps[0]
    .filter((n): n is MockBiquad => n instanceof MockBiquad)
    .map((b) => ({ type: b.type, frequency: b.frequency.value, Q: b.Q.value }));
}

describe('createBandSplitter', () => {
  it('fits engine.setProcessor(): input/output nodes, latency 0, dispose', () => {
    const { asCtx } = setup();
    const s = createBandSplitter(asCtx, { crossovers: [120, 1000, 5000] });
    expect(s.latencySeconds).toBe(0);
    expect(s.input).toBeInstanceOf(MockGain);
    expect(s.output).toBeInstanceOf(MockGain);
    expect(s.bandCount).toBe(4);
    expect(s.bandOutputs).toHaveLength(4);
    expect(s.crossovers).toEqual([120, 1000, 5000]);
    expect(typeof s.dispose).toBe('function');
  });

  it('rejects invalid crossovers (2–4 bands, strictly increasing, below Nyquist)', () => {
    const { asCtx } = setup();
    expect(() => createBandSplitter(asCtx, { crossovers: [] })).toThrow(
      RangeError,
    );
    expect(() =>
      createBandSplitter(asCtx, { crossovers: [5000, 1000] }),
    ).toThrow(RangeError);
    expect(() =>
      createBandSplitter(asCtx, { crossovers: [1, 2, 3, 4] }),
    ).toThrow(RangeError);
    expect(() => createBandSplitter(asCtx, { crossovers: [30000] })).toThrow(
      RangeError,
    );
  });

  for (const xo of [[200], [120, 1000], [120, 1000, 5000], [40, 1000, 15000]]) {
    it(`node graph matches bands-core for crossovers ${xo.join('/')} (type, frequency, Q per stage)`, () => {
      const { ctx, asCtx } = setup(48000);
      const s = createBandSplitter(asCtx, { crossovers: xo });
      const want = bandPaths(xo);
      for (const [k, path] of want.entries()) {
        const got = biquadsOnPath(s.input, s.bandOutputs[k]);
        expect(got).toEqual(path.map(toWebAudioBiquad));
        // and what a spec-compliant node computes from those values is the tested maths
        for (const [j, stage] of path.entries()) {
          const native = webAudioBiquadCoefficients(
            got[j] as ReturnType<typeof toWebAudioBiquad>,
            ctx.sampleRate,
          );
          const core = stageCoefficients(stage, ctx.sampleRate);
          for (const c of ['b0', 'b1', 'b2', 'a1', 'a2'] as const)
            expect(native[c]).toBeCloseTo(core[c], 13);
        }
        // each band reaches the summed output through exactly one mask gain
        const toOut = paths(
          s.bandOutputs[k] as unknown as MockNode,
          s.output as unknown as MockNode,
        );
        expect(toOut).toHaveLength(1);
        expect(toOut[0]).toHaveLength(3); // band out -> mask -> output
      }
      // LR4 = 2 biquads per LP and HP, so 4 per crossover, plus the allpasses
      const nAllpass = want.flat().filter((st) => st.type === 'allpass').length;
      const nBiquads = ctx.nodes.filter((n) => n instanceof MockBiquad).length;
      expect(nBiquads).toBe(4 * xo.length + nAllpass);
    });
  }

  it('solo/mute set the mask gains (additive solo, mute wins) and report the state', () => {
    const { asCtx } = setup();
    const s = createBandSplitter(asCtx, { crossovers: [120, 1000, 5000] });
    const masks = s.bandOutputs.map(
      (b) => (b as unknown as MockNode).outputs[0] as MockGain,
    );
    const gains = () => masks.map((m) => m.gain.value);
    expect(gains()).toEqual([1, 1, 1, 1]);
    s.setSolo(1, true);
    expect(gains()).toEqual([0, 1, 0, 0]);
    s.setSolo(3, true);
    expect(gains()).toEqual([0, 1, 0, 1]);
    s.setMute(1, true);
    expect(gains()).toEqual([0, 0, 0, 1]);
    expect(s.bandStates[1]).toEqual({ solo: true, muted: true });
    s.setSolo(1, false);
    s.setSolo(3, false);
    expect(gains()).toEqual([1, 0, 1, 1]);
    expect(s.gains).toEqual([1, 0, 1, 1]);
    // ramps, not jumps (no clicks)
    expect(masks[1].gain.events.some((e) => e.type === 'target')).toBe(true);
    expect(() => s.setMute(4, true)).toThrow(RangeError);
  });

  it('setCrossover moves every stage at that crossover, keeping the order', () => {
    const { asCtx } = setup(44100);
    const s = createBandSplitter(asCtx, { crossovers: [120, 1000, 5000] });
    expect(s.setCrossover(1, 2000)).toBe(2000);
    expect(s.crossovers).toEqual([120, 2000, 5000]);
    const applied = s.setCrossover(1, 50); // below crossover 0: clamped above it
    expect(applied).toBeGreaterThan(120);
    expect(s.crossovers[1]).toBe(applied);
    const xo = s.crossovers;
    for (const [k, path] of bandPaths(xo).entries())
      expect(biquadsOnPath(s.input, s.bandOutputs[k])).toEqual(
        path.map(toWebAudioBiquad),
      );
    expect(() => s.setCrossover(3, 100)).toThrow(RangeError);
  });

  it('setInsert routes a processor between a band and its mask gain', () => {
    const { ctx, asCtx } = setup();
    const s = createBandSplitter(asCtx, { crossovers: [1000] });
    const band = s.bandOutputs[0] as unknown as MockNode;
    const mask = band.outputs[0];
    const proc = new MockGain(ctx);
    s.setInsert(0, {
      input: proc as unknown as AudioNode,
      output: proc as unknown as AudioNode,
    });
    expect(band.outputs).toEqual([proc]);
    expect(proc.outputs).toEqual([mask]);
    s.setInsert(0, null);
    expect(band.outputs).toEqual([mask]);
    expect(proc.outputs).toEqual([]);
  });

  it('dispose disconnects every node it created and any insert', () => {
    const { ctx, asCtx } = setup();
    const before = ctx.nodes.length;
    const s = createBandSplitter(asCtx, { crossovers: [120, 1000, 5000] });
    const proc = new MockGain(ctx);
    s.setInsert(2, {
      input: proc as unknown as AudioNode,
      output: proc as unknown as AudioNode,
    });
    s.dispose();
    for (const n of ctx.nodes.slice(before)) expect(n.outputs).toEqual([]);
  });

  it('plugs into engine.setProcessor() with no dry-path delay', async () => {
    const engine = createAudioEngine({
      limiterModuleUrl: '/limiter.js',
      AudioContextCtor: MockAudioContext as unknown as typeof AudioContext,
      AudioWorkletNodeCtor:
        MockWorkletNode as unknown as typeof AudioWorkletNode,
      hasUserActivation: () => true,
    });
    await engine.start();
    const s = createBandSplitter(engine.context!, { crossovers: [120, 1000] });
    engine.setProcessor(s);
    const mock = engine.context as unknown as MockAudioContext;
    const delays = mock.nodes.filter((n) => n.kind === 'delay') as Array<
      MockNode & { delayTime: { value: number } }
    >;
    expect(delays.length).toBeGreaterThan(0);
    for (const d of delays) expect(d.delayTime.value).toBe(0);
    expect((s.output as unknown as MockNode).outputs.length).toBe(1);
  });
});
