/**
 * AudioWorklet wrappers around the pure bass sound-design cores. All DSP lives in the cores;
 * this file only moves buffers and messages. Loaded via
 * `import url from './bass.worklet.ts?worker&url'` (see bass.ts). Do not reference `window`,
 * `self` or `document` here.
 *
 * Processors (names in bass-chain-core.ts):
 *   fl-bass-fm          0 inputs, 1 mono output. FmOperatorPair.
 *   fl-bass-distortion  1 in, 1 out. Distorter.
 *   fl-bass-formant     1 in, 1 out. FormantFilter.
 *   fl-bass-comb        1 in, 1 out. CombFilter.
 * processorOptions: { params?, oversample? (fm and distortion: 1 | 2 | 4, default 4) }
 * Port in: { type: 'params', params } | { type: 'noteOn', hz } (fm) | { type: 'noteOff' } (fm)
 *          | { type: 'dispose' }
 */

import {
  BASS_PROCESSOR_NAMES,
  type BassWorkletMessage,
} from './bass-chain-core';
import { CombFilter, type CombParams } from './bass-comb-core';
import { Distorter, type DistortionParams } from './bass-distortion-core';
import { FmOperatorPair, type FmParams } from './bass-fm-core';
import { FormantFilter, type FormantParams } from './bass-formant-core';
import type { OversampleFactor } from './bass-oversample';

// AudioWorkletGlobalScope is not in TypeScript's DOM lib; declare what we use.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(
  name: string,
  ctor: new (options: never) => AudioWorkletProcessor,
): void;

interface StageOptions<P> {
  processorOptions?: { params?: Partial<P>; oversample?: OversampleFactor };
}

interface EffectCore<P> {
  setParams(patch: Partial<P>): void;
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    n: number,
  ): void;
}

class FmProcessor extends AudioWorkletProcessor {
  private readonly core: FmOperatorPair;
  private alive = true;

  constructor(options: StageOptions<FmParams>) {
    super(options);
    const o = options.processorOptions ?? {};
    this.core = new FmOperatorPair({
      sampleRate,
      oversample: o.oversample,
      params: o.params,
    });
    this.port.onmessage = (e: MessageEvent) => {
      const msg = e.data as BassWorkletMessage | null;
      if (msg?.type === 'params' && msg.params)
        this.core.setParams(msg.params as Partial<FmParams>);
      else if (msg?.type === 'noteOn') this.core.noteOn(msg.hz);
      else if (msg?.type === 'noteOff') this.core.noteOff();
      else if (msg?.type === 'dispose') this.alive = false;
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (!this.alive) return false;
    const out = outputs[0];
    if (out && out.length > 0) this.core.process(out, out[0].length);
    return true;
  }
}

function effectProcessor<P>(make: (o: StageOptions<P>) => EffectCore<P>) {
  return class extends AudioWorkletProcessor {
    private readonly core: EffectCore<P>;
    private alive = true;

    constructor(options: StageOptions<P>) {
      super(options);
      this.core = make(options);
      this.port.onmessage = (e: MessageEvent) => {
        const msg = e.data as BassWorkletMessage | null;
        if (msg?.type === 'params' && msg.params)
          this.core.setParams(msg.params as Partial<P>);
        else if (msg?.type === 'dispose') this.alive = false;
      };
    }

    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      if (!this.alive) return false;
      const out = outputs[0];
      if (out && out.length > 0)
        this.core.process(inputs[0] ?? [], out, out[0].length);
      return true;
    }
  };
}

registerProcessor(BASS_PROCESSOR_NAMES.fm, FmProcessor);
registerProcessor(
  BASS_PROCESSOR_NAMES.distortion,
  effectProcessor<DistortionParams>(
    (o) =>
      new Distorter({
        sampleRate,
        oversample: o.processorOptions?.oversample,
        params: o.processorOptions?.params,
      }),
  ),
);
registerProcessor(
  BASS_PROCESSOR_NAMES.formant,
  effectProcessor<FormantParams>(
    (o) =>
      new FormantFilter({ sampleRate, params: o.processorOptions?.params }),
  ),
);
registerProcessor(
  BASS_PROCESSOR_NAMES.comb,
  effectProcessor<CombParams>(
    (o) => new CombFilter({ sampleRate, params: o.processorOptions?.params }),
  ),
);
