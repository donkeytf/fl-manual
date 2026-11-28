import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPRESSOR_PROCESSOR_NAME } from './compressor-core';

const workletPath = join(
  dirname(fileURLToPath(import.meta.url)),
  'compressor.worklet.ts',
);

describe('compressor.worklet.ts shares the tested core', () => {
  const src = readFileSync(workletPath, 'utf8');

  it("imports Compressor and the processor name from './compressor-core'", () => {
    const m = src.match(
      /import\s*\{([^}]*)\}\s*from\s*['"]\.\/compressor-core(?:\.ts)?['"]/,
    );
    expect(m).not.toBeNull();
    const names = m![1]
      .split(',')
      .map((s) => s.replace(/^\s*type\s+/, '').trim());
    expect(names).toContain('Compressor');
    expect(names).toContain('COMPRESSOR_PROCESSOR_NAME');
  });

  it('does not re-implement any DSP maths (no log/exp/pow in the wrapper)', () => {
    const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(code).not.toMatch(/Math\.(log10|log|exp|pow)\b|\*\*/);
  });

  it('does not touch window, self or document', () => {
    const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(code).not.toMatch(/\b(window|self|document)\b/);
  });
});

interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  onmessage: ((e: { data: unknown }) => void) | null;
}
interface FakeProcessor {
  port: FakePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
type ProcessorCtor = new (options: unknown) => FakeProcessor;

describe('compressor.worklet.ts process() smoke test (mocked AudioWorkletGlobalScope)', () => {
  const registered = new Map<string, ProcessorCtor>();
  const g = globalThis as Record<string, unknown>;

  beforeEach(() => {
    registered.clear();
    vi.resetModules();
    g.sampleRate = 48000;
    g.currentFrame = 0;
    g.AudioWorkletProcessor = class {
      port: FakePort = { postMessage: vi.fn(), onmessage: null };
    };
    g.registerProcessor = (name: string, ctor: ProcessorCtor) =>
      registered.set(name, ctor);
  });

  afterEach(() => {
    for (const k of [
      'sampleRate',
      'currentFrame',
      'AudioWorkletProcessor',
      'registerProcessor',
    ])
      delete g[k];
  });

  async function load(processorOptions: Record<string, unknown> = {}) {
    await import('./compressor.worklet');
    const Ctor = registered.get(COMPRESSOR_PROCESSOR_NAME);
    expect(Ctor).toBeDefined();
    return new Ctor!({
      numberOfInputs: 2,
      numberOfOutputs: 1,
      processorOptions,
    });
  }

  function block(v: number, ch = 2, n = 128): Float32Array[] {
    return Array.from({ length: ch }, () => new Float32Array(n).fill(v));
  }

  it('registers the processor and compresses a loud main input', async () => {
    const p = await load({
      thresholdDb: -20,
      ratio: 4,
      kneeDb: 0,
      attackMs: 0,
      releaseMs: 0,
    });
    const out = block(0);
    expect(p.process([block(1), []], [out])).toBe(true);
    expect(20 * Math.log10(out[0][127])).toBeCloseTo(-15, 2);
    expect(20 * Math.log10(out[1][127])).toBeCloseTo(-15, 2);
  });

  it('posts meter messages with GR and levels', async () => {
    const p = await load({ thresholdDb: -20, ratio: 4, kneeDb: 0 });
    p.process([block(1), []], [block(0)]);
    expect(p.port.postMessage).toHaveBeenCalled();
    const msg = p.port.postMessage.mock.calls.at(-1)![0] as Record<
      string,
      unknown
    >;
    expect(msg.type).toBe('meter');
    expect(typeof msg.gainReductionDb).toBe('number');
    expect(msg.inputPeakDb).toBeCloseTo(0, 3);
    expect(typeof msg.outputPeakDb).toBe('number');
    expect(msg.sidechainActive).toBe(false);
  });

  it('uses input 1 as the sidechain when it has channels', async () => {
    const p = await load({
      thresholdDb: -20,
      ratio: 4,
      kneeDb: 0,
      attackMs: 0,
    });
    const out = block(0.5);
    p.process([block(0), block(1)], [out]);
    expect(out[0].every((v) => v === 0)).toBe(true); // silent main stays silent
    const msg = p.port.postMessage.mock.calls.at(-1)![0] as Record<
      string,
      unknown
    >;
    expect(msg.sidechainActive).toBe(true);
    expect(msg.gainReductionDb as number).toBeLessThan(-14);
  });

  it('applies parameter messages from the main thread', async () => {
    const p = await load({ thresholdDb: -20, ratio: 4, kneeDb: 0 });
    p.port.onmessage!({ data: { type: 'params', params: { ratio: 1 } } });
    const out = block(0);
    p.process([block(1), []], [out]);
    expect(out[0][127]).toBe(1);
  });

  it('handles a missing main input and stops after dispose', async () => {
    const p = await load();
    const out = block(0.3);
    expect(p.process([[], []], [out])).toBe(true);
    expect(out[0].every((v) => v === 0)).toBe(true);
    p.port.onmessage!({ data: { type: 'dispose' } });
    expect(p.process([[], []], [block(0)])).toBe(false);
  });
});
