/**
 * AudioWorklet wrapper around the pure limiter core. Loaded via
 * `import url from './limiter.worklet.ts?worker&url'` (see index.ts): Vite bundles this
 * file and its imports into one self-contained script in `npm run build`, and serves it
 * as an ES module in dev. Do not reference `window`, `self` or `document` here.
 */

import {
  BrickwallLimiter,
  LIMITER_PROCESSOR_NAME,
  type LimiterOptions,
} from './limiter-core';

// AudioWorkletGlobalScope is not in TypeScript's DOM lib; declare what we use.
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

const REPORT_EVERY_SEC = 0.05;

class SafetyLimiterProcessor extends AudioWorkletProcessor {
  private readonly limiter: BrickwallLimiter;
  private nextReport = 0;

  constructor(options: {
    processorOptions?: Omit<LimiterOptions, 'sampleRate'>;
  }) {
    super(options);
    this.limiter = new BrickwallLimiter({
      ...options.processorOptions,
      sampleRate,
    });
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    this.limiter.process(inputs[0] ?? [], out, out[0].length);
    if (currentFrame >= this.nextReport) {
      this.nextReport = currentFrame + REPORT_EVERY_SEC * sampleRate;
      this.port.postMessage({ gainReductionDb: this.limiter.gainReductionDb });
    }
    return true; // keep running: the limiter must stay in the chain
  }
}

registerProcessor(LIMITER_PROCESSOR_NAME, SafetyLimiterProcessor);
