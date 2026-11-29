/**
 * Web Audio node factories for the glitch and granular chain. All DSP is in the pure cores
 * (glitch-*-core.ts) and runs in glitch.worklet.ts; the crusher is the bass chain's distortion
 * stage (bass-graph.ts, `crush` mode, 1×). This file only creates nodes, wires them and posts
 * messages.
 *
 *   chain:  in -> [stutter] -> [reverse] -> [tape] -> [shuffle] -> [granular] -> [crush] -> level -> out
 *   stage:  in -+-> worklet -> wet -+-> out        (bypass = 20 ms wet/dry crossfade)
 *               +-> dry ------------+
 *
 * The chain is a processor: attachGlitchChainToEngine() plugs it into the engine's processor
 * slot, so it processes the playing stems and always ends in the safety limiter and the master
 * volume. A stays the dry stems. The stages lock to the music through the transport: the frame
 * of bar 1 (`engine.transportStartTime × sampleRate`), posted to every worklet, which compares
 * it with its own `currentFrame`. attachGlitchChainToEngine subscribes to the engine's transport
 * (`engine.onTransportChange`), so every play() posts the new bar 1 and stop or the natural end
 * clears it without any call from the lesson. dispose() and detach() work in either order.
 *
 * Browser code should import from glitch.ts, which supplies the bundled worklet URLs. Tests import
 * this file and inject `moduleUrl` / `bassModuleUrl`.
 */

import type { DistortionParams } from './bass-distortion-core';
import { type WorkletStageHandle, createDistortionStage } from './bass-graph';
import { dbToGain } from './db';
import type { AudioEngine, AudioProcessor } from './engine';
import {
  CRUSH_OVERSAMPLE,
  type CrushParams,
  DEFAULT_GLITCH_CHAIN,
  GLITCH_PROCESSOR_NAMES,
  GLITCH_STAGE_ORDER,
  type GlitchChainParams,
  type GlitchChainPatch,
  type GlitchStageId,
  type GlitchWorkletMessage,
  type GlitchWorkletStageId,
  crushDistortionParams,
  mergeGlitchChain,
  sanitizeCrushParams,
  sanitizeGlitchChain,
  stageParams,
} from './glitch-chain-core';
import type { GlitchStep, Transport } from './glitch-sequencer-core';
import { rampTo, safeDisconnect, smoothTo } from './vocal-graph-util';
import { ensureWorkletSupport } from './worklet-support';

/** Wet/dry crossfade when a stage is bypassed, s. */
export const GLITCH_BYPASS_FADE_SECONDS = 0.02;

export interface GlitchFactoryOptions {
  /** URL of the bundled glitch worklet module. */
  moduleUrl: string | URL;
  /** Dependency injection for tests. */
  AudioWorkletNodeCtor?: typeof AudioWorkletNode;
}

const loaded = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

function loadModule(ctx: BaseAudioContext, url: string): Promise<void> {
  let perCtx = loaded.get(ctx);
  if (!perCtx) {
    perCtx = new Map();
    loaded.set(ctx, perCtx);
  }
  let p = perCtx.get(url);
  if (!p) {
    ensureWorkletSupport(ctx);
    p = ctx.audioWorklet.addModule(url);
    perCtx.set(url, p);
    p.catch(() => perCtx.delete(url));
  }
  return p;
}

/** Common surface of every stage. */
export interface GlitchStageHandle {
  readonly id: GlitchStageId;
  readonly input: AudioNode;
  readonly output: AudioNode;
  readonly bypassed: boolean;
  setBypass(bypass: boolean): void;
  dispose(): void;
}

export interface GlitchWorkletStageHandle extends GlitchStageHandle {
  readonly id: GlitchWorkletStageId;
  readonly node: AudioWorkletNode;
  setParams(patch: Record<string, unknown>): void;
  setPattern(pattern: GlitchStep[]): void;
  setTransport(transport: Transport | null): void;
}

export interface CrushStageHandle extends GlitchStageHandle {
  readonly id: 'crush';
  /** The bass distortion stage underneath. */
  readonly distortion: WorkletStageHandle<DistortionParams>;
  setParams(patch: Partial<CrushParams>): void;
}

/** Wraps a node in a bypassable slot (wet/dry crossfade; every glitch stage has zero latency). */
function slot(ctx: BaseAudioContext, processor: AudioNode, bypassed: boolean) {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const wet = ctx.createGain();
  const dry = ctx.createGain();
  wet.gain.value = bypassed ? 0 : 1;
  dry.gain.value = bypassed ? 1 : 0;
  input.connect(processor);
  processor.connect(wet);
  wet.connect(output);
  input.connect(dry);
  dry.connect(output);
  let state = bypassed;
  return {
    input,
    output,
    get bypassed() {
      return state;
    },
    setBypass(b: boolean) {
      state = b;
      const now = ctx.currentTime;
      rampTo(wet.gain, b ? 0 : 1, now, GLITCH_BYPASS_FADE_SECONDS);
      rampTo(dry.gain, b ? 1 : 0, now, GLITCH_BYPASS_FADE_SECONDS);
    },
    dispose() {
      for (const n of [input, processor, wet, dry, output]) safeDisconnect(n);
    },
  };
}

export interface GlitchStageOptions extends GlitchFactoryOptions {
  params?: Record<string, unknown>;
  pattern?: GlitchStep[];
  transport?: Transport | null;
  bypassed?: boolean;
  /** Granular PRNG seed. */
  seed?: number;
}

/** One glitch worklet stage (stereo out, explicit stereo in so mono sources are up-mixed). */
export async function createGlitchStage(
  ctx: BaseAudioContext,
  id: GlitchWorkletStageId,
  o: GlitchStageOptions,
): Promise<GlitchWorkletStageHandle> {
  await loadModule(ctx, String(o.moduleUrl));
  const Ctor = o.AudioWorkletNodeCtor ?? AudioWorkletNode;
  const node = new Ctor(ctx, GLITCH_PROCESSOR_NAMES[id], {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: {
      params: o.params,
      pattern: o.pattern,
      transport: o.transport ?? null,
      seed: o.seed,
    },
  });
  const post = (msg: GlitchWorkletMessage) => node.port.postMessage(msg);
  const s = slot(ctx, node, o.bypassed ?? false);
  return {
    id,
    node,
    input: s.input,
    output: s.output,
    get bypassed() {
      return s.bypassed;
    },
    setBypass: (b) => s.setBypass(b),
    setParams: (params) => post({ type: 'params', params: { ...params } }),
    setPattern: (pattern) => post({ type: 'pattern', pattern: [...pattern] }),
    setTransport: (transport) =>
      post({
        type: 'transport',
        transport: transport ? { ...transport } : null,
      }),
    dispose: () => {
      post({ type: 'dispose' });
      s.dispose();
    },
  };
}

export interface CrushStageOptions {
  /** URL of the bundled bass worklet module (the crusher is `fl-bass-distortion`). */
  bassModuleUrl: string | URL;
  AudioWorkletNodeCtor?: typeof AudioWorkletNode;
  params?: Partial<CrushParams>;
  bypassed?: boolean;
}

/** Bit and sample-rate reduction: the bass distortion stage in crush mode, 1×, no latency. */
export async function createCrushStage(
  ctx: BaseAudioContext,
  o: CrushStageOptions,
): Promise<CrushStageHandle> {
  let p = sanitizeCrushParams(o.params ?? {});
  const distortion = await createDistortionStage(ctx, {
    moduleUrl: o.bassModuleUrl,
    AudioWorkletNodeCtor: o.AudioWorkletNodeCtor,
    oversample: CRUSH_OVERSAMPLE,
    params: crushDistortionParams(p),
    bypassed: o.bypassed ?? false,
    // a bypassed crusher is a plain wire, like every glitch stage (no level-matching trim)
    matchedBypass: false,
  });
  return {
    id: 'crush',
    distortion,
    input: distortion.input,
    output: distortion.output,
    get bypassed() {
      return distortion.bypassed;
    },
    setBypass: (b) => distortion.setBypass(b),
    setParams: (patch) => {
      p = sanitizeCrushParams({ ...p, ...patch });
      distortion.setParams(crushDistortionParams(p));
    },
    dispose: () => distortion.dispose(),
  };
}

export interface GlitchChainStages {
  stutter: GlitchWorkletStageHandle;
  reverse: GlitchWorkletStageHandle;
  tape: GlitchWorkletStageHandle;
  shuffle: GlitchWorkletStageHandle;
  granular: GlitchWorkletStageHandle;
  crush: CrushStageHandle;
}

const WORKLET_STAGES: readonly GlitchWorkletStageId[] = [
  'stutter',
  'reverse',
  'tape',
  'shuffle',
  'granular',
];

export interface GlitchChain extends AudioProcessor {
  readonly stages: GlitchChainStages;
  readonly params: Readonly<GlitchChainParams>;
  /** Always 0: every stage reads only the past. */
  readonly latencySeconds: number;
  /** Merges a patch into every affected stage (bypass flags crossfade). */
  setParams(patch: GlitchChainPatch): void;
  /** Sends a full settings set (a preset) to every stage. */
  applyPreset(chain: GlitchChainParams): void;
  setBypass(id: GlitchStageId, bypass: boolean): void;
  setPattern(pattern: GlitchStep[]): void;
  /** AudioContext time of bar 1 (null = stopped: every stage becomes a wire). */
  setTransportStart(time: number | null): void;
  /** Reads `engine.transportStartTime` and posts it to every stage. */
  syncToEngine(engine: AudioEngine): void;
  dispose(): void;
}

export interface GlitchChainOptions extends GlitchFactoryOptions {
  bassModuleUrl: string | URL;
  params?: Partial<GlitchChainParams>;
  /** Granular PRNG seed (default 1, as in the offline render). */
  seed?: number;
}

/** Creates the whole chain (two module loads, six worklets). */
export async function createGlitchChain(
  ctx: BaseAudioContext,
  o: GlitchChainOptions,
): Promise<GlitchChain> {
  let p = sanitizeGlitchChain({ ...DEFAULT_GLITCH_CHAIN, ...o.params });
  let startTime: number | null = null;
  let disposed = false;
  const transport = (): Transport | null =>
    startTime === null
      ? null
      : {
          originFrame: Math.round(startTime * ctx.sampleRate),
          bpm: p.bpm,
          sampleRate: ctx.sampleRate,
        };
  const w = {
    moduleUrl: o.moduleUrl,
    AudioWorkletNodeCtor: o.AudioWorkletNodeCtor,
  };
  const made: Partial<Record<GlitchWorkletStageId, GlitchWorkletStageHandle>> =
    {};
  let crush: CrushStageHandle;
  try {
    for (const id of WORKLET_STAGES)
      made[id] = await createGlitchStage(ctx, id, {
        ...w,
        params: stageParams(p, id),
        pattern: p.pattern,
        transport: null,
        bypassed: p.bypass[id],
        seed: id === 'granular' ? (o.seed ?? 1) : undefined,
      });
    crush = await createCrushStage(ctx, {
      bassModuleUrl: o.bassModuleUrl,
      AudioWorkletNodeCtor: o.AudioWorkletNodeCtor,
      params: p.crush,
      bypassed: p.bypass.crush,
    });
  } catch (err) {
    // a failed load or node: release the stages already made
    for (const st of Object.values(made)) st?.dispose();
    throw err;
  }
  const stages = { ...made, crush } as GlitchChainStages;
  const order = GLITCH_STAGE_ORDER.map((id) => stages[id]);
  const level = ctx.createGain();
  level.gain.value = dbToGain(p.levelDb);
  for (let i = 0; i + 1 < order.length; i++)
    order[i].output.connect(order[i + 1].input);
  crush.output.connect(level);

  const sendTransport = () => {
    const tr = transport();
    for (const id of WORKLET_STAGES) stages[id].setTransport(tr);
  };

  const send = (
    next: GlitchChainParams,
    patch: GlitchChainPatch,
    full: boolean,
  ) => {
    for (const id of WORKLET_STAGES)
      if (full || patch[id]) stages[id].setParams(stageParams(next, id));
    if (full || patch.pattern)
      for (const id of WORKLET_STAGES) stages[id].setPattern(next.pattern);
    if (full || patch.crush) crush.setParams(next.crush);
    if ((full || patch.bpm !== undefined) && next.bpm !== p.bpm) {
      p = next;
      sendTransport();
    }
    for (const id of GLITCH_STAGE_ORDER)
      if (stages[id].bypassed !== next.bypass[id])
        stages[id].setBypass(next.bypass[id]);
    if (full || patch.levelDb !== undefined)
      smoothTo(level.gain, dbToGain(next.levelDb), ctx.currentTime);
  };

  const chain: GlitchChain = {
    input: stages.stutter.input,
    output: level,
    stages,
    latencySeconds: 0,
    get params() {
      return p;
    },
    setParams(patch) {
      const next = mergeGlitchChain(p, patch);
      send(next, patch, false);
      p = next;
    },
    applyPreset(c) {
      const next = sanitizeGlitchChain(c);
      send(next, {}, true);
      p = next;
    },
    setBypass(id, bypass) {
      chain.setParams({ bypass: { [id]: bypass } });
    },
    setPattern(pattern) {
      chain.setParams({ pattern });
    },
    setTransportStart(time) {
      if (disposed) return;
      startTime = time !== null && Number.isFinite(time) ? time : null;
      sendTransport();
    },
    syncToEngine(engine) {
      chain.setTransportStart(engine.transportStartTime);
    },
    /**
     * Stops the worklets and disconnects the stages. The output stays connected to whatever it
     * feeds (the engine's slot), so dispose and detach work in either order.
     */
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const s of order) s.dispose();
    },
  };
  return chain;
}

/**
 * Plugs the chain into a started engine and locks it to the transport. Loudness matching is
 * switched off: a glitch pattern changes the level from step to step, so a static match gain
 * would be meaningless (the presets are levelled to sit near the dry stem). The A/B switch keeps
 * working (A = the dry stems). Returns detach(), which clears the processor and restores matching.
 */
export function attachGlitchChainToEngine(
  engine: AudioEngine,
  chain: GlitchChain,
): () => void {
  if (!engine.context)
    throw new Error(
      'Start the engine (from a user gesture) before attaching the glitch chain.',
    );
  const prevMatching = engine.getMatchState().enabled;
  engine.setMatchingEnabled(false);
  // Follow the transport: every play() posts the new bar 1, stop and the natural end clear it.
  const unfollow = engine.onTransportChange((t) => chain.setTransportStart(t));
  // The engine calls dispose when another processor replaces this one (or it closes); from then on
  // the slot and the matching setting belong to the newer demo, so a late detach leaves them alone.
  let replaced = false;
  engine.setProcessor({
    input: chain.input,
    output: chain.output,
    latencySeconds: chain.latencySeconds,
    dispose: () => {
      replaced = true;
      unfollow();
    },
  });
  chain.syncToEngine(engine);
  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    unfollow();
    chain.setTransportStart(null);
    if (replaced) return;
    replaced = true;
    engine.setProcessor(null);
    engine.setMatchingEnabled(prevMatching);
  };
}
