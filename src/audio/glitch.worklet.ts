/**
 * AudioWorklet wrappers around the pure glitch cores. All DSP lives in glitch-warp-core.ts and
 * glitch-granular-core.ts; this file only moves buffers and messages and passes the AudioContext
 * clock (`currentFrame`) in, so every stage sees the same sample-accurate bar grid. Loaded via
 * `import url from './glitch.worklet.ts?worker&url'` (see glitch.ts). Do not reference `window`,
 * `self` or `document` here.
 *
 * Processors (names in glitch-chain-core.ts), each 1 input, 1 stereo output:
 *   fl-glitch-stutter / -reverse / -tape / -shuffle   WarpStage of that kind
 *   fl-glitch-granular                                GranularStage
 * processorOptions: { params?, pattern?, transport?, seed? }
 * Port in: { type: 'params', params } | { type: 'pattern', pattern }
 *          | { type: 'transport', transport | null } | { type: 'dispose' }
 *
 * The bit/sample-rate crusher is the bass chain's `fl-bass-distortion` (bass.worklet.ts).
 */

import {
  GLITCH_PROCESSOR_NAMES,
  type GlitchWorkletMessage,
  type GlitchWorkletStageId,
} from './glitch-chain-core';
import { GranularStage } from './glitch-granular-core';
import type { GlitchStep, Transport } from './glitch-sequencer-core';
import { WARP_KINDS, WarpStage } from './glitch-warp-core';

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

interface StageOptions {
  processorOptions?: {
    params?: Record<string, unknown>;
    pattern?: GlitchStep[];
    transport?: Transport | null;
    seed?: number;
  };
}

interface StageCore {
  setParams(patch: Record<string, unknown>): void;
  setPattern(pattern: GlitchStep[]): void;
  setTransport(tr: Transport | null): void;
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    n: number,
    frame: number,
  ): void;
}

function stageProcessor(make: (o: StageOptions) => StageCore) {
  return class extends AudioWorkletProcessor {
    private readonly core: StageCore;
    private alive = true;

    constructor(options: StageOptions) {
      super(options);
      this.core = make(options);
      this.port.onmessage = (e: MessageEvent) => {
        const msg = e.data as GlitchWorkletMessage | null;
        if (msg?.type === 'params' && msg.params)
          this.core.setParams(msg.params);
        else if (msg?.type === 'pattern' && msg.pattern)
          this.core.setPattern(msg.pattern);
        else if (msg?.type === 'transport')
          this.core.setTransport(msg.transport ?? null);
        else if (msg?.type === 'dispose') this.alive = false;
      };
    }

    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      if (!this.alive) return false;
      const out = outputs[0];
      if (out && out.length > 0)
        this.core.process(inputs[0] ?? [], out, out[0].length, currentFrame);
      return true;
    }
  };
}

const register = (
  id: GlitchWorkletStageId,
  make: (o: StageOptions) => StageCore,
) => registerProcessor(GLITCH_PROCESSOR_NAMES[id], stageProcessor(make));

for (const kind of WARP_KINDS)
  register(
    kind,
    (o) =>
      new WarpStage({
        sampleRate,
        kind,
        params: o.processorOptions?.params,
        pattern: o.processorOptions?.pattern,
        transport: o.processorOptions?.transport ?? null,
      }),
  );
register(
  'granular',
  (o) =>
    new GranularStage({
      sampleRate,
      params: o.processorOptions?.params,
      pattern: o.processorOptions?.pattern,
      transport: o.processorOptions?.transport ?? null,
      seed: o.processorOptions?.seed,
    }),
);
