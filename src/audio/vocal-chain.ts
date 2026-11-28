/**
 * Reorderable vocal chain: EQ, de-esser, compressor and saturation in series (any order),
 * plus parallel reverb and delay sends ducked by the dry vocal. Fits
 * `engine.setProcessor()`.
 *
 * ```text
 * input -> [slot A] -> [slot B] -> [slot C] -> [slot D] -> fade -> post -+-> output
 *                                                                      +-> sends -> output
 *
 * slot:  in -+-> stage processor -> wet -+-> out
 *            +-> [delay = stage latency] -> dry -+
 * ```
 *
 * - **Bypass** (`setBypass`) crossfades a slot's wet and dry gains with 20 ms linear ramps,
 *   so it never clicks and never touches the wiring. A stage with latency (the compressor's
 *   lookahead) has the same delay on its dry path, so the chain latency is the same whether
 *   the stage is on or bypassed. Caveat: the crossfade is linear in amplitude, so for a stage
 *   that shifts phase (EQ, de-esser, the compressor's lookahead) the wet and dry paths are
 *   not in phase and the sum can dip in level partway through the 20 ms fade.
 * - **Latency** = the sum of the stage latencies (`chainLatencySeconds`), which is
 *   independent of the order. The engine delays its dry (A) path by it.
 * - **Reorder** (`setOrder`, `moveStage`) is glitch-safe: ramp `fade` to 0 over 15 ms,
 *   wait for the ramp to finish (a wall-clock wait plus a margin, then a short poll until
 *   the audio clock `ctx.currentTime` has really passed the fade end, capped at 500 ms),
 *   rewire the slots while the chain is silent, then ramp back to 1. Reorders are queued, so overlapping calls
 *   run one after another.
 * - The sends tap `post`, the processed dry vocal, which is also the ducking key.
 *
 * Browser code passes `compressorWorkletUrl` (from compressor.ts) as `moduleUrl`.
 */

import { type CompressorParams } from './compressor-core';
import { type CompressorHandle, createCompressorNode } from './compressor-node';
import type { AudioProcessor } from './engine';
import {
  BYPASS_FADE_SECONDS,
  DEFAULT_VOCAL_ORDER,
  REORDER_FADE_SECONDS,
  REORDER_MARGIN_SECONDS,
  VOCAL_STAGE_IDS,
  type VocalStageId,
  bypassGains,
  chainLatencySeconds,
  moveStage as moveInOrder,
  validateOrder,
} from './vocal-chain-core';
import { type DeEsserHandle, createDeEsser } from './vocal-deesser';
import type { DeEsserParams } from './vocal-deesser-core';
import { type VocalEqHandle, createVocalEq } from './vocal-eq';
import type { VocalEqParams } from './vocal-eq-core';
import { rampTo, safeDisconnect } from './vocal-graph-util';
import { type SaturationHandle, createSaturation } from './vocal-saturation';
import type { SaturationParams } from './vocal-saturation-core';
import {
  type VocalSendsHandle,
  type VocalSendsOptions,
  createVocalSends,
} from './vocal-sends';

/** Vocal compressor defaults (a gentle leveller with a little lookahead). */
export const VOCAL_COMPRESSOR_DEFAULTS: Readonly<
  Partial<CompressorParams> & { lookaheadMs: number }
> = {
  thresholdDb: -24,
  ratio: 3,
  kneeDb: 6,
  attackMs: 5,
  releaseMs: 80,
  detection: 'rms',
  rmsMs: 10,
  lookaheadMs: 2,
};

export interface VocalChainOptions {
  /** URL of the compressor worklet (used by the de-esser, compressor and both ducks). */
  moduleUrl: string | URL;
  AudioWorkletNodeCtor?: typeof AudioWorkletNode;
  order?: readonly VocalStageId[];
  eq?: Partial<VocalEqParams>;
  deesser?: Partial<DeEsserParams>;
  compressor?: Partial<CompressorParams> & { lookaheadMs?: number };
  saturation?: Partial<SaturationParams>;
  sends?: Omit<VocalSendsOptions, 'moduleUrl' | 'AudioWorkletNodeCtor' | 'key'>;
  /** Timer used between fade-out and rewire. Injected by tests. */
  wait?: (ms: number) => Promise<void>;
}

export interface StageSlot {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly wet: GainNode;
  readonly dry: GainNode;
  /** Dry-path delay equal to the stage latency, or null when the stage has none. */
  readonly dryDelay: DelayNode | null;
  readonly processor: AudioProcessor;
}

export interface VocalChainHandle extends AudioProcessor {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly latencySeconds: number;
  readonly order: readonly VocalStageId[];
  readonly slots: Readonly<Record<VocalStageId, StageSlot>>;
  readonly eq: VocalEqHandle;
  readonly deesser: DeEsserHandle;
  readonly compressor: CompressorHandle;
  readonly saturation: SaturationHandle;
  readonly sends: VocalSendsHandle;
  /** Reorder fade gain (after the last stage). */
  readonly fade: GainNode;
  /** Processed dry vocal: feeds the output and the sends (and keys the ducks). */
  readonly post: GainNode;
  /** Glitch-safe reorder. Rejects (and changes nothing) for an invalid order. */
  setOrder(order: readonly VocalStageId[]): Promise<void>;
  /** Moves one stage by `delta` places (clamped at the ends). */
  moveStage(id: VocalStageId, delta: number): Promise<void>;
  setBypass(id: VocalStageId, bypassed: boolean): void;
  isBypassed(id: VocalStageId): boolean;
  dispose(): void;
}

/** Poll interval while waiting for the audio clock to reach the end of the reorder fade, ms. */
export const REORDER_POLL_MS = 10;
/** Most polls (so at most REORDER_POLL_MAX * REORDER_POLL_MS = 500 ms extra) before rewiring anyway. */
export const REORDER_POLL_MAX = 50;

const defaultWait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function createVocalChain(
  ctx: BaseAudioContext,
  options: VocalChainOptions,
): Promise<VocalChainHandle> {
  const { moduleUrl, AudioWorkletNodeCtor } = options;
  const wait = options.wait ?? defaultWait;
  let order = validateOrder(options.order ?? DEFAULT_VOCAL_ORDER);

  const eq = createVocalEq(ctx, options.eq);
  const deesser = await createDeEsser(ctx, {
    moduleUrl,
    AudioWorkletNodeCtor,
    ...options.deesser,
  });
  const compressor = await createCompressorNode(ctx, {
    moduleUrl,
    AudioWorkletNodeCtor,
    ...VOCAL_COMPRESSOR_DEFAULTS,
    ...options.compressor,
  });
  const saturation = createSaturation(ctx, options.saturation);

  const created: AudioNode[] = [];
  const gain = (value: number) => {
    const g = ctx.createGain();
    g.gain.value = value;
    created.push(g);
    return g;
  };

  const makeSlot = (processor: AudioProcessor): StageSlot => {
    const input = gain(1);
    const output = gain(1);
    const { wet: w, dry: d } = bypassGains(false);
    const wet = gain(w);
    const dry = gain(d);
    const latency = chainLatencySeconds([processor.latencySeconds ?? 0]);
    let dryDelay: DelayNode | null = null;
    input.connect(processor.input);
    processor.output.connect(wet);
    wet.connect(output);
    if (latency > 0) {
      dryDelay = ctx.createDelay(Math.max(1, latency));
      dryDelay.delayTime.value = latency;
      created.push(dryDelay);
      input.connect(dryDelay);
      dryDelay.connect(dry);
    } else input.connect(dry);
    dry.connect(output);
    return { input, output, wet, dry, dryDelay, processor };
  };

  const slots: Record<VocalStageId, StageSlot> = {
    eq: makeSlot(eq),
    deesser: makeSlot(deesser),
    compressor: makeSlot(compressor),
    saturation: makeSlot(saturation),
  };
  const bypassed: Record<VocalStageId, boolean> = {
    eq: false,
    deesser: false,
    compressor: false,
    saturation: false,
  };

  const input = gain(1);
  const output = gain(1);
  const fade = gain(1);
  const post = gain(1);
  fade.connect(post);
  post.connect(output);
  const sends = await createVocalSends(ctx, {
    ...options.sends,
    moduleUrl,
    AudioWorkletNodeCtor,
  });
  post.connect(sends.input);
  sends.output.connect(output);

  const unwire = () => {
    safeDisconnect(input, slots[order[0]].input);
    order.forEach((id, i) =>
      safeDisconnect(
        slots[id].output,
        i + 1 < order.length ? slots[order[i + 1]].input : fade,
      ),
    );
  };
  const wire = () => {
    input.connect(slots[order[0]].input);
    order.forEach((id, i) =>
      slots[id].output.connect(
        i + 1 < order.length ? slots[order[i + 1]].input : fade,
      ),
    );
  };
  wire();

  const latencySeconds = chainLatencySeconds(
    VOCAL_STAGE_IDS.map((id) => slots[id].processor.latencySeconds ?? 0),
  );
  let queue: Promise<void> = Promise.resolve();
  let disposed = false;
  /** Runs reorders one after another; a failed job does not block the next. */
  const enqueue = (job: () => Promise<void>): Promise<void> => {
    const p = queue.then(job);
    queue = p.catch(() => undefined);
    return p;
  };
  const reorder = async (target: VocalStageId[]) => {
    if (disposed || target.every((id, i) => id === order[i])) return;
    const fadeEnd = ctx.currentTime + REORDER_FADE_SECONDS;
    rampTo(fade.gain, 0, ctx.currentTime, REORDER_FADE_SECONDS);
    await wait((REORDER_FADE_SECONDS + REORDER_MARGIN_SECONDS) * 1000);
    // The fade runs on the audio clock, the wait on the wall clock; they drift apart (a
    // suspended or throttled context, a busy main thread). Rewire only once the audio clock
    // has reached the end of the fade, polling briefly, with a cap so a stalled clock
    // cannot hang the queue.
    for (
      let i = 0;
      i < REORDER_POLL_MAX && !disposed && ctx.currentTime < fadeEnd;
      i++
    )
      await wait(REORDER_POLL_MS);
    if (disposed) return;
    unwire();
    order = target;
    wire();
    rampTo(fade.gain, 1, ctx.currentTime, REORDER_FADE_SECONDS);
  };

  const handle: VocalChainHandle = {
    input,
    output,
    latencySeconds,
    get order() {
      return order;
    },
    slots,
    eq,
    deesser,
    compressor,
    saturation,
    sends,
    fade,
    post,
    setOrder(next) {
      let target: VocalStageId[];
      try {
        target = validateOrder(next);
      } catch (err) {
        return Promise.reject(err);
      }
      return enqueue(() => reorder(target));
    },
    moveStage(id, delta) {
      // computed when the job runs, so queued moves build on each other
      return enqueue(() => reorder(moveInOrder(order, id, delta)));
    },
    setBypass(id, value) {
      bypassed[id] = value;
      // Linear crossfade: for phase-shifting stages the wet and dry paths are not in phase,
      // so the level can dip momentarily mid-fade (see the file header).
      const g = bypassGains(value);
      const now = ctx.currentTime;
      rampTo(slots[id].wet.gain, g.wet, now, BYPASS_FADE_SECONDS);
      rampTo(slots[id].dry.gain, g.dry, now, BYPASS_FADE_SECONDS);
    },
    isBypassed(id) {
      return bypassed[id];
    },
    dispose() {
      disposed = true;
      eq.dispose();
      deesser.dispose();
      compressor.dispose();
      saturation.dispose();
      sends.dispose();
      for (const n of created) safeDisconnect(n);
    },
  };
  return handle;
}
