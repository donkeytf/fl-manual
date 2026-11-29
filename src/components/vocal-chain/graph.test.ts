// The lesson graph with the real stage factories on the recording mock context: series
// wiring for any order, glitch-safe reorders that follow the rewire plan, audible bypass
// ramps for every stage (sends included), the kick backing kept out of the chain, and the
// parameter pushes for each stage.
import { describe, expect, it } from 'vitest';
import { REORDER_FADE_SECONDS } from '../../audio/vocal-chain-core';
import {
  type MockBufferSource,
  MockNode,
  type MockParam,
} from '../../audio/test-support/mock-audio-context';
import {
  VocalMockContext,
  portWorkletCtor,
  reachable,
} from '../../audio/vocal-test-mock';
import {
  DEFAULT_ORDER,
  INSERT_STAGE_IDS,
  type InsertStageId,
  STAGE_IDS,
  moveStage,
  planRewire,
} from './chain-plan';
import { type LessonChain, buildLessonChain } from './graph';
import { applySettings, defaultSettings } from './model';

const N = (x: unknown) => x as MockNode;
const P = (x: unknown) => x as MockParam;

async function setup(
  opts: { order?: InsertStageId[]; buffers?: boolean; backing?: boolean } = {},
) {
  const ctx = new VocalMockContext({ sampleRate: 44100 });
  const { created, Ctor } = portWorkletCtor();
  let waits = 0;
  const settings = applySettings(defaultSettings(), {
    order: opts.order ?? [...DEFAULT_ORDER],
  });
  const buffer = (len: number) =>
    ({
      length: len,
      sampleRate: 44100,
      duration: len / 44100,
    }) as unknown as AudioBuffer;
  const chain = await buildLessonChain(
    ctx as unknown as BaseAudioContext,
    settings,
    {
      moduleUrl: '/comp.js',
      AudioWorkletNodeCtor: Ctor,
      wait: async (ms: number) => {
        waits++;
        ctx.currentTime += ms / 1000; // the audio clock keeps pace
      },
    },
    opts.buffers === false
      ? undefined
      : {
          vocal: buffer(1000),
          backing: opts.backing ? buffer(1000) : undefined,
        },
  );
  return { ctx, created, chain, settings, waits: () => waits };
}

/** The order of slots actually wired from the head to the fade gain. */
function wiredOrder(chain: LessonChain): InsertStageId[] {
  const out: InsertStageId[] = [];
  let node = N(chain.head);
  for (let i = 0; i < 10; i++) {
    expect(node.outputs).toHaveLength(1);
    const next = node.outputs[0];
    if (next === N(chain.fade)) return out;
    const id = INSERT_STAGE_IDS.find((s) => N(chain.slots[s].input) === next);
    expect(id, 'slot input').toBeDefined();
    out.push(id!);
    node = N(chain.slots[id!].output);
  }
  throw new Error('chain does not reach the fade');
}

describe('lesson graph wiring', () => {
  const orders: InsertStageId[][] = [
    [...DEFAULT_ORDER],
    ['tone', 'saturation', 'deesser', 'compressor', 'cleanup'],
    ['cleanup', 'saturation', 'compressor', 'deesser', 'tone'],
    ['deesser', 'cleanup', 'tone', 'compressor', 'saturation'],
  ];
  it.each(orders.map((o) => [o.join(' → '), o] as const))(
    'wires %s in series',
    async (_name, order) => {
      const { chain } = await setup({ order: [...order] });
      expect(wiredOrder(chain)).toEqual(order);
      expect([...chain.order]).toEqual(order);
    },
  );

  it('every slot has a wet path through its stage and a dry path around it', async () => {
    const { chain } = await setup();
    for (const id of INSERT_STAGE_IDS) {
      const slot = chain.slots[id];
      expect(N(slot.input).outputs).toContain(N(slot.processor.input));
      expect(N(slot.input).outputs).toContain(N(slot.dry));
      expect(reachable(slot.processor.output).has(N(slot.wet))).toBe(true);
      expect(N(slot.wet).outputs).toEqual([N(slot.output)]);
      expect(N(slot.dry).outputs).toEqual([N(slot.output)]);
      // on by default: wet 1, dry 0
      expect(P(slot.wet.gain).value).toBe(1);
      expect(P(slot.dry.gain).value).toBe(0);
    }
  });

  it('the sends tap the end of the series and return through their own gain', async () => {
    const { chain } = await setup();
    expect(N(chain.fade).outputs).toEqual([N(chain.post)]);
    expect(N(chain.post).outputs).toContain(N(chain.sends.input));
    expect(N(chain.post).outputs).toContain(N(chain.output));
    expect(N(chain.sends.output).outputs).toEqual([N(chain.sendsReturn)]);
    expect(N(chain.sendsReturn).outputs).toEqual([N(chain.output)]);
  });

  it('has zero latency (no lookahead anywhere), so the engine adds no dry-path delay', async () => {
    const { chain } = await setup();
    expect(chain.latencySeconds).toBe(0);
    expect(chain.compressor.latencySeconds).toBe(0);
  });

  it('plays its own vocal copy into the head and keeps the kick out of the chain', async () => {
    const { chain, ctx } = await setup({ backing: true });
    chain.startSources(2, 1000 / 44100);
    const sources = ctx.nodes.filter(
      (n) => n.kind === 'source',
    ) as MockBufferSource[];
    expect(sources).toHaveLength(2);
    const [vocal, kick] = sources;
    expect(vocal.outputs).toEqual([N(chain.head)]);
    expect(kick.outputs).toEqual([N(chain.backing)]);
    for (const s of sources) {
      expect(s.loop).toBe(true);
      expect(s.startCalls[0]).toEqual([2, 0]);
    }
    // the kick never reaches a stage, the sends or their ducking key
    const fromKick = reachable(kick);
    for (const id of INSERT_STAGE_IDS)
      expect(fromKick.has(N(chain.slots[id].input))).toBe(false);
    expect(fromKick.has(N(chain.sends.input))).toBe(false);
    expect(fromKick.has(N(chain.output))).toBe(true);
    // stopping ramps the source gains to 0 before the hard stop
    chain.stopSources();
    expect(vocal.stopCalls[0]).toBeGreaterThan(ctx.currentTime);
    expect(P(chain.head.gain).events.at(-1)).toMatchObject({
      type: 'linear',
      value: 0,
    });
  });

  it('without buffers it processes the engine bus (input is the head)', async () => {
    const { chain } = await setup({ buffers: false });
    expect(chain.head).toBe(chain.input);
    expect(chain.ownSources).toBe(false);
    expect(chain.backing).toBeNull();
  });
});

describe('bypass toggles', () => {
  it.each(INSERT_STAGE_IDS.map((s) => [s]))(
    '%s: crossfades wet to 0 and dry to 1 with a 20 ms linear ramp, and back',
    async (id) => {
      const { chain, ctx } = await setup();
      const slot = chain.slots[id];
      chain.setBypass(id, true);
      expect(chain.isBypassed(id)).toBe(true);
      const t = ctx.currentTime;
      expect(P(slot.wet.gain).events.slice(-1)[0]).toEqual({
        type: 'linear',
        value: 0,
        time: t + 0.02,
      });
      expect(P(slot.dry.gain).events.slice(-1)[0]).toEqual({
        type: 'linear',
        value: 1,
        time: t + 0.02,
      });
      chain.setBypass(id, false);
      expect(P(slot.wet.gain).value).toBe(1);
      expect(P(slot.dry.gain).value).toBe(0);
    },
  );

  it('sends: ramps the return gain (the reverb and delay go quiet)', async () => {
    const { chain } = await setup();
    chain.setBypass('sends', true);
    expect(P(chain.sendsReturn.gain).events.at(-1)).toMatchObject({
      type: 'linear',
      value: 0,
    });
    chain.setBypass('sends', false);
    expect(P(chain.sendsReturn.gain).value).toBe(1);
  });

  it('builds with the initial bypass state', async () => {
    const ctx = new VocalMockContext({ sampleRate: 44100 });
    const { Ctor } = portWorkletCtor();
    const s = applySettings(defaultSettings(), {
      bypass: { saturation: true, sends: true },
    });
    const chain = await buildLessonChain(
      ctx as unknown as BaseAudioContext,
      s,
      {
        moduleUrl: '/c.js',
        AudioWorkletNodeCtor: Ctor,
      },
    );
    expect(P(chain.slots.saturation.wet.gain).value).toBe(0);
    expect(P(chain.slots.saturation.dry.gain).value).toBe(1);
    expect(P(chain.sendsReturn.gain).value).toBe(0);
    for (const id of STAGE_IDS) expect(chain.isBypassed(id)).toBe(s.bypass[id]);
  });
});

describe('reorder', () => {
  it('fades out, keeps the old wiring until the fade is over, rewires, then fades in', async () => {
    const ctx = new VocalMockContext({ sampleRate: 44100 });
    const { Ctor } = portWorkletCtor();
    const pending: (() => void)[] = [];
    const chain = await buildLessonChain(
      ctx as unknown as BaseAudioContext,
      defaultSettings(),
      {
        moduleUrl: '/c.js',
        AudioWorkletNodeCtor: Ctor,
        wait: (ms: number) =>
          new Promise<void>((resolve) =>
            pending.push(() => {
              ctx.currentTime += ms / 1000;
              resolve();
            }),
          ),
      },
    );
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const fade = P(chain.fade.gain);
    const next = moveStage(DEFAULT_ORDER, 'saturation', -2);
    const t0 = ctx.currentTime;
    const p = chain.setOrder(next);
    await flush();
    expect(fade.events.at(-1)).toEqual({
      type: 'linear',
      value: 0,
      time: t0 + REORDER_FADE_SECONDS,
    });
    // still waiting for the fade: the old wiring is untouched
    expect(pending).toHaveLength(1);
    expect(wiredOrder(chain)).toEqual([...DEFAULT_ORDER]);
    expect(chain.reordering).toBe(true);
    pending.shift()!();
    await p;
    expect(wiredOrder(chain)).toEqual(next);
    expect(fade.events.at(-1)).toMatchObject({ type: 'linear', value: 1 });
    expect(ctx.currentTime).toBeGreaterThanOrEqual(t0 + REORDER_FADE_SECONDS);
    expect(chain.reordering).toBe(false);
  });

  it('if the audio clock lags the timer, it polls until the fade has really ended', async () => {
    const { chain, ctx } = await setup();
    // a clock that only moves on the third wait
    let calls = 0;
    const lagging = await buildLessonChain(
      ctx as unknown as BaseAudioContext,
      defaultSettings(),
      {
        moduleUrl: '/c.js',
        AudioWorkletNodeCtor: portWorkletCtor().Ctor,
        wait: async () => {
          calls++;
          if (calls === 3) ctx.currentTime += 1;
        },
      },
    );
    await lagging.setOrder(moveStage(DEFAULT_ORDER, 'tone', -1));
    expect(calls).toBe(3);
    expect(wiredOrder(lagging)).toEqual(moveStage(DEFAULT_ORDER, 'tone', -1));
    expect(wiredOrder(chain)).toEqual([...DEFAULT_ORDER]);
  });

  it('only touches the edges in the rewire plan', async () => {
    const { chain, ctx } = await setup();
    const next = moveStage(DEFAULT_ORDER, 'deesser', -1);
    const plan = planRewire(DEFAULT_ORDER, next);
    const before = ctx.edges.length;
    const p = chain.setOrder(next);
    const mark = ctx.edges.length;
    await p;
    // three edges removed, three added, nothing else
    expect(ctx.edges.length).toBe(before);
    const added = ctx.edges.slice(mark - plan.disconnect.length);
    expect(added).toHaveLength(plan.connect.length);
  });

  it('runs queued reorders in turn; the last one wins', async () => {
    const { chain } = await setup();
    const a = moveStage(DEFAULT_ORDER, 'tone', -4);
    const b = moveStage(a, 'cleanup', 1);
    await Promise.all([chain.setOrder(a), chain.setOrder(b)]);
    expect(wiredOrder(chain)).toEqual(b);
  });

  it('the same order does nothing; an invalid one rejects and changes nothing', async () => {
    const { chain, ctx, waits } = await setup();
    await chain.setOrder([...DEFAULT_ORDER]);
    expect(waits()).toBe(0);
    const edges = ctx.edges.length;
    await expect(
      chain.setOrder(['tone', 'tone'] as unknown as InsertStageId[]),
    ).rejects.toThrow(RangeError);
    expect(ctx.edges.length).toBe(edges);
    expect(wiredOrder(chain)).toEqual([...DEFAULT_ORDER]);
  });

  it('dispose while a reorder waits for its fade: no rewire, the promise still settles', async () => {
    const ctx = new VocalMockContext({ sampleRate: 44100 });
    const pending: (() => void)[] = [];
    const chain = await buildLessonChain(
      ctx as unknown as BaseAudioContext,
      defaultSettings(),
      {
        moduleUrl: '/c.js',
        AudioWorkletNodeCtor: portWorkletCtor().Ctor,
        wait: (ms: number) =>
          new Promise<void>((resolve) =>
            pending.push(() => {
              ctx.currentTime += ms / 1000;
              resolve();
            }),
          ),
      },
    );
    const p = chain.setOrder(moveStage(DEFAULT_ORDER, 'tone', -1));
    await new Promise((r) => setTimeout(r, 0));
    chain.dispose();
    pending.shift()!();
    await expect(p).resolves.toBeUndefined();
    expect([...chain.order]).toEqual([...DEFAULT_ORDER]);
    expect(N(chain.head).outputs).toEqual([]); // nothing reconnected after dispose
  });

  it('a reorder after dispose is dropped', async () => {
    const { chain } = await setup();
    chain.dispose();
    await chain.setOrder(moveStage(DEFAULT_ORDER, 'tone', -1));
    expect([...chain.order]).toEqual([...DEFAULT_ORDER]);
  });
});

describe('parameters', () => {
  it('pushes each stage to its nodes', async () => {
    const { chain, created, settings } = await setup();
    const next = applySettings(settings, {
      params: {
        cleanup: { highpassHz: 150, mudDb: -6 },
        tone: { presenceDb: 6 },
        compressor: { thresholdDb: -40, ratio: 8, makeupDb: 9 },
        deesser: { thresholdDb: -50, frequencyHz: 6000, listen: true },
        saturation: { driveDb: 20, curve: 'asym' },
        sends: { reverbDb: -10, delayDb: -12, duck: false },
      },
    });
    chain.applyParams(next, STAGE_IDS);
    expect(P(chain.cleanup.filters[0].frequency).value).toBe(150);
    expect(P(chain.cleanup.filters[2].gain).value).toBe(-6);
    expect(P(chain.tone.filters[1].gain).value).toBe(6);
    expect(chain.compressor.params).toMatchObject({
      thresholdDb: -40,
      ratio: 8,
      makeupDb: 9,
    });
    expect(chain.deesser.params.thresholdDb).toBe(-50);
    expect(chain.deesser.params.bandLowHz).toBe(6000);
    expect(chain.deesser.params.bandHighHz).toBeCloseTo(10800, 6);
    expect(chain.deesser.listen).toBe('detector');
    expect(chain.saturation.params).toMatchObject({
      driveDb: 20,
      curve: 'asym',
    });
    expect(chain.sends.duckParams.reverb.enabled).toBe(false);
    expect(chain.sends.duckParams.delay.enabled).toBe(false);
    expect(P(chain.sends.reverb.send.gain).value).toBeCloseTo(
      10 ** (-10 / 20),
      9,
    );
    // the worklets got parameter messages (compressor, de-esser, ducks)
    expect(created.some((n) => n.posted.length > 0)).toBe(true);
  });

  it('dispose disconnects everything it made', async () => {
    const { chain } = await setup();
    chain.dispose();
    expect(N(chain.post).outputs).toEqual([]);
    expect(N(chain.head).outputs).toEqual([]);
    for (const id of INSERT_STAGE_IDS)
      expect(N(chain.slots[id].input).outputs).toEqual([]);
    expect(N(chain.output)).toBeInstanceOf(MockNode);
  });
});
