/**
 * The growl builder's audio graph: the bass chain from src/audio/bass-graph.ts (built through
 * its public createBassChain, with its loudness-matched bypass) plus the lesson's own parts
 * after it, all native nodes:
 *
 *   chain.output -> fm trim -> pre -+-> dry (bypassed split, at its trim) -------------------+-> out
 *                                   +-> high-pass -> high-pass -+-> split -> wet (split on) --+
 *   sine osc -> env -> sub level -> delay (chain latency) ------+
 *   taps: pre -> K-weighting -> analyser,   split -> K-weighting -> analyser
 *
 * - Matching follows one block at a time (setMatchTarget): the block being compared gets a
 *   loudness-matched bypass, every other block a plain unity bypass, so the blocks you are not
 *   comparing never move the level (spec §5 asks for the A/B to be matched).
 * - FM trim: the offline match of a bypassed FM source (match.ts), set by the session while the
 *   FM is the compared block; 0 dB otherwise.
 * - Sub split: a bypassable slot with the chain stages' matched bypass (when it is compared). The split's output is
 *   the reference; while bypassed, the unsplit growl plays at a static trim measured from the
 *   two K-weighted taps with bass-match-core's stageMatchStep (2 s of gated audio, then held;
 *   re-measured 250 ms after a change, reset by presets), exactly the stages' method.
 * - The sine sub follows the notes: re-pitched at note-on, a linear envelope with the FM amp
 *   envelope's attack and release, delayed by the chain latency so it lines up with the growl.
 *   render.ts models exactly this offline.
 *
 * attachRigToEngine() mirrors attachBassChainToEngine(): the rig goes into the engine's
 * processor slot (safety limiter, master volume), the engine's A/B is set to B and its own
 * matching turned off (it would compare against a silent dry bus).
 */

import type {
  BassChain,
  BassChainParams,
  BassChainPatch,
} from '../../audio/bass';
import { bassChainLatencySamples } from '../../audio/bass-chain-core';
import {
  type StageMatchInfo,
  type StageMatchState,
  stageMatchInfo,
  stageMatchReset,
  stageMatchStep,
  stageRemeasure,
} from '../../audio/bass-match-core';
import { dbToGain } from '../../audio/db';
import type { AudioEngine } from '../../audio/engine';
import { createKWeighting } from '../../audio/k-weighting';
import { meanSquare } from '../../audio/loudness';
import { createRemeasureScheduler } from '../../audio/remeasure';
import { rampTo, safeDisconnect, smoothTo } from '../../audio/vocal-graph-util';
import type { BlockId, GrowlSettings, SubSplit } from './model';
import { CROSSOVER_Q_DB } from './render';

/** Sub split crossfade, s (the same as the chain's bypass fade). */
export const SPLIT_FADE_SECONDS = 0.02;
/** Glide of a new trim on an audible path, s (the engine matcher's glide). */
export const TRIM_GLIDE_SECONDS = 0.5;
/** Interval of the sub split's match measurement, ms (the chain stages use the same). */
export const SUB_MATCH_INTERVAL_MS = 50;
const TAP_SIZE = 2048;

/** The parts of `next` that differ from `prev`, as a chain patch (an empty object if none). */
export function chainPatch(
  prev: BassChainParams,
  next: BassChainParams,
): BassChainPatch {
  const out: BassChainPatch = {};
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  if (!same(prev.fm, next.fm)) out.fm = next.fm;
  if (!same(prev.distortion, next.distortion)) out.distortion = next.distortion;
  if (!same(prev.formant, next.formant)) out.formant = next.formant;
  if (!same(prev.comb, next.comb)) out.comb = next.comb;
  if (!same(prev.filter, next.filter)) out.filter = next.filter;
  if (!same(prev.bypass, next.bypass)) out.bypass = next.bypass;
  if (prev.levelDb !== next.levelDb) out.levelDb = next.levelDb;
  return out;
}

export interface MatchTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  /** Wall clock, ms. */
  now(): number;
}

const BROWSER_TIMERS: MatchTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  now: () => Date.now(),
};

export interface GrowlRig {
  readonly chain: BassChain;
  readonly input: AudioNode;
  readonly output: AudioNode;
  readonly latencySeconds: number;
  readonly settings: GrowlSettings;
  /**
   * Moves to new settings. `full` (a preset) sends every block's settings, which resets every
   * stage's matched-bypass trim and the sub split's; otherwise only the blocks that changed.
   * Bypass changes crossfade.
   */
  update(next: GrowlSettings, full: boolean): void;
  /** Trim of the bypassed FM source, dB (applied only while the FM is bypassed). */
  setFmTrimDb(db: number): void;
  /**
   * Loudness-matched bypass for `target` only (when `on`); every other chain stage and the sub
   * split get a plain unity bypass. A new target starts its measurement afresh.
   */
  setMatchTarget(target: BlockId | null, on: boolean): void;
  /** The sub split's matched-bypass state, for its badge. */
  subMatchState(): StageMatchInfo;
  /** Restarts the sub split's measurement (`reset` drops its trim to 0 dB). */
  remeasureSub(options?: { reset?: boolean }): void;
  noteOn(hz: number): void;
  noteOff(): void;
  dispose(): void;
}

export type CreateChain = (
  ctx: BaseAudioContext,
  params: BassChainParams,
) => Promise<BassChain>;

export async function createGrowlRig(
  ctx: BaseAudioContext,
  settings: GrowlSettings,
  createChain: CreateChain,
  timers: MatchTimers = BROWSER_TIMERS,
): Promise<GrowlRig> {
  const chain = await createChain(ctx, settings.chain);
  let s = settings;
  const latency =
    bassChainLatencySamples(settings.chain.oversample) / ctx.sampleRate;

  const fmTrim = ctx.createGain();
  const dry = ctx.createGain();
  const hp1 = ctx.createBiquadFilter();
  const hp2 = ctx.createBiquadFilter();
  const split = ctx.createGain();
  const wet = ctx.createGain();
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  const subLevel = ctx.createGain();
  const subDelay = ctx.createDelay(0.05);
  const out = ctx.createGain();
  const sink = ctx.createGain(); // processor-slot input: a dead end
  const kIn = createKWeighting(ctx);
  const kOut = createKWeighting(ctx);
  const tapIn = ctx.createAnalyser();
  const tapOut = ctx.createAnalyser();
  tapIn.fftSize = TAP_SIZE;
  tapOut.fftSize = TAP_SIZE;

  for (const hp of [hp1, hp2]) {
    hp.type = 'highpass';
    hp.Q.value = CROSSOVER_Q_DB;
  }
  osc.type = 'sine';
  env.gain.value = 0;
  subDelay.delayTime.value = latency;

  chain.output.connect(fmTrim);
  fmTrim.connect(dry);
  dry.connect(out);
  fmTrim.connect(hp1);
  hp1.connect(hp2);
  hp2.connect(split);
  osc.connect(env);
  env.connect(subLevel);
  subLevel.connect(subDelay);
  subDelay.connect(split);
  split.connect(wet);
  wet.connect(out);
  fmTrim.connect(kIn.input);
  kIn.output.connect(tapIn);
  split.connect(kOut.input);
  kOut.output.connect(tapOut);
  osc.start();

  // ---- the sub split's matched bypass (the chain stages' method)
  let matched = false;
  let target: { block: BlockId | null; on: boolean } | null = null;
  let m: StageMatchState = stageMatchReset();
  let timer: unknown = null;
  let last = 0;
  const buf = new Float32Array(TAP_SIZE);
  const read = (a: AnalyserNode) => {
    a.getFloatTimeDomainData(buf);
    return meanSquare(buf);
  };
  const maxTickSec = TAP_SIZE / ctx.sampleRate;
  const dryTarget = () =>
    !s.sub.bypass ? 0 : matched ? dbToGain(m.gainDb) : 1;
  const applyDry = (seconds = SPLIT_FADE_SECONDS) =>
    rampTo(dry.gain, dryTarget(), ctx.currentTime, seconds);
  const stop = () => {
    if (timer !== null) timers.clearInterval(timer);
    timer = null;
  };
  const tick = () => {
    const now = timers.now();
    const dt = Math.min((now - last) / 1000, maxTickSec);
    last = now;
    const before = m.gainDb;
    m = stageMatchStep(m, read(tapIn), read(tapOut), dt);
    if (m.gainDb !== before && s.sub.bypass)
      applyDry(m.rampSec > 0 ? m.rampSec : SPLIT_FADE_SECONDS);
    if (m.phase === 'matched') stop();
  };
  const start = () => {
    if (!matched || timer !== null) return;
    last = timers.now();
    timer = timers.setInterval(tick, SUB_MATCH_INTERVAL_MS);
  };
  const remeasureSub = (o?: { reset?: boolean }) => {
    scheduler.cancel();
    m = o?.reset ? stageMatchReset() : stageRemeasure(m);
    if (o?.reset && s.sub.bypass) applyDry();
    start();
  };
  const scheduler = createRemeasureScheduler(() => ({
    remeasure: () => remeasureSub(),
  }));

  const setSub = (p: SubSplit, smooth: boolean) => {
    const now = ctx.currentTime;
    for (const hp of [hp1, hp2]) {
      if (smooth) smoothTo(hp.frequency, p.crossoverHz, now);
      else hp.frequency.value = p.crossoverHz;
    }
    if (smooth) smoothTo(subLevel.gain, dbToGain(p.subLevelDb), now);
    else subLevel.gain.value = dbToGain(p.subLevelDb);
  };
  setSub(s.sub, false);
  wet.gain.value = s.sub.bypass ? 0 : 1;
  dry.gain.value = dryTarget();
  start();

  const nodes: AudioNode[] = [
    fmTrim,
    dry,
    hp1,
    hp2,
    split,
    wet,
    osc,
    env,
    subLevel,
    subDelay,
    out,
    sink,
    kIn.input,
    kIn.output,
    kOut.input,
    kOut.output,
    tapIn,
    tapOut,
  ];

  return {
    chain,
    input: sink,
    output: out,
    latencySeconds: chain.latencySeconds,
    get settings() {
      return s;
    },
    update(next, full) {
      const prev = s;
      if (full) chain.applyPreset(next.chain);
      else {
        const patch = chainPatch(prev.chain, next.chain);
        if (Object.keys(patch).length > 0) chain.setParams(patch);
      }
      s = next;
      const subParams =
        next.sub.crossoverHz !== prev.sub.crossoverHz ||
        next.sub.subLevelDb !== prev.sub.subLevelDb;
      if (full || subParams) setSub(next.sub, true);
      if (full || next.sub.bypass !== prev.sub.bypass) {
        rampTo(
          wet.gain,
          next.sub.bypass ? 0 : 1,
          ctx.currentTime,
          SPLIT_FADE_SECONDS,
        );
        applyDry();
      }
      // the split hears everything upstream: any change re-measures it
      if (full) remeasureSub({ reset: true });
      else if (next !== prev) scheduler.schedule();
    },
    setFmTrimDb(db) {
      const g = s.chain.bypass.fm ? dbToGain(db) : 1;
      rampTo(fmTrim.gain, g, ctx.currentTime, SPLIT_FADE_SECONDS);
    },
    setMatchTarget(block, on) {
      const changed = !target || target.block !== block || target.on !== on;
      target = { block, on };
      chain.setMatchedBypass(false);
      if (on && block && block !== 'fm' && block !== 'sub') {
        const st = chain.stages[block];
        st.setMatchedBypass(true);
        if (changed) st.remeasure({ reset: true });
      }
      matched = on && block === 'sub';
      if (matched) {
        if (changed) remeasureSub({ reset: true });
        else start();
      } else stop();
      applyDry();
    },
    subMatchState: () => stageMatchInfo(m, matched),
    remeasureSub,
    noteOn(hz) {
      chain.noteOn(hz);
      const now = ctx.currentTime;
      osc.frequency.setValueAtTime(hz, now);
      rampTo(env.gain, 1, now, s.chain.fm.ampEnv.attack);
    },
    noteOff() {
      chain.noteOff();
      rampTo(env.gain, 0, ctx.currentTime, s.chain.fm.ampEnv.release);
    },
    dispose() {
      stop();
      scheduler.cancel();
      try {
        osc.stop();
      } catch {
        // never started or already stopped
      }
      chain.dispose();
      for (const n of nodes) safeDisconnect(n);
    },
  };
}

/** Plugs the rig into a started engine. Returns detach(), which restores the engine's A/B and matching. */
export function attachRigToEngine(
  engine: AudioEngine,
  rig: GrowlRig,
): () => void {
  if (!engine.context)
    throw new Error(
      'Start the engine (from a user gesture) before attaching the growl builder.',
    );
  const prevBypassed = engine.bypassed;
  const prevMatching = engine.getMatchState().enabled;
  engine.setBypass(false);
  engine.setMatchingEnabled(false);
  engine.setProcessor({
    input: rig.input,
    output: rig.output,
    latencySeconds: rig.latencySeconds,
    dispose: () => rig.noteOff(),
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
