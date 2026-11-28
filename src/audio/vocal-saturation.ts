/**
 * Saturation stage: WaveShaperNode -> DC blocker -> output trim.
 *
 * - The curve table is `shaperTable(curve, drive)` from vocal-saturation-core.ts, so the
 *   node plays exactly the tested transfer function (drive is baked into the table; a new
 *   table is built when the curve or drive changes).
 * - `oversample` defaults to '4x': the shaper runs at 4× the sample rate, so harmonics the
 *   curve creates above Nyquist are filtered out instead of aliasing back down. Whether
 *   (and how much) latency a browser's oversampler adds is not specified; it is not
 *   measured or compensated here.
 * - The asymmetric curve creates a DC offset when driven; a 10 Hz Butterworth high-pass
 *   removes it (Q in dB on the node: −3.01).
 * Latency reported: 0.
 */

import { toWebAudioBiquad } from './bands-core';
import { dbToGain } from './db';
import type { AudioProcessor } from './engine';
import { safeDisconnect, smoothTo } from './vocal-graph-util';
import {
  DEFAULT_SATURATION,
  type SaturationParams,
  sanitizeSaturation,
  shaperTable,
} from './vocal-saturation-core';

export const DC_BLOCK_HZ = 10;

export interface SaturationHandle extends AudioProcessor {
  readonly input: WaveShaperNode;
  /** The output trim gain. */
  readonly output: GainNode;
  readonly shaper: WaveShaperNode;
  readonly latencySeconds: 0;
  readonly params: Readonly<SaturationParams>;
  setParams(patch: Partial<SaturationParams>): void;
  dispose(): void;
}

export function createSaturation(
  ctx: BaseAudioContext,
  initial: Partial<SaturationParams> = {},
): SaturationHandle {
  let params = sanitizeSaturation(DEFAULT_SATURATION, initial);
  const shaper = ctx.createWaveShaper();
  shaper.curve = shaperTable(params.curve, params.driveDb);
  shaper.oversample = params.oversample;
  const dc = ctx.createBiquadFilter();
  const hp = toWebAudioBiquad({
    type: 'highpass',
    frequency: DC_BLOCK_HZ,
    q: Math.SQRT1_2,
    crossover: 0,
  });
  dc.type = hp.type;
  dc.frequency.value = hp.frequency;
  dc.Q.value = hp.Q;
  const trim = ctx.createGain();
  trim.gain.value = dbToGain(params.trimDb);
  shaper.connect(dc);
  dc.connect(trim);

  return {
    input: shaper,
    output: trim,
    shaper,
    latencySeconds: 0,
    get params() {
      return params;
    },
    setParams(patch) {
      const prev = params;
      params = sanitizeSaturation(params, patch);
      if (params.curve !== prev.curve || params.driveDb !== prev.driveDb)
        shaper.curve = shaperTable(params.curve, params.driveDb);
      if (params.oversample !== prev.oversample)
        shaper.oversample = params.oversample;
      if (params.trimDb !== prev.trimDb)
        smoothTo(trim.gain, dbToGain(params.trimDb), ctx.currentTime);
    },
    dispose() {
      for (const n of [shaper, dc, trim]) safeDisconnect(n);
    },
  };
}
