/**
 * Linkwitz-Riley band splitter built from native BiquadFilterNodes. The graph is exactly
 * `bandPaths()` from `bands-core.ts` (tested against the mock graph), with the high-pass
 * trunk shared between bands:
 *
 * ```text
 * input -+-> LP(c0)·LP(c0) -> AP(c1) -> AP(c2) ---------------------> band 0 -> mask 0 -+
 *        +-> HP(c0)·HP(c0) -+-> LP(c1)·LP(c1) -> AP(c2) -----------> band 1 -> mask 1 -+-> output
 *                           +-> HP(c1)·HP(c1) -+-> LP(c2)·LP(c2) ---> band 2 -> mask 2 -+
 *                                              +-> HP(c2)·HP(c2) ---> band 3 -> mask 3 -+
 * ```
 *
 * Each LR4 is two Butterworth biquads. On a node that is `Q = 20·log10(1/√2) = −3.01`,
 * because lowpass/highpass Q is in dB in Web Audio. The LR4 allpass compensation
 * (LP4 + HP4 at fc) is one native `allpass` biquad with linear Q = 1/√2, which is the same
 * transfer function (tested in `bands-core.test.ts`) at a quarter of the cost.
 *
 * Latency is 0 (IIR filters only), so it fits `engine.setProcessor()` without delaying the
 * dry path. The phase of the sum is not flat (it is the product of the allpasses); the A/B
 * difference you can hear with all bands on is that phase shift, not a level change.
 */

import {
  type BandState,
  bandGains,
  bandPaths,
  clampCrossover,
  toWebAudioBiquad,
  validateCrossovers,
} from './bands-core';
import type { AudioProcessor } from './engine';

export interface BandSplitterOptions {
  /** 1–3 strictly increasing crossover frequencies (2–4 bands), Hz. */
  crossovers: readonly number[];
  /** Time constant of the solo/mute gain and crossover moves, s. Default 0.01. */
  smoothingSeconds?: number;
}

/** Something to put between a band and its mask gain (5.2: a per-band compressor). */
export interface BandInsert {
  input: AudioNode;
  output: AudioNode;
}

export interface BandSplitterHandle extends AudioProcessor {
  readonly input: GainNode;
  /** Sum of the bands after solo/mute. */
  readonly output: GainNode;
  readonly latencySeconds: 0;
  readonly bandCount: number;
  readonly crossovers: readonly number[];
  /** Raw per-band outputs (before inserts and solo/mute). Connect anything to them. */
  readonly bandOutputs: readonly AudioNode[];
  readonly bandStates: readonly BandState[];
  /** Current mask gain per band (0 or 1). */
  readonly gains: readonly number[];
  setSolo(band: number, solo: boolean): void;
  setMute(band: number, muted: boolean): void;
  /** Moves a crossover (clamped to keep the order); returns the value applied, Hz. */
  setCrossover(index: number, hz: number): number;
  /**
   * Routes band -> insert -> mask instead of band -> mask. `null` removes it. The insert
   * must have zero latency (or every band needs the same), or the sum stops being flat.
   */
  setInsert(band: number, insert: BandInsert | null): void;
  dispose(): void;
}

export function createBandSplitter(
  ctx: BaseAudioContext,
  options: BandSplitterOptions,
): BandSplitterHandle {
  let crossovers = [...options.crossovers];
  validateCrossovers(crossovers, ctx.sampleRate);
  const tau = options.smoothingSeconds ?? 0.01;
  const paths = bandPaths(crossovers);
  const bandCount = paths.length;
  const created: AudioNode[] = [];
  const byCrossover: BiquadFilterNode[][] = crossovers.map(() => []);

  const gainNode = (): GainNode => {
    const g = ctx.createGain();
    g.gain.value = 1;
    created.push(g);
    return g;
  };
  const input = gainNode();
  const output = gainNode();

  // Shared trunk: trunk[k] is the signal after HP(c0) … HP(c(k−1)).
  let trunk: AudioNode = input;
  const bandOutputs: GainNode[] = [];
  const masks: GainNode[] = [];
  for (let k = 0; k < bandCount; k++) {
    // stages of this band after the shared high-pass trunk
    const own = paths[k].slice(2 * k);
    let node: AudioNode = trunk;
    let nextTrunk: AudioNode | null = null;
    for (const stage of own) {
      const wa = toWebAudioBiquad(stage);
      const bq = ctx.createBiquadFilter();
      bq.type = wa.type;
      bq.frequency.value = wa.frequency;
      bq.Q.value = wa.Q;
      created.push(bq);
      byCrossover[stage.crossover].push(bq);
      node.connect(bq);
      node = bq;
    }
    if (k < bandCount - 1) {
      // continue the trunk with HP(ck)·HP(ck) from the same tap
      let t: AudioNode = trunk;
      const hp = toWebAudioBiquad({
        type: 'highpass',
        frequency: crossovers[k],
        q: Math.SQRT1_2,
        crossover: k,
      });
      for (let i = 0; i < 2; i++) {
        const bq = ctx.createBiquadFilter();
        bq.type = hp.type;
        bq.frequency.value = hp.frequency;
        bq.Q.value = hp.Q;
        created.push(bq);
        byCrossover[k].push(bq);
        t.connect(bq);
        t = bq;
      }
      nextTrunk = t;
    }
    const out = gainNode();
    node.connect(out);
    const mask = gainNode();
    out.connect(mask);
    mask.connect(output);
    bandOutputs.push(out);
    masks.push(mask);
    if (nextTrunk) trunk = nextTrunk;
  }

  const states: BandState[] = paths.map(() => ({ solo: false, muted: false }));
  const inserts: Array<BandInsert | null> = paths.map(() => null);
  let gains = bandGains(states);

  const checkBand = (band: number) => {
    if (!Number.isInteger(band) || band < 0 || band >= bandCount)
      throw new RangeError(
        `Band ${band} is out of range (0–${bandCount - 1}).`,
      );
  };
  const applyGains = () => {
    gains = bandGains(states);
    const now = ctx.currentTime;
    masks.forEach((m, k) => m.gain.setTargetAtTime(gains[k], now, tau));
  };
  const safeDisconnect = (from: AudioNode, to?: AudioNode) => {
    try {
      if (to) from.disconnect(to);
      else from.disconnect();
    } catch {
      // already disconnected
    }
  };

  const handle: BandSplitterHandle = {
    input,
    output,
    latencySeconds: 0,
    bandCount,
    get crossovers() {
      return crossovers;
    },
    bandOutputs,
    get bandStates() {
      return states.map((s) => ({ ...s }));
    },
    get gains() {
      return gains;
    },
    setSolo(band, solo) {
      checkBand(band);
      states[band].solo = solo;
      applyGains();
    },
    setMute(band, muted) {
      checkBand(band);
      states[band].muted = muted;
      applyGains();
    },
    setCrossover(index, hz) {
      crossovers = clampCrossover(crossovers, index, hz, ctx.sampleRate);
      const f = crossovers[index];
      const now = ctx.currentTime;
      // every stage of this crossover (LP, HP and allpasses) moves together, so the
      // bands stay complementary during the move
      for (const bq of byCrossover[index])
        bq.frequency.setTargetAtTime(f, now, tau);
      return f;
    },
    setInsert(band, insert) {
      checkBand(band);
      const prev = inserts[band];
      if (prev) {
        safeDisconnect(bandOutputs[band], prev.input);
        safeDisconnect(prev.output, masks[band]);
      } else safeDisconnect(bandOutputs[band], masks[band]);
      inserts[band] = insert;
      if (insert) {
        bandOutputs[band].connect(insert.input);
        insert.output.connect(masks[band]);
      } else bandOutputs[band].connect(masks[band]);
    },
    dispose() {
      inserts.forEach((ins, k) => {
        if (ins) safeDisconnect(ins.output, masks[k]);
      });
      for (const n of created) safeDisconnect(n);
    },
  };
  return handle;
}
