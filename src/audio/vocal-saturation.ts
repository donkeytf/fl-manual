/**
 * Saturation stage: input gain -> two WaveShapers in parallel (each behind its own crossfade
 * gain) -> DC blocker -> output trim.
 *
 * - The curve table is `shaperTable(curve, drive)` from vocal-saturation-core.ts, so the
 *   node plays exactly the tested transfer function (drive is baked into the table; a new
 *   table is built when the curve or drive changes).
 * - Swapping `WaveShaperNode.curve` while signal is running can click (the output jumps to the
 *   new curve's value for the current sample). So there are two shapers: a curve/drive change
 *   loads the idle one, then crossfades to it over SATURATION_XFADE_SEC (linear, 20 ms; both
 *   shapers see the same input, so the weights sum to 1 and the level stays steady). A
 *   change that arrives mid-fade is held until the fade ends, then the latest value is applied.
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
import { rampTo, safeDisconnect, smoothTo } from './vocal-graph-util';
import {
  DEFAULT_SATURATION,
  type SaturationParams,
  sanitizeSaturation,
  shaperTable,
} from './vocal-saturation-core';

export const DC_BLOCK_HZ = 10;
/** Crossfade time between the two shapers on a curve/drive change, s. */
export const SATURATION_XFADE_SEC = 0.02;

export interface SaturationHandle extends AudioProcessor {
  readonly input: GainNode;
  /** The output trim gain. */
  readonly output: GainNode;
  /** The shaper currently carrying the signal (the other one is idle or fading out). */
  readonly shaper: WaveShaperNode;
  /** Both shapers (A, B). */
  readonly shapers: readonly [WaveShaperNode, WaveShaperNode];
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
  const input = ctx.createGain();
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
  dc.connect(trim);

  const makeVoice = (level: number) => {
    const shaper = ctx.createWaveShaper();
    shaper.curve = shaperTable(params.curve, params.driveDb);
    shaper.oversample = params.oversample;
    const fade = ctx.createGain();
    fade.gain.value = level;
    input.connect(shaper);
    shaper.connect(fade);
    fade.connect(dc);
    return { shaper, fade };
  };
  const voices = [makeVoice(1), makeVoice(0)] as const;
  let active = 0;
  let fadeEnd = 0;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function crossfadeToCurrentCurve() {
    const now = ctx.currentTime;
    if (now < fadeEnd) {
      // still fading: the idle shaper is the one fading out, so do not touch its curve yet
      pending = true;
      if (timer === null)
        timer = setTimeout(
          () => {
            timer = null;
            if (pending) {
              pending = false;
              crossfadeToCurrentCurve();
            }
          },
          (fadeEnd - now) * 1000 + 5,
        );
      return;
    }
    const cur = voices[active];
    const next = voices[1 - active];
    next.shaper.curve = shaperTable(params.curve, params.driveDb);
    rampTo(cur.fade.gain, 0, now, SATURATION_XFADE_SEC);
    rampTo(next.fade.gain, 1, now, SATURATION_XFADE_SEC);
    active = 1 - active;
    fadeEnd = now + SATURATION_XFADE_SEC;
  }

  return {
    input,
    output: trim,
    get shaper() {
      return voices[active].shaper;
    },
    shapers: [voices[0].shaper, voices[1].shaper],
    latencySeconds: 0,
    get params() {
      return params;
    },
    setParams(patch) {
      const prev = params;
      params = sanitizeSaturation(params, patch);
      if (params.curve !== prev.curve || params.driveDb !== prev.driveDb)
        crossfadeToCurrentCurve();
      if (params.oversample !== prev.oversample)
        for (const v of voices) v.shaper.oversample = params.oversample;
      if (params.trimDb !== prev.trimDb)
        smoothTo(trim.gain, dbToGain(params.trimDb), ctx.currentTime);
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = false;
      for (const n of [
        input,
        voices[0].shaper,
        voices[0].fade,
        voices[1].shaper,
        voices[1].fade,
        dc,
        trim,
      ])
        safeDisconnect(n);
    },
  };
}
