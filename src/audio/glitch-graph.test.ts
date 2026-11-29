import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASS_PROCESSOR_NAMES } from './bass-chain-core';
import { createAudioEngine } from './engine';
import {
  GLITCH_PROCESSOR_NAMES,
  GLITCH_STAGE_ORDER,
  crushDistortionParams,
} from './glitch-chain-core';
import {
  attachGlitchChainToEngine,
  createCrushStage,
  createGlitchChain,
  createGlitchStage,
} from './glitch-graph';
import { glitchPreset } from './glitch-presets';
import { parsePattern } from './glitch-sequencer-core';
import { type Manifest, stemsForSong } from './manifest';
import {
  MockAudioContext,
  type MockGain,
  MockNode,
  MockWorkletNode,
  fakeStemFetch,
} from './test-support/mock-audio-context';
import { InsecureContextError } from './worklet-support';

class PortWorkletNode extends MockWorkletNode {
  posted: unknown[] = [];
  override port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (msg: unknown) => {
      this.posted.push(msg);
    },
  };
}

function setup(sampleRate = 44100) {
  const ctx = new MockAudioContext({ sampleRate });
  const created: PortWorkletNode[] = [];
  const Ctor = class extends PortWorkletNode {
    constructor(c: MockAudioContext, name: string, options?: unknown) {
      super(c, name, options);
      created.push(this);
    }
  };
  return {
    ctx,
    created,
    opts: {
      moduleUrl: '/glitch.js',
      bassModuleUrl: '/bass.js',
      AudioWorkletNodeCtor: Ctor as unknown as typeof AudioWorkletNode,
    },
    asCtx: ctx as unknown as BaseAudioContext,
  };
}

function reachable(from: MockNode): Set<MockNode> {
  const seen = new Set<MockNode>();
  const todo = [from];
  while (todo.length) {
    const n = todo.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    todo.push(...n.outputs);
  }
  return seen;
}

const byName = (created: PortWorkletNode[], name: string) =>
  created.find((n) => n.name === name)!;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('glitch stage factories', () => {
  it('reject with InsecureContextError when audioWorklet is missing', async () => {
    const { ctx, asCtx, opts } = setup();
    (ctx as { audioWorklet: unknown }).audioWorklet = undefined;
    await expect(
      createGlitchStage(asCtx, 'stutter', opts),
    ).rejects.toBeInstanceOf(InsecureContextError);
  });

  it('a stage is a stereo worklet in a wet/dry slot; messages go over the port', async () => {
    const { asCtx, created, opts, ctx } = setup();
    const pattern = parsePattern('s s');
    const st = await createGlitchStage(asCtx, 'stutter', {
      ...opts,
      params: { division: '1/32' },
      pattern,
    });
    expect(ctx.addModuleCalls).toEqual(['/glitch.js']);
    const node = created[0];
    expect(node.name).toBe(GLITCH_PROCESSOR_NAMES.stutter);
    const o = node.options as Record<string, unknown>;
    expect(o.outputChannelCount).toEqual([2]);
    expect(o.channelCountMode).toBe('explicit');
    expect(o.processorOptions).toMatchObject({
      params: { division: '1/32' },
      pattern,
      transport: null,
    });
    const tr = { originFrame: 100, bpm: 140, sampleRate: 44100 };
    st.setParams({ repeats: 2 });
    st.setPattern(pattern);
    st.setTransport(tr);
    expect(node.posted).toEqual([
      { type: 'params', params: { repeats: 2 } },
      { type: 'pattern', pattern },
      { type: 'transport', transport: tr },
    ]);
    // input -> worklet -> wet -> output, and input -> dry -> output
    const input = st.input as unknown as MockNode;
    expect(input.outputs).toContain(node);
    expect(reachable(input)).toContain(st.output as unknown as MockNode);
    const gains = ctx.nodes.filter((n) => n.kind === 'gain') as MockGain[];
    st.setBypass(true);
    expect(st.bypassed).toBe(true);
    const ramps = gains.flatMap((g) =>
      g.gain.events.filter((e) => e.type === 'linear'),
    );
    expect(ramps.map((e) => e.value).sort()).toEqual([0, 1]);
  });

  it('crush reuses the bass distortion worklet in crush mode at 1x (no latency)', async () => {
    const { asCtx, created, opts, ctx } = setup();
    const crush = await createCrushStage(asCtx, {
      bassModuleUrl: opts.bassModuleUrl,
      AudioWorkletNodeCtor: opts.AudioWorkletNodeCtor,
      params: { bits: 6, downsampleHz: 8000 },
    });
    expect(ctx.addModuleCalls).toEqual(['/bass.js']);
    const node = created[0];
    expect(node.name).toBe(BASS_PROCESSOR_NAMES.distortion);
    const po = (node.options as { processorOptions: Record<string, unknown> })
      .processorOptions;
    expect(po.oversample).toBe(1);
    expect(po.params).toEqual(
      crushDistortionParams({ bits: 6, downsampleHz: 8000 }),
    );
    expect(crush.distortion.latencySeconds).toBe(0);
    expect(crush.distortion.getMatchState().enabled).toBe(false);
    crush.setParams({ bits: 4 });
    expect(node.posted.at(-1)).toEqual({
      type: 'params',
      params: crushDistortionParams({ bits: 4, downsampleHz: 8000 }),
    });
  });
});

describe('createGlitchChain', () => {
  it('a failure part-way releases the stages already created', async () => {
    const { asCtx, created, opts } = setup();
    let n = 0;
    const Failing = class extends (opts.AudioWorkletNodeCtor as unknown as typeof PortWorkletNode) {
      constructor(c: MockAudioContext, name: string, options?: unknown) {
        if (++n === 4) throw new Error('boom');
        super(c, name, options);
      }
    };
    await expect(
      createGlitchChain(asCtx, {
        ...opts,
        AudioWorkletNodeCtor: Failing as unknown as typeof AudioWorkletNode,
      }),
    ).rejects.toThrow('boom');
    expect(created).toHaveLength(3);
    for (const node of created) {
      expect(node.posted.at(-1)).toEqual({ type: 'dispose' });
      expect(node.outputs).toEqual([]);
    }
  });

  it('builds the six stages in order, ending in the level gain', async () => {
    const { asCtx, created, opts } = setup();
    const chain = await createGlitchChain(asCtx, opts);
    expect(created.map((n) => n.name)).toEqual([
      GLITCH_PROCESSOR_NAMES.stutter,
      GLITCH_PROCESSOR_NAMES.reverse,
      GLITCH_PROCESSOR_NAMES.tape,
      GLITCH_PROCESSOR_NAMES.shuffle,
      GLITCH_PROCESSOR_NAMES.granular,
      BASS_PROCESSOR_NAMES.distortion,
    ]);
    for (let i = 0; i + 1 < GLITCH_STAGE_ORDER.length; i++) {
      const a = chain.stages[GLITCH_STAGE_ORDER[i]];
      const b = chain.stages[GLITCH_STAGE_ORDER[i + 1]];
      expect((a.output as unknown as MockNode).outputs).toContain(b.input);
    }
    expect(
      reachable(chain.input as unknown as MockNode).has(
        chain.output as unknown as MockNode,
      ),
    ).toBe(true);
    expect(chain.latencySeconds).toBe(0);
  });

  it('the transport start is converted to a frame and posted to every glitch worklet', async () => {
    const { asCtx, created, opts } = setup();
    const chain = await createGlitchChain(asCtx, opts);
    chain.setTransportStart(2.5);
    for (const id of [
      'stutter',
      'reverse',
      'tape',
      'shuffle',
      'granular',
    ] as const)
      expect(byName(created, GLITCH_PROCESSOR_NAMES[id]).posted.at(-1)).toEqual(
        {
          type: 'transport',
          transport: { originFrame: 110250, bpm: 140, sampleRate: 44100 },
        },
      );
    chain.setTransportStart(null);
    expect(
      byName(created, GLITCH_PROCESSOR_NAMES.stutter).posted.at(-1),
    ).toEqual({
      type: 'transport',
      transport: null,
    });
  });

  it('a preset reaches every stage: params, pattern, bypass flags', async () => {
    const { asCtx, created, opts } = setup();
    const chain = await createGlitchChain(asCtx, opts);
    const preset = glitchPreset('everything-glitch');
    chain.applyPreset(preset.chain);
    const stutter = byName(created, GLITCH_PROCESSOR_NAMES.stutter);
    expect(stutter.posted).toContainEqual({
      type: 'params',
      params: { ...preset.chain.stutter },
    });
    expect(stutter.posted).toContainEqual({
      type: 'pattern',
      pattern: preset.chain.pattern,
    });
    for (const id of GLITCH_STAGE_ORDER)
      expect(chain.stages[id].bypassed).toBe(preset.chain.bypass[id]);
    expect(chain.params).toEqual(preset.chain);
  });

  it('setParams only messages the stages it changes; a bpm change re-posts the transport', async () => {
    const { asCtx, created, opts } = setup();
    const chain = await createGlitchChain(asCtx, opts);
    chain.setTransportStart(1);
    const tape = byName(created, GLITCH_PROCESSOR_NAMES.tape);
    const shuffle = byName(created, GLITCH_PROCESSOR_NAMES.shuffle);
    const before = shuffle.posted.length;
    chain.setParams({ tape: { curve: 2 } });
    expect(tape.posted.at(-1)).toMatchObject({
      type: 'params',
      params: { curve: 2 },
    });
    expect(shuffle.posted.length).toBe(before);
    chain.setParams({ bpm: 150 });
    expect(shuffle.posted.at(-1)).toEqual({
      type: 'transport',
      transport: { originFrame: 44100, bpm: 150, sampleRate: 44100 },
    });
    chain.setBypass('shuffle', false);
    expect(chain.stages.shuffle.bypassed).toBe(false);
  });

  it('dispose disconnects every stage and tells the worklets to stop', async () => {
    const { asCtx, created, opts } = setup();
    const chain = await createGlitchChain(asCtx, opts);
    chain.dispose();
    for (const n of created) {
      expect(n.posted.at(-1)).toEqual({ type: 'dispose' });
      expect(n.outputs).toEqual([]);
    }
  });
});

describe('engine transport and attachGlitchChainToEngine', () => {
  const manifest = JSON.parse(
    readFileSync(
      resolve(__dirname, '../../public/audio/manifest.json'),
      'utf8',
    ),
  ) as Manifest;
  const synths = stemsForSong(manifest, 'A').filter(
    (s) => s.id === 'synths_140_wet',
  );

  function makeEngine() {
    return createAudioEngine({
      limiterModuleUrl: '/lim.js',
      AudioContextCtor: MockAudioContext as unknown as typeof AudioContext,
      AudioWorkletNodeCtor:
        MockWorkletNode as unknown as typeof AudioWorkletNode,
      hasUserActivation: () => true,
      fetch: fakeStemFetch(604800) as unknown as typeof fetch,
    });
  }

  it('engine.transportStartTime is the synced start of play(), null when stopped', async () => {
    const engine = makeEngine();
    await engine.start();
    expect(engine.transportStartTime).toBeNull();
    await engine.loadStems(synths, '/audio/');
    engine.play();
    const ctx = engine.context as unknown as MockAudioContext;
    expect(engine.transportStartTime).toBeCloseTo(ctx.currentTime + 0.1, 12);
    engine.stop();
    expect(engine.transportStartTime).toBeNull();
    await engine.close();
  });

  it('the chain sits in the processor slot (through the safety limiter), synced to the transport; detach restores matching', async () => {
    const engine = makeEngine();
    await engine.start();
    await engine.loadStems(synths, '/audio/');
    engine.play();
    const ctx = engine.context as unknown as MockAudioContext;
    const created: PortWorkletNode[] = [];
    const Ctor = class extends PortWorkletNode {
      constructor(c: MockAudioContext, name: string, options?: unknown) {
        super(c, name, options);
        created.push(this);
      }
    };
    const chain = await createGlitchChain(engine.context!, {
      moduleUrl: '/glitch.js',
      bassModuleUrl: '/bass.js',
      AudioWorkletNodeCtor: Ctor as unknown as typeof AudioWorkletNode,
    });
    const detach = attachGlitchChainToEngine(engine, chain);
    expect(engine.getMatchState().enabled).toBe(false);
    const limiter = ctx.nodes.find(
      (n) => n.kind.startsWith('worklet:') && n.kind.includes('limiter'),
    )!;
    expect(reachable(chain.output as unknown as MockNode)).toContain(limiter);
    expect(reachable(chain.output as unknown as MockNode)).toContain(
      ctx.destination,
    );
    const frame = Math.round(engine.transportStartTime! * 44100);
    expect(
      byName(created, GLITCH_PROCESSOR_NAMES.granular).posted.at(-1),
    ).toEqual({
      type: 'transport',
      transport: { originFrame: frame, bpm: 140, sampleRate: 44100 },
    });
    detach();
    expect(engine.getMatchState().enabled).toBe(true);
    await engine.close();
  });

  it('follows the transport by itself: play posts bar 1, stop and the natural end clear it, detach stops following', async () => {
    const engine = makeEngine();
    await engine.start();
    await engine.loadStems(synths, '/audio/');
    const ctx = engine.context as unknown as MockAudioContext;
    const created: PortWorkletNode[] = [];
    const Ctor = class extends PortWorkletNode {
      constructor(c: MockAudioContext, name: string, options?: unknown) {
        super(c, name, options);
        created.push(this);
      }
    };
    const chain = await createGlitchChain(engine.context!, {
      moduleUrl: '/glitch.js',
      bassModuleUrl: '/bass.js',
      AudioWorkletNodeCtor: Ctor as unknown as typeof AudioWorkletNode,
    });
    const detach = attachGlitchChainToEngine(engine, chain);
    const stutter = byName(created, GLITCH_PROCESSOR_NAMES.stutter);
    const last = () =>
      (stutter.posted.at(-1) as { transport: { originFrame: number } | null })
        .transport;
    expect(last()).toBeNull(); // not playing yet
    engine.play(); // no syncToEngine call
    expect(last()?.originFrame).toBe(
      Math.round(engine.transportStartTime! * 44100),
    );
    engine.stop();
    expect(last()).toBeNull();
    // natural end of a non-looping play
    engine.setLoop(false);
    engine.play();
    expect(last()).not.toBeNull();
    for (const n of ctx.nodes)
      if (n.kind === 'source')
        (n as unknown as { onended: (() => void) | null }).onended?.();
    expect(engine.isPlaying).toBe(false);
    expect(last()).toBeNull();
    detach();
    const count = stutter.posted.length;
    engine.play();
    expect(stutter.posted.length).toBe(count); // no longer following
    await engine.close();
  });

  it('a stale detach after another processor replaced the chain leaves the newer one alone', async () => {
    const engine = makeEngine();
    await engine.start();
    const { opts } = setup();
    const chain = await createGlitchChain(engine.context!, opts);
    const detach = attachGlitchChainToEngine(engine, chain);
    const ctx = engine.context!;
    const other = {
      input: ctx.createGain(),
      output: ctx.createGain(),
      dispose: vi.fn(),
    };
    engine.setProcessor(other);
    engine.setMatchingEnabled(true);
    detach();
    expect(other.dispose).not.toHaveBeenCalled(); // still the engine's processor
    expect(engine.getMatchState().enabled).toBe(true);
    await engine.close();
  });

  it('a throwing transport listener does not break play or stop', async () => {
    const engine = makeEngine();
    await engine.start();
    await engine.loadStems(synths, '/audio/');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: (number | null)[] = [];
    engine.onTransportChange(() => {
      throw new Error('listener');
    });
    engine.onTransportChange((t) => seen.push(t));
    expect(() => engine.play()).not.toThrow();
    expect(engine.isPlaying).toBe(true);
    expect(() => engine.stop()).not.toThrow();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBeNull();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
    await engine.close();
  });

  it('dispose and detach work in either order', async () => {
    for (const order of ['dispose-first', 'detach-first']) {
      const engine = makeEngine();
      await engine.start();
      const { opts } = setup();
      const chain = await createGlitchChain(engine.context!, opts);
      const detach = attachGlitchChainToEngine(engine, chain);
      if (order === 'dispose-first') {
        chain.dispose();
        expect(() => detach()).not.toThrow();
      } else {
        detach();
        expect(() => chain.dispose()).not.toThrow();
      }
      expect(() => chain.dispose()).not.toThrow(); // twice is fine
      await engine.close();
    }
  });

  it('refuses to attach before the engine has started', async () => {
    const { asCtx, opts } = setup();
    const chain = await createGlitchChain(asCtx, opts);
    expect(() => attachGlitchChainToEngine(makeEngine(), chain)).toThrow(
      /Start the engine/,
    );
  });
});
