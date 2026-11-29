import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASS_PROCESSOR_NAMES } from './bass-chain-core';
import { CombFilter, DEFAULT_COMB_PARAMS } from './bass-comb-core';
import { DEFAULT_DISTORTION_PARAMS, Distorter } from './bass-distortion-core';
import { DEFAULT_FORMANT_PARAMS, FormantFilter } from './bass-formant-core';

const workletPath = join(
  dirname(fileURLToPath(import.meta.url)),
  'bass.worklet.ts',
);

describe('bass.worklet.ts shares the tested cores', () => {
  const src = readFileSync(workletPath, 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

  it.each([
    ['./bass-fm-core', 'FmOperatorPair'],
    ['./bass-distortion-core', 'Distorter'],
    ['./bass-formant-core', 'FormantFilter'],
    ['./bass-comb-core', 'CombFilter'],
    ['./bass-chain-core', 'BASS_PROCESSOR_NAMES'],
  ])("imports from '%s' (%s)", (mod, name) => {
    const re = new RegExp(
      `import\\s*\\{([^}]*)\\}\\s*from\\s*['"]${mod.replace('.', '\\.')}(?:\\.ts)?['"]`,
    );
    const m = src.match(re);
    expect(m).not.toBeNull();
    expect(m![1]).toContain(name);
  });

  it('does not re-implement any DSP maths (no sin/tanh/log/exp/pow in the wrapper)', () => {
    expect(code).not.toMatch(
      /Math\.(sin|cos|tanh|log10|log|exp|pow|round)\b|\*\*/,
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

describe('bass.worklet.ts process() (mocked AudioWorkletGlobalScope)', () => {
  const registered = new Map<string, ProcessorCtor>();
  const g = globalThis as Record<string, unknown>;
  const FS = 44100;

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

  async function load(
    name: string,
    processorOptions: Record<string, unknown> = {},
  ) {
    await import('./bass.worklet');
    const Ctor = registered.get(name);
    expect(Ctor).toBeDefined();
    return new Ctor!({ processorOptions });
  }

  const sineBlock = (n = 128, f = 220) =>
    Float32Array.from({ length: n }, (_, i) =>
      Math.sin((2 * Math.PI * f * i) / FS),
    );

  it('registers the four processors', async () => {
    await import('./bass.worklet');
    expect([...registered.keys()].sort()).toEqual(
      Object.values(BASS_PROCESSOR_NAMES).sort(),
    );
  });

  it('fm: silent until noteOn, then sound; noteOff releases', async () => {
    const p = await load(BASS_PROCESSOR_NAMES.fm, { oversample: 1 });
    const out = [new Float32Array(128)];
    expect(p.process([], [out])).toBe(true);
    expect(out[0].every((v) => v === 0)).toBe(true);
    p.port.onmessage!({ data: { type: 'noteOn', hz: 110 } });
    p.process([], [out]);
    expect(out[0].some((v) => Math.abs(v) > 0.01)).toBe(true);
    p.port.onmessage!({ data: { type: 'noteOff' } });
    for (let i = 0; i < 400; i++) p.process([], [out]);
    expect(out[0].every((v) => v === 0)).toBe(true);
  });

  it('fm: params messages reach the core (bypass gives a plain sine)', async () => {
    const p = await load(BASS_PROCESSOR_NAMES.fm, {
      oversample: 1,
      params: {
        index: 6,
        ampEnv: {
          attack: 0,
          decay: 0,
          sustain: 1,
          release: 0.01,
          curve: 'linear',
        },
      },
    });
    p.port.onmessage!({
      data: { type: 'params', params: { bypass: true, levelDb: 0 } },
    });
    p.port.onmessage!({ data: { type: 'noteOn', hz: 441 } });
    const out = [new Float32Array(128)];
    p.process([], [out]);
    for (let i = 0; i < 128; i++)
      expect(out[0][i]).toBeCloseTo(Math.sin((2 * Math.PI * 441 * i) / FS), 5);
  });

  it.each([
    [
      'distortion',
      () =>
        new Distorter({
          sampleRate: FS,
          params: { ...DEFAULT_DISTORTION_PARAMS, driveDb: 18 },
        }),
      { params: { driveDb: 18 } },
    ],
    [
      'formant',
      () =>
        new FormantFilter({ sampleRate: FS, params: DEFAULT_FORMANT_PARAMS }),
      {},
    ],
    [
      'comb',
      () => new CombFilter({ sampleRate: FS, params: DEFAULT_COMB_PARAMS }),
      {},
    ],
  ] as const)(
    '%s: output equals the core run on the same input',
    async (id, core, opts) => {
      const p = await load(BASS_PROCESSOR_NAMES[id], opts);
      const ref = core();
      for (let b = 0; b < 4; b++) {
        const x = sineBlock();
        const out = [new Float32Array(128)];
        const want = [new Float32Array(128)];
        p.process([[x]], [out]);
        ref.process([x], want, 128);
        expect(Array.from(out[0])).toEqual(Array.from(want[0]));
      }
    },
  );

  it('effects output silence with no input connected, and stop after dispose', async () => {
    const p = await load(BASS_PROCESSOR_NAMES.comb);
    const out = [new Float32Array(128).fill(0.3)];
    expect(p.process([[]], [out])).toBe(true);
    expect(out[0].every((v) => v === 0)).toBe(true);
    p.port.onmessage!({ data: { type: 'dispose' } });
    expect(p.process([[]], [out])).toBe(false);
  });
});
