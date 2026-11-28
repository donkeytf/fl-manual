import { describe, expect, it } from 'vitest';
import { lookaheadSamples } from './compressor-core';
import { createAudioEngine } from './engine';
import { REORDER_POLL_MAX, createVocalChain } from './vocal-chain';
import {
  BYPASS_FADE_SECONDS,
  DEFAULT_VOCAL_ORDER,
  REORDER_FADE_SECONDS,
  VOCAL_STAGE_IDS,
  type VocalStageId,
} from './vocal-chain-core';
import {
  type MockDelay,
  type MockGain,
  MockNode,
  MockWorkletNode,
} from './test-support/mock-audio-context';
import {
  VocalMockContext,
  allPaths,
  portWorkletCtor,
  reachable,
} from './vocal-test-mock';

type Chain = Awaited<ReturnType<typeof createVocalChain>>;

async function setup(
  opts: {
    order?: VocalStageId[];
    lookaheadMs?: number;
    sampleRate?: number;
  } = {},
) {
  const ctx = new VocalMockContext({ sampleRate: opts.sampleRate ?? 48000 });
  const { created, Ctor } = portWorkletCtor();
  const waits: Array<() => void> = [];
  const chain = await createVocalChain(ctx as unknown as BaseAudioContext, {
    moduleUrl: '/comp.js',
    AudioWorkletNodeCtor: Ctor,
    order: opts.order,
    compressor: { lookaheadMs: opts.lookaheadMs ?? 3 },
    wait: async (ms: number) => {
      for (const w of waits) w();
      ctx.currentTime += ms / 1000; // the audio clock keeps pace with the wall clock
    },
  });
  return { ctx, created, chain, waits };
}

const N = (x: unknown) => x as MockNode;

/** The order of stage slots actually wired from chain.input to the fade gain. */
function wiredOrder(chain: Chain): VocalStageId[] {
  const out: VocalStageId[] = [];
  let node = N(chain.input);
  for (;;) {
    expect(node.outputs).toHaveLength(1); // the series path is a single line
    const next = node.outputs[0];
    if (next === N(chain.fade)) return out;
    const id = VOCAL_STAGE_IDS.find((s) => N(chain.slots[s].input) === next);
    expect(id).toBeDefined();
    out.push(id!);
    node = N(chain.slots[id!].output);
  }
}

describe('createVocalChain wiring', () => {
  it('fits engine.setProcessor: input, output, latencySeconds, dispose', async () => {
    const { chain } = await setup();
    expect(chain.input).toBeDefined();
    expect(chain.output).toBeDefined();
    expect(typeof chain.dispose).toBe('function');
    expect([...chain.order]).toEqual([...DEFAULT_VOCAL_ORDER]);
  });

  const orders: VocalStageId[][] = [
    ['eq', 'deesser', 'compressor', 'saturation'],
    ['saturation', 'compressor', 'deesser', 'eq'],
    ['compressor', 'eq', 'saturation', 'deesser'],
    ['deesser', 'saturation', 'eq', 'compressor'],
  ];
  for (const order of orders) {
    it(`wires the stages in series for order ${order.join(' -> ')}`, async () => {
      const { chain } = await setup({ order });
      expect(wiredOrder(chain)).toEqual(order);
      // fade -> post -> output, and post -> sends
      const post = N(chain.post);
      expect(N(chain.fade).outputs).toEqual([post]);
      expect(post.outputs).toContain(N(chain.output));
      expect(post.outputs).toContain(N(chain.sends.input));
      expect(reachable(chain.sends.output).has(N(chain.output))).toBe(true);
    });
  }

  it('each slot runs input -> processor -> wet -> output and input -> [delay] -> dry -> output', async () => {
    const { chain } = await setup();
    for (const id of VOCAL_STAGE_IDS) {
      const s = chain.slots[id];
      const all = allPaths(s.input, s.output);
      const wetPaths = all.filter((p) => p.includes(N(s.wet)));
      const dryPaths = all.filter((p) => p.includes(N(s.dry)));
      // every path is either wet or dry (nothing bypasses both gains)
      expect(wetPaths.length + dryPaths.length).toBe(all.length);
      // the processor may have several internal paths (the de-esser's bands), all wet
      expect(wetPaths.length).toBeGreaterThanOrEqual(1);
      for (const p of wetPaths) {
        expect(p).toContain(N(s.processor.input));
        expect(p).toContain(N(s.processor.output));
        expect(p.indexOf(N(s.processor.output))).toBeLessThan(
          p.indexOf(N(s.wet)),
        );
      }
      expect(dryPaths).toHaveLength(1);
      expect(dryPaths[0]).not.toContain(N(s.processor.input));
    }
  });

  it('the stage processors are the EQ, de-esser, compressor and saturation handles', async () => {
    const { chain, created } = await setup();
    expect(chain.slots.eq.processor).toBe(chain.eq);
    expect(chain.slots.deesser.processor).toBe(chain.deesser);
    expect(chain.slots.compressor.processor).toBe(chain.compressor);
    expect(chain.slots.saturation.processor).toBe(chain.saturation);
    // de-esser, compressor, two ducks
    expect(created).toHaveLength(4);
  });

  it('ducking: the post-chain dry vocal is the sidechain key of both sends', async () => {
    const { ctx, chain } = await setup();
    for (const duck of [chain.sends.reverb.duck, chain.sends.delay.duck])
      expect(ctx.edgesInto(duck.node, 1).map((e) => e.from)).toEqual([
        N(chain.sends.key),
      ]);
    expect(N(chain.post).outputs).toContain(N(chain.sends.key));
  });
});

describe('latency', () => {
  it('latencySeconds is the sum of the stage latencies (compressor lookahead here)', async () => {
    const { chain } = await setup({ lookaheadMs: 3, sampleRate: 44100 });
    const la = lookaheadSamples(3, 44100) / 44100;
    expect(chain.compressor.latencySeconds).toBeCloseTo(la, 15);
    expect(chain.latencySeconds).toBeCloseTo(
      chain.eq.latencySeconds +
        chain.deesser.latencySeconds +
        chain.compressor.latencySeconds +
        chain.saturation.latencySeconds,
      15,
    );
    expect(chain.latencySeconds).toBeCloseTo(la, 15);
  });

  it('a stage with latency delays its own dry (bypass) path by the same amount', async () => {
    const { chain } = await setup({ lookaheadMs: 5 });
    const s = chain.slots.compressor;
    expect(s.dryDelay).not.toBeNull();
    expect((s.dryDelay as unknown as MockDelay).delayTime.value).toBeCloseTo(
      chain.compressor.latencySeconds,
      15,
    );
    const dryPath = allPaths(s.input, s.output).find((p) =>
      p.includes(N(s.dry)),
    )!;
    expect(dryPath).toContain(N(s.dryDelay));
    for (const id of ['eq', 'deesser', 'saturation'] as const)
      expect(chain.slots[id].dryDelay).toBeNull();
  });

  it('with no lookahead the chain latency is 0', async () => {
    const { chain } = await setup({ lookaheadMs: 0 });
    expect(chain.latencySeconds).toBe(0);
  });

  it('engine.setProcessor delays the dry path by the chain latency', async () => {
    const engine = createAudioEngine({
      limiterModuleUrl: '/limiter.js',
      AudioContextCtor: VocalMockContext as unknown as typeof AudioContext,
      AudioWorkletNodeCtor:
        MockWorkletNode as unknown as typeof AudioWorkletNode,
      hasUserActivation: () => true,
    });
    await engine.start();
    const { Ctor } = portWorkletCtor();
    const chain = await createVocalChain(engine.context!, {
      moduleUrl: '/comp.js',
      AudioWorkletNodeCtor: Ctor,
      compressor: { lookaheadMs: 4 },
    });
    engine.setProcessor(chain);
    const mock = engine.context as unknown as VocalMockContext;
    const delay = mock.nodes.find((n) => n.kind === 'delay') as MockDelay;
    expect(delay.delayTime.value).toBeCloseTo(chain.latencySeconds, 12);
    expect(chain.latencySeconds).toBeGreaterThan(0);
    await engine.close();
  });
});

describe('bypass', () => {
  it('starts with every stage active (wet 1, dry 0)', async () => {
    const { chain } = await setup();
    for (const id of VOCAL_STAGE_IDS) {
      expect(chain.isBypassed(id)).toBe(false);
      expect((chain.slots[id].wet as unknown as MockGain).gain.value).toBe(1);
      expect((chain.slots[id].dry as unknown as MockGain).gain.value).toBe(0);
    }
  });

  it('bypass crossfades wet and dry with short linear ramps (click-free) and leaves the wiring alone', async () => {
    const { ctx, chain } = await setup();
    const before = wiredOrder(chain);
    for (const id of VOCAL_STAGE_IDS) {
      chain.setBypass(id, true);
      const wet = (chain.slots[id].wet as unknown as MockGain).gain;
      const dry = (chain.slots[id].dry as unknown as MockGain).gain;
      expect(chain.isBypassed(id)).toBe(true);
      expect(wet.value).toBe(0);
      expect(dry.value).toBe(1);
      for (const p of [wet, dry]) {
        const ev = p.events.slice(-3);
        expect(ev.map((e) => e.type)).toEqual(['cancel', 'set', 'linear']);
        expect(ev[2].time).toBeCloseTo(
          ctx.currentTime + BYPASS_FADE_SECONDS,
          12,
        );
      }
    }
    expect(wiredOrder(chain)).toEqual(before);
    chain.setBypass('eq', false);
    expect((chain.slots.eq.wet as unknown as MockGain).gain.value).toBe(1);
    expect((chain.slots.eq.dry as unknown as MockGain).gain.value).toBe(0);
  });

  it('bypass states survive a reorder', async () => {
    const { chain } = await setup();
    chain.setBypass('saturation', true);
    await chain.setOrder(['saturation', 'eq', 'deesser', 'compressor']);
    expect(chain.isBypassed('saturation')).toBe(true);
    expect((chain.slots.saturation.wet as unknown as MockGain).gain.value).toBe(
      0,
    );
  });
});

describe('glitch-safe reorder', () => {
  it('fades out, rewires while silent, then fades back in', async () => {
    const { ctx, chain, waits } = await setup();
    const fade = (chain.fade as unknown as MockGain).gain;
    const seen: Array<{
      order: VocalStageId[];
      last: { type: string; value?: number };
    }> = [];
    waits.push(() =>
      seen.push({ order: wiredOrder(chain), last: fade.events.at(-1)! }),
    );
    const next: VocalStageId[] = ['compressor', 'saturation', 'eq', 'deesser'];
    await chain.setOrder(next);
    // while waiting: still the old wiring, and the fade is ramping to 0
    expect(seen).toHaveLength(1);
    expect(seen[0].order).toEqual([...DEFAULT_VOCAL_ORDER]);
    expect(seen[0].last).toMatchObject({ type: 'linear', value: 0 });
    // afterwards: the new wiring, fading back to 1
    expect(wiredOrder(chain)).toEqual(next);
    expect([...chain.order]).toEqual(next);
    const ev = fade.events.slice(-3);
    expect(ev.map((e) => e.type)).toEqual(['cancel', 'set', 'linear']);
    expect(ev[2]).toMatchObject({ value: 1 });
    expect(ev[2].time).toBeCloseTo(ctx.currentTime + REORDER_FADE_SECONDS, 12);
  });

  it('waits for the audio clock to pass the fade end before rewiring', async () => {
    const ctx = new VocalMockContext({ sampleRate: 48000 });
    const { Ctor } = portWorkletCtor();
    let calls = 0;
    const orderAtWait: VocalStageId[][] = [];
    const chain: Chain = await createVocalChain(
      ctx as unknown as BaseAudioContext,
      {
        moduleUrl: '/comp.js',
        AudioWorkletNodeCtor: Ctor,
        wait: async () => {
          calls++;
          orderAtWait.push(wiredOrder(chain));
          // the wall-clock timer fires early: the audio clock only moves on the 4th wait
          if (calls === 4) ctx.currentTime += 1;
        },
      },
    );
    const next: VocalStageId[] = ['compressor', 'saturation', 'eq', 'deesser'];
    await chain.setOrder(next);
    expect(calls).toBe(4);
    // every wait happened before the rewire
    for (const o of orderAtWait) expect(o).toEqual([...DEFAULT_VOCAL_ORDER]);
    expect(wiredOrder(chain)).toEqual(next);
  });

  it('gives up polling after a cap if the audio clock never advances', async () => {
    const ctx = new VocalMockContext({ sampleRate: 48000 });
    const { Ctor } = portWorkletCtor();
    let calls = 0;
    const chain = await createVocalChain(ctx as unknown as BaseAudioContext, {
      moduleUrl: '/comp.js',
      AudioWorkletNodeCtor: Ctor,
      wait: async () => {
        calls++;
      },
    });
    const next: VocalStageId[] = ['compressor', 'saturation', 'eq', 'deesser'];
    await chain.setOrder(next);
    expect(calls).toBe(1 + REORDER_POLL_MAX);
    expect(wiredOrder(chain)).toEqual(next);
  });

  it('moveStage reorders by one step; the same order is a no-op without a fade', async () => {
    const { chain } = await setup();
    const fade = (chain.fade as unknown as MockGain).gain;
    await chain.moveStage('saturation', -1);
    expect(wiredOrder(chain)).toEqual([
      'eq',
      'deesser',
      'saturation',
      'compressor',
    ]);
    const count = fade.events.length;
    await chain.setOrder(['eq', 'deesser', 'saturation', 'compressor']);
    expect(fade.events.length).toBe(count);
  });

  it('concurrent reorders are serialised and the last one wins', async () => {
    const { chain } = await setup();
    const a = chain.setOrder(['saturation', 'compressor', 'deesser', 'eq']);
    const b = chain.setOrder(['deesser', 'eq', 'saturation', 'compressor']);
    await Promise.all([a, b]);
    expect(wiredOrder(chain)).toEqual([
      'deesser',
      'eq',
      'saturation',
      'compressor',
    ]);
  });

  it('rejects an invalid order without touching the graph', async () => {
    const { chain } = await setup();
    await expect(
      chain.setOrder(['eq', 'eq', 'compressor', 'saturation']),
    ).rejects.toThrow(RangeError);
    expect(wiredOrder(chain)).toEqual([...DEFAULT_VOCAL_ORDER]);
  });
});

describe('dispose', () => {
  it('disconnects every slot, stage and send', async () => {
    const { chain, created } = await setup();
    chain.dispose();
    for (const id of VOCAL_STAGE_IDS) {
      expect(N(chain.slots[id].input).outputs).toEqual([]);
      expect(N(chain.slots[id].output).outputs).toEqual([]);
    }
    for (const c of created) expect(c.outputs).toEqual([]);
    expect(N(chain.input).outputs).toEqual([]);
    expect(N(chain.post).outputs).toEqual([]);
  });
});
