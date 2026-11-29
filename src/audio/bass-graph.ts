/**
 * Web Audio node factories for the bass sound-design blocks, and the chain that strings them
 * together for the growl builder. All DSP is in the pure cores (bass-*-core.ts) and runs in
 * bass.worklet.ts; this file only creates nodes, wires them and posts parameter messages.
 *
 *   chain:  FM source -> [distortion] -> [formant] -> [comb] -> [low-pass] -> level -> output
 *   stage:  in -+-> worklet / biquad -+-> wet -+-> out       (bypass = 20 ms wet/dry crossfade)
 *               |                     +-> tap (output)
 *               +-> [delay = stage latency] -> dry (matched trim) -+
 *               +-> tap (input)
 *
 * Matched bypass (default on, spec §5): each effect stage measures the integrated, silence-gated
 * loudness of its input and output (bass-match-core.ts) and, while bypassed, trims the dry path by
 * the difference, so on and off sit at the same loudness. It is a static offset: measured once,
 * held, re-measured 250 ms after the last parameter change (setParams) and reset by presets.
 *
 * The chain is a sound source: attachBassChainToEngine() plugs it into the engine's processor
 * slot, so it plays through the safety limiter and the master volume, with loudness matching
 * off (there is no dry signal to match) and the A/B on B. The processor-slot input is a dead end.
 *
 * Browser code should import from bass.ts, which supplies the bundled worklet URL. Tests import
 * this file and inject `moduleUrl`.
 */

import {
  BASS_PROCESSOR_NAMES,
  BASS_STAGE_ORDER,
  type BassChainParams,
  type BassChainPatch,
  type BassFilterParams,
  type BassStageId,
  type BassWorkletMessage,
  type BassWorkletStageId,
  DEFAULT_BASS_CHAIN,
  bassChainLatencySamples,
  mergeBassChain,
  sanitizeBassChain,
  sanitizeBassFilter,
} from './bass-chain-core';
import type { CombParams } from './bass-comb-core';
import type { DistortionParams } from './bass-distortion-core';
import {
  type OversampleFactor,
  decimationLatency,
  oversamplingLatency,
} from './bass-oversample';
import type { FmParams } from './bass-fm-core';
import type { FormantParams } from './bass-formant-core';
import {
  type StageMatchInfo,
  type StageMatchState,
  stageMatchInfo,
  stageMatchReset,
  stageMatchStep,
  stageRemeasure,
} from './bass-match-core';
import { dbToGain } from './db';
import { createKWeighting } from './k-weighting';
import { meanSquare } from './loudness';
import { createRemeasureScheduler } from './remeasure';
import type { AudioEngine, AudioProcessor } from './engine';
import { clampCutoff, qToDb, resonanceToQ } from './synth-core';
import { rampTo, safeDisconnect, smoothTo } from './vocal-graph-util';
import { ensureWorkletSupport } from './worklet-support';

/** Wet/dry crossfade when a stage is bypassed, s. */
export const BASS_BYPASS_FADE_SECONDS = 0.02;

export interface WorkletFactoryOptions {
  /** URL of the bundled bass worklet module. */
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

async function makeWorklet(
  ctx: BaseAudioContext,
  id: BassWorkletStageId,
  o: WorkletFactoryOptions,
  nodeOptions: AudioWorkletNodeOptions,
): Promise<AudioWorkletNode> {
  await loadModule(ctx, String(o.moduleUrl));
  const Ctor = o.AudioWorkletNodeCtor ?? AudioWorkletNode;
  return new Ctor(ctx, BASS_PROCESSOR_NAMES[id], nodeOptions);
}

function post(node: AudioWorkletNode, msg: BassWorkletMessage): void {
  node.port.postMessage(msg);
}

/** Common surface of every block. */
export interface BassStageHandle {
  readonly id: BassStageId;
  /** Node to connect the previous stage to (the FM source has none: a silent gain). */
  readonly input: AudioNode;
  readonly output: AudioNode;
  /** Processing latency, s (also the delay on the stage's dry path). */
  readonly latencySeconds: number;
  readonly bypassed: boolean;
  setBypass(bypass: boolean): void;
  dispose(): void;
}

export interface FmSourceHandle extends BassStageHandle {
  readonly id: 'fm';
  readonly node: AudioWorkletNode;
  setParams(patch: Partial<FmParams>): void;
  noteOn(hz: number): void;
  noteOff(): void;
}

/** Loudness-matched bypass controls of an effect stage (not the FM source). */
export interface MatchedBypassControls {
  /** For a badge: enabled, matched, measuring, trimDb. */
  getMatchState(): StageMatchInfo;
  /** On (default): the bypassed path is trimmed to the stage's loudness. Off: plain bypass. */
  setMatchedBypass(on: boolean): void;
  /** Restarts the measurement. `reset: true` also drops the trim to 0 dB (presets). */
  remeasure(options?: { reset?: boolean }): void;
  /** remeasure() 250 ms after the last call (knob drags, upstream changes). */
  scheduleRemeasure(): void;
}

export interface WorkletStageHandle<P>
  extends BassStageHandle, MatchedBypassControls {
  readonly node: AudioWorkletNode;
  /** Posts the change and schedules a debounced re-measure of the matched bypass. */
  setParams(patch: Partial<P>): void;
}

export interface FilterStageHandle
  extends BassStageHandle, MatchedBypassControls {
  readonly id: 'filter';
  readonly filter: BiquadFilterNode;
  setParams(patch: Partial<BassFilterParams>): void;
}

/** Interval of the matched-bypass measurement while it is integrating, ms. */
export const STAGE_MATCH_INTERVAL_MS = 50;
const TAP_SIZE = 2048;

export interface FmSourceOptions extends WorkletFactoryOptions {
  params?: Partial<FmParams>;
  oversample?: OversampleFactor;
}

/** The FM operator pair as a mono source node. Bypass = index 0 (the bare carrier). */
export async function createFmSource(
  ctx: BaseAudioContext,
  o: FmSourceOptions,
): Promise<FmSourceHandle> {
  const oversample = o.oversample ?? 4;
  const node = await makeWorklet(ctx, 'fm', o, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: { params: o.params, oversample },
  });
  const sink = ctx.createGain();
  let bypassed = o.params?.bypass ?? false;
  return {
    id: 'fm',
    node,
    input: sink,
    output: node,
    latencySeconds: decimationLatency(oversample) / ctx.sampleRate,
    get bypassed() {
      return bypassed;
    },
    setParams: (params) => {
      if (typeof params.bypass === 'boolean') bypassed = params.bypass;
      post(node, { type: 'params', params: { ...params } });
    },
    noteOn: (hz) => post(node, { type: 'noteOn', hz }),
    noteOff: () => post(node, { type: 'noteOff' }),
    setBypass: (b) => {
      bypassed = b;
      post(node, { type: 'params', params: { bypass: b } });
    },
    dispose: () => {
      post(node, { type: 'dispose' });
      safeDisconnect(node);
      safeDisconnect(sink);
    },
  };
}

/**
 * Wraps a processing node in a bypassable slot: wet/dry crossfade, latency-matched dry path, and
 * the matched-bypass trim on the dry path.
 */
function slot(
  ctx: BaseAudioContext,
  processor: AudioNode,
  latencySeconds: number,
  bypassed: boolean,
  matchedBypass: boolean,
) {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const wet = ctx.createGain();
  const dry = ctx.createGain();
  // taps: the engine's rough K-weighting, then an analyser (as the engine's A/B matcher does)
  const kIn = createKWeighting(ctx);
  const kOut = createKWeighting(ctx);
  const tapIn = ctx.createAnalyser();
  const tapOut = ctx.createAnalyser();
  tapIn.fftSize = TAP_SIZE;
  tapOut.fftSize = TAP_SIZE;
  input.connect(processor);
  input.connect(kIn.input);
  kIn.output.connect(tapIn);
  processor.connect(wet);
  processor.connect(kOut.input);
  kOut.output.connect(tapOut);
  wet.connect(output);
  let delay: DelayNode | null = null;
  if (latencySeconds > 0) {
    delay = ctx.createDelay(Math.max(0.01, latencySeconds * 2));
    delay.delayTime.value = latencySeconds;
    input.connect(delay);
    delay.connect(dry);
  } else {
    input.connect(dry);
  }
  dry.connect(output);

  let state = bypassed;
  let enabled = matchedBypass;
  let m: StageMatchState = stageMatchReset();
  let timer: ReturnType<typeof setInterval> | null = null;
  let last = 0;
  const buf = new Float32Array(TAP_SIZE);
  const read = (a: AnalyserNode) => {
    a.getFloatTimeDomainData(buf);
    return meanSquare(buf);
  };
  const dryTarget = () => (!state ? 0 : enabled ? dbToGain(m.gainDb) : 1);
  wet.gain.value = state ? 0 : 1;
  dry.gain.value = dryTarget();
  const applyDry = (seconds = BASS_BYPASS_FADE_SECONDS) =>
    rampTo(dry.gain, dryTarget(), ctx.currentTime, seconds);
  // a tick never counts more audio than the analyser window it read (throttled background tabs)
  const maxTickSec = TAP_SIZE / ctx.sampleRate;
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const tick = () => {
    const now = Date.now();
    const dt = Math.min((now - last) / 1000, maxTickSec);
    last = now;
    const before = m.gainDb;
    m = stageMatchStep(m, read(tapIn), read(tapOut), dt);
    // a new trim on an audible (bypassed) path glides like the engine's matcher (0.5 s)
    if (m.gainDb !== before && state)
      applyDry(m.rampSec > 0 ? m.rampSec : BASS_BYPASS_FADE_SECONDS);
    if (m.phase === 'matched') stop(); // static: hold until the next re-measure
  };
  const start = () => {
    if (!enabled || timer !== null) return;
    last = Date.now();
    timer = setInterval(tick, STAGE_MATCH_INTERVAL_MS);
  };
  const scheduler = createRemeasureScheduler(() => ({
    remeasure: () => remeasure(),
  }));
  const remeasure = (o?: { reset?: boolean }) => {
    scheduler.cancel();
    m = o?.reset ? stageMatchReset() : stageRemeasure(m);
    if (o?.reset && state) applyDry();
    start();
  };
  start();

  return {
    input,
    output,
    get bypassed() {
      return state;
    },
    setBypass(b: boolean) {
      state = b;
      rampTo(wet.gain, b ? 0 : 1, ctx.currentTime, BASS_BYPASS_FADE_SECONDS);
      applyDry();
    },
    getMatchState: () => stageMatchInfo(m, enabled),
    setMatchedBypass(on: boolean) {
      enabled = on;
      if (on) start();
      else stop();
      applyDry();
    },
    remeasure,
    scheduleRemeasure: () => scheduler.schedule(),
    dispose() {
      stop();
      scheduler.cancel();
      for (const n of [
        input,
        processor,
        wet,
        dry,
        output,
        delay,
        kIn.input,
        kIn.output,
        kOut.input,
        kOut.output,
        tapIn,
        tapOut,
      ])
        if (n) safeDisconnect(n);
    },
  };
}

export interface EffectStageOptions<P> extends WorkletFactoryOptions {
  params?: Partial<P>;
  bypassed?: boolean;
  /** Loudness-matched bypass. Default true. */
  matchedBypass?: boolean;
}

async function createWorkletStage<P>(
  ctx: BaseAudioContext,
  id: 'distortion' | 'formant' | 'comb',
  o: EffectStageOptions<P> & { oversample?: OversampleFactor },
  latencySamples: number,
): Promise<WorkletStageHandle<P>> {
  const node = await makeWorklet(ctx, id, o, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    processorOptions: { params: o.params, oversample: o.oversample },
  });
  const latencySeconds = latencySamples / ctx.sampleRate;
  const s = slot(
    ctx,
    node,
    latencySeconds,
    o.bypassed ?? false,
    o.matchedBypass ?? true,
  );
  return {
    id,
    node,
    input: s.input,
    output: s.output,
    latencySeconds,
    get bypassed() {
      return s.bypassed;
    },
    setBypass: (b) => s.setBypass(b),
    getMatchState: s.getMatchState,
    setMatchedBypass: (on) => s.setMatchedBypass(on),
    remeasure: s.remeasure,
    scheduleRemeasure: s.scheduleRemeasure,
    setParams: (params) => {
      post(node, {
        type: 'params',
        params: { ...params } as Record<string, unknown>,
      });
      s.scheduleRemeasure();
    },
    dispose: () => {
      post(node, { type: 'dispose' });
      s.dispose();
    },
  };
}

export function createDistortionStage(
  ctx: BaseAudioContext,
  o: EffectStageOptions<DistortionParams> & { oversample?: OversampleFactor },
): Promise<WorkletStageHandle<DistortionParams>> {
  const oversample = o.oversample ?? 4;
  return createWorkletStage(
    ctx,
    'distortion',
    { ...o, oversample },
    oversamplingLatency(oversample),
  );
}

export function createFormantStage(
  ctx: BaseAudioContext,
  o: EffectStageOptions<FormantParams>,
): Promise<WorkletStageHandle<FormantParams>> {
  return createWorkletStage(ctx, 'formant', o, 0);
}

export function createCombStage(
  ctx: BaseAudioContext,
  o: EffectStageOptions<CombParams>,
): Promise<WorkletStageHandle<CombParams>> {
  return createWorkletStage(ctx, 'comb', o, 0);
}

function applyFilter(
  ctx: BaseAudioContext,
  bq: BiquadFilterNode,
  p: BassFilterParams,
  smooth: boolean,
): void {
  const f = clampCutoff(p.cutoffHz, ctx.sampleRate);
  const q = qToDb(resonanceToQ(p.resonance));
  if (smooth) {
    smoothTo(bq.frequency, f, ctx.currentTime);
    smoothTo(bq.Q, q, ctx.currentTime);
  } else {
    bq.frequency.value = f;
    bq.Q.value = q;
  }
}

/** Native lowpass BiquadFilterNode (Q in dB, from synth-core's resonance mapping). */
export function createFilterStage(
  ctx: BaseAudioContext,
  params: Partial<BassFilterParams> = {},
  bypassed = false,
  matchedBypass = true,
): FilterStageHandle {
  let p = sanitizeBassFilter(params);
  const bq = ctx.createBiquadFilter();
  bq.type = 'lowpass';
  applyFilter(ctx, bq, p, false);
  const s = slot(ctx, bq, 0, bypassed, matchedBypass);
  return {
    id: 'filter',
    filter: bq,
    input: s.input,
    output: s.output,
    latencySeconds: 0,
    get bypassed() {
      return s.bypassed;
    },
    setBypass: (b) => s.setBypass(b),
    getMatchState: s.getMatchState,
    setMatchedBypass: (on) => s.setMatchedBypass(on),
    remeasure: s.remeasure,
    scheduleRemeasure: s.scheduleRemeasure,
    setParams: (patch) => {
      p = sanitizeBassFilter({ ...p, ...patch });
      applyFilter(ctx, bq, p, true);
      s.scheduleRemeasure();
    },
    dispose: () => s.dispose(),
  };
}

export interface BassChainStages {
  fm: FmSourceHandle;
  distortion: WorkletStageHandle<DistortionParams>;
  formant: WorkletStageHandle<FormantParams>;
  comb: WorkletStageHandle<CombParams>;
  filter: FilterStageHandle;
}

export interface BassChain extends AudioProcessor {
  readonly stages: BassChainStages;
  readonly params: Readonly<BassChainParams>;
  readonly latencySeconds: number;
  /** Merges a patch into every affected stage (bypass flags crossfade). */
  setParams(patch: BassChainPatch): void;
  /** Sends a full settings set (a preset) to every stage. Call engine.remeasure({ reset: true }) if matching is on. */
  applyPreset(chain: BassChainParams): void;
  setBypass(id: BassStageId, bypass: boolean): void;
  /** Matched bypass on or off for every effect stage. */
  setMatchedBypass(on: boolean): void;
  /** Matched-bypass state of each effect stage (the FM source has none). */
  getMatchStates(): Record<BassEffectStageId, StageMatchInfo>;
  noteOn(hz: number): void;
  noteOff(): void;
  /**
   * Disconnects the stages and stops the worklets. The caller owns disposal: detach() from
   * attachBassChainToEngine does not dispose, and the two may be called in either order.
   */
  dispose(): void;
}

export type BassEffectStageId = Exclude<BassStageId, 'fm'>;
const EFFECT_STAGES: readonly BassEffectStageId[] = [
  'distortion',
  'formant',
  'comb',
  'filter',
];

export interface BassChainOptions extends WorkletFactoryOptions {
  params?: Partial<BassChainParams>;
  /** Loudness-matched bypass on every effect stage. Default true. */
  matchedBypass?: boolean;
}

/** Creates the whole chain (one module load, four worklets and a biquad). */
export async function createBassChain(
  ctx: BaseAudioContext,
  o: BassChainOptions,
): Promise<BassChain> {
  let p = sanitizeBassChain({ ...DEFAULT_BASS_CHAIN, ...o.params });
  const matchedBypass = o.matchedBypass ?? true;
  const w = {
    moduleUrl: o.moduleUrl,
    AudioWorkletNodeCtor: o.AudioWorkletNodeCtor,
    matchedBypass,
  };
  const fm = await createFmSource(ctx, {
    moduleUrl: o.moduleUrl,
    AudioWorkletNodeCtor: o.AudioWorkletNodeCtor,
    oversample: p.oversample,
    params: { ...p.fm, bypass: p.bypass.fm },
  });
  const distortion = await createDistortionStage(ctx, {
    ...w,
    oversample: p.oversample,
    params: p.distortion,
    bypassed: p.bypass.distortion,
  });
  const formant = await createFormantStage(ctx, {
    ...w,
    params: p.formant,
    bypassed: p.bypass.formant,
  });
  const comb = await createCombStage(ctx, {
    ...w,
    params: p.comb,
    bypassed: p.bypass.comb,
  });
  const filter = createFilterStage(
    ctx,
    p.filter,
    p.bypass.filter,
    matchedBypass,
  );
  const stages: BassChainStages = { fm, distortion, formant, comb, filter };
  const level = ctx.createGain();
  level.gain.value = dbToGain(p.levelDb);
  const sink = ctx.createGain(); // processor-slot input: the stems stop here

  const order = BASS_STAGE_ORDER.map((id) => stages[id]);
  for (let i = 0; i + 1 < order.length; i++)
    order[i].output.connect(order[i + 1].input);
  filter.output.connect(level);

  const send = (
    next: BassChainParams,
    patch: BassChainPatch,
    full: boolean,
  ) => {
    if (full || patch.fm || patch.bypass?.fm !== undefined)
      fm.setParams({ ...next.fm, bypass: next.bypass.fm });
    if (full || patch.distortion) distortion.setParams(next.distortion);
    if (full || patch.formant) formant.setParams(next.formant);
    if (full || patch.comb) comb.setParams(next.comb);
    if (full || patch.filter) filter.setParams(next.filter);
    // earliest stage whose sound changes: every matched stage after it has a new input
    const first = BASS_STAGE_ORDER.findIndex(
      (id) => patch[id] !== undefined || next.bypass[id] !== p.bypass[id],
    );
    for (const id of BASS_STAGE_ORDER)
      if (id !== 'fm' && stages[id].bypassed !== next.bypass[id])
        stages[id].setBypass(next.bypass[id]);
    if (!full && first >= 0)
      for (const id of EFFECT_STAGES)
        if (BASS_STAGE_ORDER.indexOf(id) > first)
          stages[id].scheduleRemeasure();
    if (full || patch.levelDb !== undefined)
      smoothTo(level.gain, dbToGain(next.levelDb), ctx.currentTime);
    // a preset is a large change: drop every trim to 0 dB and measure afresh
    if (full)
      for (const id of EFFECT_STAGES) stages[id].remeasure({ reset: true });
  };

  const chain: BassChain = {
    input: sink,
    output: level,
    stages,
    latencySeconds: bassChainLatencySamples(p.oversample) / ctx.sampleRate,
    get params() {
      return p;
    },
    setParams(patch) {
      const next = mergeBassChain(p, patch);
      send(next, patch, false);
      p = next;
    },
    applyPreset(chain) {
      const next = sanitizeBassChain({ ...chain, oversample: p.oversample });
      send(next, {}, true);
      p = next;
    },
    setBypass(id, bypass) {
      chain.setParams({ bypass: { [id]: bypass } });
    },
    setMatchedBypass(on) {
      for (const id of EFFECT_STAGES) stages[id].setMatchedBypass(on);
    },
    getMatchStates() {
      return Object.fromEntries(
        EFFECT_STAGES.map((id) => [id, stages[id].getMatchState()]),
      ) as Record<BassEffectStageId, StageMatchInfo>;
    },
    noteOn: (hz) => fm.noteOn(hz),
    noteOff: () => fm.noteOff(),
    dispose() {
      for (const s of order) s.dispose();
      // `level` keeps its connection to whatever the caller connected it to (the engine's
      // processor slot): the engine disconnects it itself in setProcessor(null), and that
      // throws in a real browser if the connection is already gone.
      safeDisconnect(sink);
    },
  };
  return chain;
}

/**
 * Plugs the chain into a started engine: A/B on B (nothing to compare for a source) and loudness
 * matching off (the dry bus is silent). Returns detach(), which clears the processor and restores
 * the previous bypass and matching state. detach() does not dispose the chain (the caller owns
 * it); detach and chain.dispose() are safe in either order.
 */
export function attachBassChainToEngine(
  engine: AudioEngine,
  chain: BassChain,
): () => void {
  if (!engine.context)
    throw new Error(
      'Start the engine (from a user gesture) before attaching the bass chain.',
    );
  const prevBypassed = engine.bypassed;
  const prevMatching = engine.getMatchState().enabled;
  engine.setBypass(false);
  engine.setMatchingEnabled(false);
  engine.setProcessor({
    input: chain.input,
    output: chain.output,
    latencySeconds: chain.latencySeconds,
    dispose: () => chain.noteOff(),
  });
  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    engine.setProcessor(null);
    engine.setBypass(prevBypassed);
    engine.setMatchingEnabled(prevMatching);
  };
}
