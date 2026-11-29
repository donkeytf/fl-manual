import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GLITCH_PROCESSOR_NAMES } from './glitch-chain-core';
import { GranularStage } from './glitch-granular-core';
import { parsePattern } from './glitch-sequencer-core';
import { WarpStage } from './glitch-warp-core';

const workletPath = join(
  dirname(fileURLToPath(import.meta.url)),
  'glitch.worklet.ts',
);

describe('glitch.worklet.ts shares the tested cores', () => {
  const src = readFileSync(workletPath, 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

  it.each([
    ['./glitch-warp-core', 'WarpStage'],
    ['./glitch-granular-core', 'GranularStage'],
    ['./glitch-chain-core', 'GLITCH_PROCESSOR_NAMES'],
  ])("imports from '%s' (%s)", (mod, name) => {
    const re = new RegExp(
      `import\\s*\\{([^}]*)\\}\\s*from\\s*['"]${mod.replace('.', '\\.')}(?:\\.ts)?['"]`,
    );
    const m = src.match(re);
    expect(m).not.toBeNull();
    expect(m![1]).toContain(name);
  });

  it('does not re-implement any DSP maths', () => {
    expect(code).not.toMatch(
      /Math\.(sin|cos|tanh|log10|log|exp|pow|round|floor)\b|\*\*/,
    );
  });

  it('does not touch window, self or document', () => {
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

describe('glitch.worklet.ts process() (mocked AudioWorkletGlobalScope)', () => {
  const registered = new Map<string, ProcessorCtor>();
  const g = globalThis as Record<string, unknown>;
  const FS = 44100;
  const TR = { originFrame: 0, bpm: 140, sampleRate: FS };

  beforeEach(() => {
    registered.clear();
    vi.resetModules();
    g.sampleRate = FS;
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

  async function load(name: string, processorOptions: Record<string, unknown>) {
    await import('./glitch.worklet');
    const Ctor = registered.get(name);
    expect(Ctor).toBeDefined();
    return new Ctor!({ processorOptions });
  }

  const block = (b: number) =>
    Float32Array.from(
      { length: 128 },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * 233 * (b * 128 + i)) / FS),
    );

  it('registers the five processors', async () => {
    await import('./glitch.worklet');
    expect([...registered.keys()].sort()).toEqual(
      Object.values(GLITCH_PROCESSOR_NAMES).sort(),
    );
  });

  it.each(['stutter', 'reverse', 'tape', 'shuffle'] as const)(
    '%s: output equals the WarpStage core on the same input and clock (currentFrame)',
    async (kind) => {
      const pattern = parsePattern('s r t u x s r t u x s r t u x s');
      const p = await load(GLITCH_PROCESSOR_NAMES[kind], {
        pattern,
        transport: TR,
      });
      const ref = new WarpStage({
        sampleRate: FS,
        kind,
        pattern,
        transport: TR,
      });
      for (let b = 0; b < 200; b++) {
        g.currentFrame = b * 128;
        const x = block(b);
        const out = [new Float32Array(128), new Float32Array(128)];
        const want = [new Float32Array(128), new Float32Array(128)];
        p.process([[x]], [out]);
        ref.process([x], want, 128, b * 128);
        expect(Array.from(out[0])).toEqual(Array.from(want[0]));
        expect(Array.from(out[1])).toEqual(Array.from(want[1]));
      }
    },
  );

  it('granular: output equals the GranularStage core; params, pattern and transport messages reach it', async () => {
    const p = await load(GLITCH_PROCESSOR_NAMES.granular, { seed: 3 });
    const ref = new GranularStage({ sampleRate: FS, seed: 3 });
    const msgs = [
      { type: 'params', params: { mode: 'steps', sizeMs: 30 } },
      { type: 'pattern', pattern: parsePattern('. f f f') },
      { type: 'transport', transport: TR },
    ];
    for (const m of msgs) p.port.onmessage!({ data: m });
    ref.setParams({ mode: 'steps', sizeMs: 30 });
    ref.setPattern(parsePattern('. f f f'));
    ref.setTransport(TR);
    let differs = false;
    for (let b = 0; b < 160; b++) {
      g.currentFrame = b * 128;
      const x = block(b);
      const out = [new Float32Array(128), new Float32Array(128)];
      const want = [new Float32Array(128), new Float32Array(128)];
      p.process([[x]], [out]);
      ref.process([x], want, 128, b * 128);
      expect(Array.from(out[0])).toEqual(Array.from(want[0]));
      if (out[0].some((v, i) => v !== x[i])) differs = true;
    }
    expect(differs).toBe(true); // the freeze run really played grains
  });

  it('a null transport turns a stage into a wire; dispose stops it', async () => {
    const p = await load(GLITCH_PROCESSOR_NAMES.stutter, {
      pattern: parsePattern('s s s s s s s s s s s s s s s s'),
      transport: TR,
    });
    p.port.onmessage!({ data: { type: 'transport', transport: null } });
    const x = block(0);
    const out = [new Float32Array(128), new Float32Array(128)];
    p.process([[x]], [out]);
    expect(Array.from(out[0])).toEqual(Array.from(x));
    p.port.onmessage!({ data: { type: 'dispose' } });
    expect(p.process([[x]], [out])).toBe(false);
  });

  it('no input connected: silence', async () => {
    const p = await load(GLITCH_PROCESSOR_NAMES.reverse, { transport: TR });
    const out = [new Float32Array(128).fill(0.3), new Float32Array(128)];
    expect(p.process([[]], [out])).toBe(true);
    expect(out[0].every((v) => v === 0)).toBe(true);
  });
});
