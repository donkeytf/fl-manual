/**
 * AudioWorklet detector for a dynamic EQ band. Input: the band-passed signal. Output (mono):
 * the band gain change in dB per sample, meant to be connected to a peaking
 * BiquadFilterNode's `gain` AudioParam (see eq-graph.ts). All maths is in eq-dynamic-core.ts.
 * Loaded via `?worker&url` (eq-browser.ts). Do not reference `window`, `self` or `document`.
 */

import {
  DEFAULT_DYNAMIC_PARAMS,
  DynamicBandDetector,
  EQ_DETECTOR_PROCESSOR_NAME,
  type DynamicBandParams,
} from './eq-dynamic-core';

declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(
  name: string,
  ctor: new (options: never) => AudioWorkletProcessor,
): void;

const REPORT_EVERY_SEC = 0.03;

class EqDetectorProcessor extends AudioWorkletProcessor {
  private readonly detector: DynamicBandDetector;
  private nextReport = 0;

  constructor(options: { processorOptions?: Partial<DynamicBandParams> }) {
    super(options);
    this.detector = new DynamicBandDetector(
      { ...DEFAULT_DYNAMIC_PARAMS, ...options.processorOptions },
      sampleRate,
    );
    this.port.onmessage = (e: MessageEvent) => {
      const d = e.data as {
        type?: string;
        params?: Partial<DynamicBandParams>;
      } | null;
      if (d?.type === 'params' && d.params) this.detector.setParams(d.params);
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]?.[0];
    if (!out) return true;
    const input = inputs[0] ?? [];
    if (input.length === 0) {
      // nothing connected (or the source stopped): no cut
      out.fill(0);
    } else {
      this.detector.process(input, out, out.length);
    }
    if (currentFrame >= this.nextReport) {
      this.nextReport = currentFrame + REPORT_EVERY_SEC * sampleRate;
      this.port.postMessage({ gainDb: this.detector.gainDb });
    }
    return true;
  }
}

registerProcessor(EQ_DETECTOR_PROCESSOR_NAME, EqDetectorProcessor);
