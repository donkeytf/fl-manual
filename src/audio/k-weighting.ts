/**
 * The rough K-weighting pre-filter the loudness matchers use (BS.1770 shape, not coefficient-
 * exact): a 38 Hz high-pass (Q 0.5 on the node, which reads lowpass/highpass Q in dB) and a +4 dB
 * high shelf at 1681 Hz. These are the values of engine.ts's kWeightedTap, so the engine's A/B
 * matcher and the bass stages' matched bypass weight loudness the same way
 * (k-weighting.test.ts checks engine.ts still uses them).
 */

import {
  type BiquadCoefficients,
  type WebAudioBiquadParams,
  webAudioCoefficients,
} from './eq-core';

export const K_WEIGHT_FILTERS: readonly Readonly<WebAudioBiquadParams>[] =
  Object.freeze([
    Object.freeze({ type: 'highpass', frequency: 38, Q: 0.5, gain: 0 }),
    Object.freeze({ type: 'highshelf', frequency: 1681, Q: 1, gain: 4 }),
  ]);

/** Creates the two native biquads in series; returns the first and the last node. */
export function createKWeighting(ctx: BaseAudioContext): {
  input: BiquadFilterNode;
  output: BiquadFilterNode;
} {
  const nodes = K_WEIGHT_FILTERS.map((p) => {
    const bq = ctx.createBiquadFilter();
    bq.type = p.type as BiquadFilterType;
    bq.frequency.value = p.frequency;
    bq.Q.value = p.Q;
    bq.gain.value = p.gain;
    return bq;
  });
  nodes[0].connect(nodes[1]);
  return { input: nodes[0], output: nodes[1] };
}

/** Coefficients of the same filters (what the native nodes compute), for offline renders. */
export function kWeightCoefficients(sampleRate: number): BiquadCoefficients[] {
  return K_WEIGHT_FILTERS.map((p) => webAudioCoefficients(p, sampleRate));
}
