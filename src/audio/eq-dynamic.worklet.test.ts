import { beforeAll, describe, expect, it } from 'vitest';
import {
  DynamicBandDetector,
  EQ_DETECTOR_PROCESSOR_NAME,
  type DynamicBandParams,
} from './eq-dynamic-core';

type Proc = {
  process(i: Float32Array[][], o: Float32Array[][]): boolean;
  port: {
    onmessage: ((e: { data: unknown }) => void) | null;
    posted: unknown[];
  };
};
let Ctor: new (opts: unknown) => Proc;
const g = globalThis as Record<string, unknown>;

beforeAll(async () => {
  g.sampleRate = 48000;
  g.currentFrame = 0;
  g.AudioWorkletProcessor = class {
    port = {
      onmessage: null,
      posted: [] as unknown[],
      postMessage(m: unknown) {
        this.posted.push(m);
      },
    };
  };
  g.registerProcessor = (name: string, c: typeof Ctor) => {
    expect(name).toBe(EQ_DETECTOR_PROCESSOR_NAME);
    Ctor = c;
  };
  await import('./eq-dynamic.worklet');
});

const P: DynamicBandParams = {
  thresholdDb: -24,
  ratio: 3,
  rangeDb: 10,
  attackMs: 2,
  releaseMs: 60,
};

function block(amp: number): Float32Array {
  return Float32Array.from(
    { length: 128 },
    (_, i) => amp * Math.sin((2 * Math.PI * 3000 * i) / 48000),
  );
}

describe('eq-dynamic worklet', () => {
  it('outputs exactly what the pure detector computes', () => {
    const proc = new Ctor({ processorOptions: P });
    const ref = new DynamicBandDetector(P, 48000);
    for (let b = 0; b < 20; b++) {
      const x = block(0.4);
      const out = [[new Float32Array(128)]];
      expect(proc.process([[x, x]], out)).toBe(true);
      const want = new Float32Array(128);
      ref.process([x, x], want, 128);
      expect(Array.from(out[0][0])).toEqual(Array.from(want));
    }
    expect(proc.port.posted.length).toBeGreaterThan(0);
    const last = proc.port.posted.at(-1) as { gainDb: number };
    expect(last.gainDb).toBeLessThan(0);
  });

  it('applies parameter messages and survives a missing input', () => {
    const proc = new Ctor({ processorOptions: P });
    proc.port.onmessage?.({ data: { type: 'params', params: { rangeDb: 0 } } });
    const out = [[new Float32Array(128)]];
    proc.process([[block(1)]], out);
    expect(out[0][0].every((v) => v === 0)).toBe(true);
    const out2 = [[new Float32Array(128).fill(5)]];
    expect(proc.process([[]], out2)).toBe(true);
    expect(out2[0][0].every((v) => v === 0)).toBe(true);
  });
});
