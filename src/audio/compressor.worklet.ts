/**
 * AudioWorklet wrapper around the pure compressor core (compressor-core.ts). All DSP lives
 * in the core; this file only moves buffers and messages. Loaded via
 * `import url from './compressor.worklet.ts?worker&url'` (see compressor.ts). Do not
 * reference `window`, `self` or `document` here.
 *
 * Inputs:  0 = main audio, 1 = external sidechain (detection only; never heard).
 * Output:  0 = compressed main audio, delayed by the lookahead.
 * Port in:  { type: 'params', params: Partial<CompressorParams> } | { type: 'dispose' }
 * Port out: { type: 'meter', ...CompressorMeter } about every 50 ms.
 */

import {
  COMPRESSOR_PROCESSOR_NAME,
  Compressor,
  type CompressorOptions,
  type CompressorParams,
} from './compressor-core';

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

type InMessage =
  { type: 'params'; params: Partial<CompressorParams> } | { type: 'dispose' };

class TeachingCompressorProcessor extends AudioWorkletProcessor {
  private readonly comp: Compressor;
  private nextReport = 0;
  private alive = true;

  constructor(options: {
    processorOptions?: Omit<CompressorOptions, 'sampleRate'>;
  }) {
    super(options);
    this.comp = new Compressor({ ...options.processorOptions, sampleRate });
    this.port.onmessage = (e: MessageEvent) => {
      const msg = e.data as InMessage | null;
      if (msg?.type === 'params' && msg.params) this.comp.setParams(msg.params);
      else if (msg?.type === 'dispose') this.alive = false;
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (!this.alive) return false;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    this.comp.process(inputs[0] ?? [], inputs[1] ?? [], out, out[0].length);
    if (currentFrame >= this.nextReport) {
      this.nextReport = currentFrame + REPORT_EVERY_SEC * sampleRate;
      this.port.postMessage({ type: 'meter', ...this.comp.takeMeter() });
    }
    return true;
  }
}

registerProcessor(COMPRESSOR_PROCESSOR_NAME, TeachingCompressorProcessor);
