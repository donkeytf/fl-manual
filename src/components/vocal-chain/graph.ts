/**
 * The vocal chain lesson's audio graph: five insert stages in a reorderable series and the
 * sends in parallel at the end. It reuses the stage DSP from task 6.1 (src/audio/vocal-*,
 * the teaching compressor) and plugs into the engine's processor slot, so the safety
 * limiter, master volume and loudness-matched A/B all apply.
 *
 *   vocal source -> head -> [slot] -> [slot] -> [slot] -> [slot] -> [slot] -> fade -> post -+-> output
 *                                                                                         +-> sends -> sendsReturn -> output
 *   kick source (backing, optional) -> backing -----------------------------------------------> output
 *
 *   slot:  in -+-> stage -> wet -+-> out        (bypass = 20 ms wet/dry crossfade)
 *              +-> dry ----------+
 *
 * - The chain plays its own copies of the stems (like the compression lesson's sidechain
 *   demos): the kick must not go through the vocal chain, and the engine bus carries both.
 *   The engine still plays the same stems on its bus, which is what you hear as A.
 * - **Reorder** runs a `planRewire` plan (chain-plan.ts) while the chain is faded out:
 *   fade to 0 over 15 ms, wait until the audio clock has passed the end of the fade, swap
 *   only the edges that change, fade back in over 15 ms. Reorders are queued.
 * - The sends tap `post`, so they always hear the end of the series, and the dry vocal at
 *   that point keys their ducking.
 */

import {
  type CompressorHandle,
  createCompressorNode,
} from '../../audio/compressor-node';
import type { AudioProcessor } from '../../audio/engine';
import type { WebAudioBiquadParams } from '../../audio/eq-core';
import { REORDER_POLL_MAX, REORDER_POLL_MS } from '../../audio/vocal-chain';
import {
  BYPASS_FADE_SECONDS,
  REORDER_FADE_SECONDS,
  REORDER_MARGIN_SECONDS,
  bypassGains,
  chainLatencySeconds,
} from '../../audio/vocal-chain-core';
import { type DeEsserHandle, createDeEsser } from '../../audio/vocal-deesser';
import { rampTo, safeDisconnect, smoothTo } from '../../audio/vocal-graph-util';
import {
  type SaturationHandle,
  createSaturation,
} from '../../audio/vocal-saturation';
import {
  type VocalSendsHandle,
  createVocalSends,
} from '../../audio/vocal-sends';
import {
  type ChainPoint,
  INSERT_STAGE_IDS,
  type InsertStageId,
  type StageId,
  chainEdges,
  planRewire,
  sameOrder,
  validateOrder,
} from './chain-plan';
import {
  type ChainSettings,
  FIXED,
  biquadSettings,
  cleanupBands,
  deesserBand,
  toneBands,
} from './model';

/** Fade-out before the chain's own sources stop. */
export const STOP_FADE_SEC = 0.015;

export interface LessonEq extends AudioProcessor {
  readonly input: BiquadFilterNode;
  readonly output: BiquadFilterNode;
  readonly filters: readonly BiquadFilterNode[];
  /** Smoothly moves every biquad to new values (the filter types and count stay fixed). */
  set(settings: readonly WebAudioBiquadParams[]): void;
  dispose(): void;
}

/** A fixed series of native biquads, moved with 10 ms smoothing (no zipper noise). */
export function createLessonEq(
  ctx: BaseAudioContext,
  settings: readonly WebAudioBiquadParams[],
): LessonEq {
  const filters = settings.map((s) => {
    const f = ctx.createBiquadFilter();
    f.type = s.type;
    f.frequency.value = s.frequency;
    f.Q.value = s.Q;
    f.gain.value = s.gain;
    return f;
  });
  for (let i = 1; i < filters.length; i++) filters[i - 1].connect(filters[i]);
  return {
    input: filters[0],
    output: filters[filters.length - 1],
    latencySeconds: 0,
    filters,
    set(next) {
      const now = ctx.currentTime;
      next.forEach((s, i) => {
        const f = filters[i];
        if (!f) return;
        smoothTo(f.frequency, s.frequency, now);
        smoothTo(f.Q, s.Q, now);
        smoothTo(f.gain, s.gain, now);
      });
    },
    dispose() {
      for (const f of filters) safeDisconnect(f);
    },
  };
}

export interface StageSlot {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly wet: GainNode;
  readonly dry: GainNode;
  readonly processor: AudioProcessor;
}

export interface ChainBuffers {
  vocal: AudioBuffer;
  backing?: AudioBuffer;
}

export interface GraphDeps {
  /** URL of the compressor worklet (compressor, de-esser and both ducks use it). */
  moduleUrl: string | URL;
  AudioWorkletNodeCtor?: typeof AudioWorkletNode;
  /** Timer between fade-out and rewire. Injected by tests. */
  wait?: (ms: number) => Promise<void>;
}

export interface LessonChain extends AudioProcessor {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly latencySeconds: number;
  /** The order that is wired right now (changes when a queued reorder lands). */
  readonly order: readonly InsertStageId[];
  readonly reordering: boolean;
  readonly head: GainNode;
  readonly slots: Readonly<Record<InsertStageId, StageSlot>>;
  readonly fade: GainNode;
  readonly post: GainNode;
  readonly sendsReturn: GainNode;
  readonly backing: GainNode | null;
  readonly cleanup: LessonEq;
  readonly tone: LessonEq;
  readonly compressor: CompressorHandle;
  readonly deesser: DeEsserHandle;
  readonly saturation: SaturationHandle;
  readonly sends: VocalSendsHandle;
  readonly ownSources: boolean;
  /** Pushes the parameters of `stages` from `s` to the nodes. */
  applyParams(s: ChainSettings, stages: readonly StageId[]): void;
  setBypass(id: StageId, bypassed: boolean): void;
  isBypassed(id: StageId): boolean;
  /** Glitch-safe, queued reorder. Rejects (and changes nothing) for an invalid order. */
  setOrder(order: readonly InsertStageId[]): Promise<void>;
  startSources(when: number, loopEnd: number): void;
  stopSources(): void;
  meters(): { compressorGrDb: number; deesserGrDb: number };
  dispose(): void;
}

const defaultWait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function buildLessonChain(
  ctx: BaseAudioContext,
  settings: ChainSettings,
  deps: GraphDeps,
  buffers?: ChainBuffers,
): Promise<LessonChain> {
  const { moduleUrl, AudioWorkletNodeCtor } = deps;
  const wait = deps.wait ?? defaultWait;
  const p = settings.params;
  let order = validateOrder(settings.order);

  const cleanup = createLessonEq(ctx, biquadSettings(cleanupBands(p.cleanup)));
  const tone = createLessonEq(ctx, biquadSettings(toneBands(p.tone)));
  const compressor = await createCompressorNode(ctx, {
    moduleUrl,
    AudioWorkletNodeCtor,
    ...FIXED.compressor,
    ...p.compressor,
    sidechain: false,
  });
  const deesser = await createDeEsser(ctx, {
    moduleUrl,
    AudioWorkletNodeCtor,
    thresholdDb: p.deesser.thresholdDb,
    ...deesserBand(p.deesser.frequencyHz),
  });
  if (p.deesser.listen) deesser.setListen('detector');
  const saturation = createSaturation(ctx, {
    driveDb: p.saturation.driveDb,
    curve: p.saturation.curve,
  });

  const created: AudioNode[] = [];
  const gain = (value: number) => {
    const g = ctx.createGain();
    g.gain.value = value;
    created.push(g);
    return g;
  };

  const input = gain(1);
  const output = gain(1);
  const head = buffers ? gain(1) : input;
  const fade = gain(1);
  const post = gain(1);

  const bypassed: Record<StageId, boolean> = { ...settings.bypass };
  const makeSlot = (
    id: InsertStageId,
    processor: AudioProcessor,
  ): StageSlot => {
    const g = bypassGains(bypassed[id]);
    const slotIn = gain(1);
    const slotOut = gain(1);
    const wet = gain(g.wet);
    const dry = gain(g.dry);
    slotIn.connect(processor.input);
    processor.output.connect(wet);
    wet.connect(slotOut);
    slotIn.connect(dry);
    dry.connect(slotOut);
    return { input: slotIn, output: slotOut, wet, dry, processor };
  };
  const slots: Record<InsertStageId, StageSlot> = {
    cleanup: makeSlot('cleanup', cleanup),
    compressor: makeSlot('compressor', compressor),
    deesser: makeSlot('deesser', deesser),
    saturation: makeSlot('saturation', saturation),
    tone: makeSlot('tone', tone),
  };

  fade.connect(post);
  post.connect(output);
  const sends = await createVocalSends(ctx, {
    moduleUrl,
    AudioWorkletNodeCtor,
    reverbLevelDb: p.sends.reverbDb,
    delayLevelDb: p.sends.delayDb,
    duck: {
      reverb: { enabled: p.sends.duck },
      delay: { enabled: p.sends.duck },
    },
  });
  const sendsReturn = gain(bypassed.sends ? 0 : 1);
  post.connect(sends.input);
  sends.output.connect(sendsReturn);
  sendsReturn.connect(output);

  const backing = buffers?.backing ? gain(1) : null;
  backing?.connect(output);

  // Series wiring, driven by the same edge list the rewire plans use.
  const fromNode = (pt: ChainPoint): AudioNode =>
    pt === 'in' ? head : pt === 'out' ? fade : slots[pt].output;
  const toNode = (pt: ChainPoint): AudioNode =>
    pt === 'in' ? head : pt === 'out' ? fade : slots[pt].input;
  for (const e of chainEdges(order)) fromNode(e.from).connect(toNode(e.to));

  const latencySeconds = chainLatencySeconds(
    INSERT_STAGE_IDS.map((id) => slots[id].processor.latencySeconds ?? 0),
  );

  let queue: Promise<void> = Promise.resolve();
  let pending = 0;
  let disposed = false;
  const enqueue = (job: () => Promise<void>): Promise<void> => {
    pending++;
    const run = queue.then(job).finally(() => {
      pending--;
    });
    queue = run.catch(() => undefined);
    return run;
  };
  const reorder = async (target: InsertStageId[]) => {
    if (disposed || sameOrder(order, target)) return;
    const fadeEnd = ctx.currentTime + REORDER_FADE_SECONDS;
    rampTo(fade.gain, 0, ctx.currentTime, REORDER_FADE_SECONDS);
    await wait((REORDER_FADE_SECONDS + REORDER_MARGIN_SECONDS) * 1000);
    // The fade runs on the audio clock, the wait on the wall clock: rewire only once the
    // audio clock has passed the end of the fade (capped, so a stalled clock cannot hang).
    for (
      let i = 0;
      i < REORDER_POLL_MAX && !disposed && ctx.currentTime < fadeEnd;
      i++
    )
      await wait(REORDER_POLL_MS);
    if (disposed) return;
    const plan = planRewire(order, target);
    for (const e of plan.disconnect)
      safeDisconnect(fromNode(e.from), toNode(e.to));
    for (const e of plan.connect) fromNode(e.from).connect(toNode(e.to));
    order = target;
    rampTo(fade.gain, 1, ctx.currentTime, REORDER_FADE_SECONDS);
  };

  let sources: AudioBufferSourceNode[] = [];
  const sourceGains = [head, backing].filter(
    (g): g is GainNode => g !== null && g !== input,
  );

  const chain: LessonChain = {
    input,
    output,
    latencySeconds,
    get order() {
      return order;
    },
    get reordering() {
      return pending > 0;
    },
    head,
    slots,
    fade,
    post,
    sendsReturn,
    backing,
    cleanup,
    tone,
    compressor,
    deesser,
    saturation,
    sends,
    ownSources: Boolean(buffers),

    applyParams(s, stages) {
      const q = s.params;
      for (const id of stages) {
        if (id === 'cleanup')
          cleanup.set(biquadSettings(cleanupBands(q.cleanup)));
        else if (id === 'tone') tone.set(biquadSettings(toneBands(q.tone)));
        else if (id === 'compressor') compressor.setParams({ ...q.compressor });
        else if (id === 'deesser') {
          deesser.setParams({
            thresholdDb: q.deesser.thresholdDb,
            ...deesserBand(q.deesser.frequencyHz),
          });
          if ((deesser.listen === 'detector') !== q.deesser.listen)
            deesser.setListen(q.deesser.listen ? 'detector' : 'off');
        } else if (id === 'saturation')
          saturation.setParams({
            driveDb: q.saturation.driveDb,
            curve: q.saturation.curve,
          });
        else if (id === 'sends') {
          sends.setSendLevelDb('reverb', q.sends.reverbDb);
          sends.setSendLevelDb('delay', q.sends.delayDb);
          for (const send of ['reverb', 'delay'] as const)
            if (sends.duckParams[send].enabled !== q.sends.duck)
              sends.setDuck(send, { enabled: q.sends.duck });
        }
      }
    },

    setBypass(id, value) {
      bypassed[id] = value;
      const now = ctx.currentTime;
      if (id === 'sends') {
        rampTo(sendsReturn.gain, value ? 0 : 1, now, BYPASS_FADE_SECONDS);
        return;
      }
      const g = bypassGains(value);
      rampTo(slots[id].wet.gain, g.wet, now, BYPASS_FADE_SECONDS);
      rampTo(slots[id].dry.gain, g.dry, now, BYPASS_FADE_SECONDS);
    },

    isBypassed(id) {
      return bypassed[id];
    },

    setOrder(next) {
      let target: InsertStageId[];
      try {
        target = validateOrder(next);
      } catch (err) {
        return Promise.reject(err);
      }
      return enqueue(() => reorder(target));
    },

    startSources(when, loopEnd) {
      if (!buffers) return;
      chain.stopSources();
      const t = Math.max(when, ctx.currentTime);
      for (const g of sourceGains) {
        g.gain.cancelScheduledValues(ctx.currentTime);
        g.gain.setValueAtTime(1, t);
      }
      const pairs: [AudioBuffer, AudioNode][] = [[buffers.vocal, head]];
      if (buffers.backing && backing) pairs.push([buffers.backing, backing]);
      sources = pairs.map(([buf, dest]) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.loopStart = 0;
        src.loopEnd = loopEnd;
        src.connect(dest);
        src.start(when, 0);
        return src;
      });
    },

    stopSources() {
      const old = sources;
      sources = [];
      if (old.length === 0) return;
      const t = ctx.currentTime;
      // ramp to 0 first, then stop: a hard stop mid-waveform clicks
      for (const g of sourceGains) rampTo(g.gain, 0, t, STOP_FADE_SEC);
      for (const s of old) {
        try {
          s.stop(t + STOP_FADE_SEC + 0.005);
        } catch {
          // never started
        }
        s.onended = () => s.disconnect();
      }
    },

    meters() {
      return {
        compressorGrDb: compressor.meter.gainReductionDb,
        deesserGrDb: deesser.meter.gainReductionDb,
      };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      chain.stopSources();
      cleanup.dispose();
      tone.dispose();
      compressor.dispose();
      deesser.dispose();
      saturation.dispose();
      sends.dispose();
      for (const n of created) safeDisconnect(n);
    },
  };
  return chain;
}
