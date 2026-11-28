import { describe, expect, it } from 'vitest';
import {
  Compressor,
  type CompressorOptions,
  LEVEL_FLOOR_DB,
  gainComputerDb,
  levelDb,
  lookaheadSamples,
  meanSquareStep,
  smoothBranchingStep,
  timeCoef,
} from './compressor-core';

const SR = 48000;
const TOL_DB = 0.01; // the brief: within 0.01 dB of the reference formulas

/**
 * Reference: Giannoulis, Massberg & Reiss (JAES 60(6), 2012), eq. (4), written out
 * independently of the implementation so the test checks the formula, not itself.
 */
function refGainComputer(x: number, T: number, R: number, W: number): number {
  if (2 * (x - T) < -W) return x;
  if (2 * Math.abs(x - T) <= W && W > 0)
    return x + ((1 / R - 1) * (x - T + W / 2) ** 2) / (2 * W);
  return T + (x - T) / R;
}

function closeDb(actual: number, expected: number, tol = TOL_DB) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);
}

/** Runs channels through the compressor in blocks; returns outputs and per-sample GR. */
function run(
  comp: Compressor,
  main: Float32Array[],
  sidechain: Float32Array[] | null = null,
  blockSize = 128,
): { out: Float32Array[]; gr: Float64Array } {
  const n = main.length > 0 ? main[0].length : (sidechain?.[0].length ?? 0);
  const outChannels = Math.max(1, main.length);
  const out = Array.from({ length: outChannels }, () => new Float32Array(n));
  const gr = new Float64Array(n);
  for (let start = 0; start < n; start += blockSize) {
    const frames = Math.min(blockSize, n - start);
    const m = main.map((c) => c.subarray(start, start + frames));
    const s = sidechain
      ? sidechain.map((c) => c.subarray(start, start + frames))
      : [];
    const o = out.map((c) => c.subarray(start, start + frames));
    comp.process(m, s, o, frames, gr.subarray(start, start + frames));
  }
  return { out, gr };
}

function constant(n: number, v: number): Float32Array {
  return new Float32Array(n).fill(v);
}

function sine(n: number, freq: number, amp: number): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++)
    x[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return x;
}

function noise(n: number, amp: number, seed = 7): Float32Array {
  let s = seed;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    x[i] = amp * ((s / 2 ** 32) * 2 - 1);
  }
  return x;
}

function make(opts: Partial<CompressorOptions> = {}): Compressor {
  return new Compressor({
    sampleRate: SR,
    thresholdDb: -20,
    ratio: 4,
    kneeDb: 0,
    attackMs: 0,
    releaseMs: 0,
    makeupDb: 0,
    lookaheadMs: 0,
    detection: 'peak',
    ...opts,
  });
}

describe('gainComputerDb (eq. 4, static curve)', () => {
  const xs: number[] = [];
  for (let x = -80; x <= 12; x += 0.25) xs.push(x);

  it.each([
    { T: -20, R: 4, W: 0 },
    { T: -30, R: 2, W: 0 },
    { T: -10, R: 10, W: 0 },
  ])('hard knee T=$T R=$R matches the reference at many points', (p) => {
    for (const x of xs)
      closeDb(
        gainComputerDb(x, p.T, p.R, p.W),
        refGainComputer(x, p.T, p.R, 0),
      );
  });

  it.each([
    { T: -20, R: 4, W: 10 },
    { T: -30, R: 2, W: 6 },
    { T: -12, R: 8, W: 24 },
    { T: -20, R: 1000, W: 12 },
  ])('soft knee T=$T R=$R W=$W matches the reference at many points', (p) => {
    for (const x of xs)
      closeDb(
        gainComputerDb(x, p.T, p.R, p.W),
        refGainComputer(x, p.T, p.R, p.W),
      );
  });

  it('matches hand-computed values, including both knee boundaries', () => {
    // T=-20, R=4, W=10: knee spans -25..-15 dB
    closeDb(gainComputerDb(-40, -20, 4, 10), -40); // below the knee: unity
    closeDb(gainComputerDb(-25, -20, 4, 10), -25); // lower boundary: still unity
    closeDb(gainComputerDb(-20, -20, 4, 10), -20.9375); // centre: -20 - 0.75*25/20
    closeDb(gainComputerDb(-15, -20, 4, 10), -18.75); // upper boundary = T + 5/4
    closeDb(gainComputerDb(0, -20, 4, 10), -15); // above: T + 20/4
    // hard knee
    closeDb(gainComputerDb(-20, -20, 4, 0), -20);
    closeDb(gainComputerDb(-8, -20, 4, 0), -17);
  });

  it('is continuous at the knee boundaries (both sides within 1e-6 dB)', () => {
    const T = -18;
    const R = 3;
    const W = 8;
    for (const edge of [T - W / 2, T + W / 2]) {
      const below = gainComputerDb(edge - 1e-9, T, R, W);
      const above = gainComputerDb(edge + 1e-9, T, R, W);
      expect(Math.abs(below - above)).toBeLessThan(1e-6);
    }
  });

  it('ratio 1:1 is unity everywhere, hard or soft knee', () => {
    for (const x of xs) {
      expect(gainComputerDb(x, -20, 1, 0)).toBeCloseTo(x, 12);
      expect(gainComputerDb(x, -20, 1, 12)).toBeCloseTo(x, 12);
    }
  });

  it('ratio 1000 (and Infinity) limits at T above the knee', () => {
    // R = 1000 leaves (x - T)/1000 dB: within 0.01 dB of T below 10 dB over
    for (const x of [-14, -12, -10.5]) {
      closeDb(gainComputerDb(x, -20, 1000, 12), -20);
      closeDb(gainComputerDb(x, -20, 1000, 0), -20);
    }
    for (const x of [-14, -10, 0, 6, 12, 40]) {
      closeDb(gainComputerDb(x, -20, Infinity, 12), -20);
      closeDb(gainComputerDb(x, -20, Infinity, 0), -20);
    }
  });
});

describe('time constants and detector steps', () => {
  it('timeCoef is exp(-1/(tau*fs)); tau <= 0 gives 0 (instant)', () => {
    expect(timeCoef(10, SR)).toBeCloseTo(Math.exp(-1 / (0.01 * SR)), 15);
    expect(timeCoef(0, SR)).toBe(0);
    expect(timeCoef(-5, SR)).toBe(0);
  });

  it('smooth branching detector: attack covers 1 - 1/e of a step after tau', () => {
    const tauMs = 10;
    const aA = timeCoef(tauMs, SR);
    const aR = timeCoef(200, SR);
    const step = 12; // dB of gain reduction requested
    let y = 0;
    const n = Math.round((tauMs / 1000) * SR); // 480 samples
    for (let i = 0; i < n; i++) y = smoothBranchingStep(y, step, aA, aR);
    closeDb(y, step * (1 - 1 / Math.E));
    // and the full analytic curve at a few other points
    let z = 0;
    for (let i = 1; i <= 4 * n; i++) {
      z = smoothBranchingStep(z, step, aA, aR);
      if (i % 120 === 0) closeDb(z, step * (1 - aA ** i));
    }
  });

  it('smooth branching detector: release decays to 1/e of the step after tau', () => {
    const aA = timeCoef(5, SR);
    const tauMs = 150;
    const aR = timeCoef(tauMs, SR);
    let y = 9;
    const n = Math.round((tauMs / 1000) * SR);
    for (let i = 0; i < n; i++) y = smoothBranchingStep(y, 0, aA, aR);
    closeDb(y, 9 / Math.E);
  });

  it('meanSquareStep integrates x^2 with a one-pole', () => {
    const a = timeCoef(50, SR);
    let ms = 0;
    const n = Math.round(0.05 * SR);
    for (let i = 0; i < n; i++) ms = meanSquareStep(ms, 0.25, a);
    expect(ms).toBeCloseTo(0.25 * (1 - 1 / Math.E), 6);
  });

  it('levelDb floors silence instead of returning -Infinity', () => {
    expect(levelDb(1)).toBe(0);
    expect(levelDb(0)).toBe(LEVEL_FLOOR_DB);
    expect(levelDb(Number.NaN)).toBe(LEVEL_FLOOR_DB);
    closeDb(levelDb(0.5), -6.0206);
  });
});

describe('Compressor (stereo-linked, log-domain smoothing after the gain computer)', () => {
  it('ratio 1:1 is bit-exact unity (gain exactly 1)', () => {
    const x = noise(4096, 0.9);
    const { out, gr } = run(make({ ratio: 1, attackMs: 3, releaseMs: 50 }), [
      x,
    ]);
    expect(Array.from(out[0])).toEqual(Array.from(x));
    expect(gr.every((v) => v === 0)).toBe(true);
  });

  it('static gain reduction of a constant input equals eq. (4) (hard and soft knee)', () => {
    for (const kneeDb of [0, 10]) {
      for (const inDb of [-30, -22, -20, -17, -10, 0]) {
        const amp = 10 ** (inDb / 20);
        const comp = make({ kneeDb, attackMs: 1, releaseMs: 20 });
        const { out, gr } = run(comp, [constant(SR / 2, amp)]);
        const expectedGr = refGainComputer(inDb, -20, 4, kneeDb) - inDb;
        closeDb(gr[gr.length - 1], expectedGr);
        const outDb = 20 * Math.log10(Math.abs(out[0][out[0].length - 1]));
        closeDb(outDb, inDb + expectedGr);
      }
    }
  });

  it('ratio 1000 holds a loud constant input at the threshold', () => {
    const { out } = run(make({ ratio: 1000 }), [constant(4800, 1)]);
    closeDb(20 * Math.log10(out[0][4799]), -20, 0.03); // 20 dB over: 20/1000 = 0.02 dB
  });

  it('makeup gain is added after the gain reduction', () => {
    const { out } = run(make({ makeupDb: 6 }), [constant(4800, 1)]);
    closeDb(20 * Math.log10(out[0][4799]), -15 + 6);
  });

  it('attack step response through the full compressor: 1 - 1/e after tau', () => {
    const tauMs = 10;
    const comp = make({ attackMs: tauMs, releaseMs: 100 });
    const n = Math.round((tauMs / 1000) * SR);
    // 0 dBFS DC step, T=-20, R=4 -> static GR = -15 dB
    const { gr } = run(comp, [constant(2 * n, 1)]);
    closeDb(gr[n - 1], -15 * (1 - 1 / Math.E));
    closeDb(gr[2 * n - 1], -15 * (1 - Math.exp(-2)));
  });

  it('release step response through the full compressor: 1/e after tau', () => {
    const tauMs = 80;
    const comp = make({ attackMs: 1, releaseMs: tauMs });
    run(comp, [constant(SR / 4, 1)]); // settle at -15 dB
    const n = Math.round((tauMs / 1000) * SR);
    const { gr } = run(comp, [constant(n, 0)]);
    closeDb(gr[n - 1], -15 / Math.E);
  });

  it('RMS detection: a sine reads -3.01 dB re its peak', () => {
    const comp = make({ detection: 'rms', rmsMs: 300, ratio: 1 });
    run(comp, [sine(SR * 4, 1000, 1)]);
    closeDb(comp.detectorLevelDb, -3.0103);
    const comp2 = make({ detection: 'rms', rmsMs: 300, ratio: 1 });
    run(comp2, [sine(SR * 4, 997, 0.5)]);
    closeDb(comp2.detectorLevelDb, -6.0206 - 3.0103);
  });

  it('peak detection: a sine reads 0 dB re its peak', () => {
    // the peak detector's level is the instant |x[n]|; take the max over one period
    const c2 = make({ ratio: 1 });
    let maxLevel = -Infinity;
    const x = sine(48, 1000, 1);
    for (let i = 0; i < 48; i++) {
      run(c2, [x.subarray(i, i + 1)], null, 1);
      maxLevel = Math.max(maxLevel, c2.detectorLevelDb);
    }
    closeDb(maxLevel, 0);
  });

  it.each([1, 77, 128])(
    'lookahead delays the audio by exactly N samples (block size %i)',
    (block) => {
      const comp = make({ ratio: 1, lookaheadMs: 5 });
      const N = comp.latencySamples;
      expect(N).toBe(lookaheadSamples(5, SR));
      expect(N).toBe(240);
      const x = noise(3000, 0.7);
      const { out } = run(comp, [x], null, block);
      for (let i = 0; i < N; i++) expect(out[0][i]).toBe(0);
      for (let i = N; i < x.length; i++) expect(out[0][i]).toBe(x[i - N]);
    },
  );

  it('lookahead is on the audio path only: the detector reacts N samples early', () => {
    const comp = make({ lookaheadMs: 2, attackMs: 0 });
    const N = comp.latencySamples;
    const x = new Float32Array(2000);
    x.fill(1, 1000); // 0 dBFS step at n = 1000
    const { out, gr } = run(comp, [x]);
    expect(gr[999]).toBe(0);
    closeDb(gr[1000], -15); // instant attack: full GR at the step
    expect(out[0][1000 + N - 1]).toBe(0); // audio still silent
    closeDb(20 * Math.log10(out[0][1000 + N]), -15); // first loud sample already reduced
  });

  it('stereo-linked: both channels share the gain of the louder one', () => {
    const L = constant(4800, 1);
    const R = constant(4800, 0.1);
    const { out, gr } = run(make(), [L, R]);
    closeDb(gr[4799], -15);
    closeDb(20 * Math.log10(out[0][4799]), -15);
    closeDb(20 * Math.log10(out[1][4799]), -20 - 15);
  });

  it('external sidechain drives the gain reduction; a silent main input stays silent', () => {
    const comp = make();
    const main = [constant(4800, 0), constant(4800, 0)];
    const sc = [constant(4800, 1), constant(4800, 1)];
    const { out, gr } = run(comp, main, sc);
    closeDb(gr[4799], -15);
    expect(comp.sidechainActive).toBe(true);
    for (const ch of out) for (const v of ch) expect(v).toBe(0);
  });

  it('a connected but silent sidechain means no gain reduction on a loud main input', () => {
    const comp = make();
    const main = [constant(4800, 1)];
    const { out, gr } = run(comp, main, [constant(4800, 0)]);
    expect(gr[4799]).toBe(0);
    expect(out[0][4799]).toBe(1);
  });

  it('falls back to the main input when the sidechain is disconnected or disabled', () => {
    const disconnected = make();
    const r1 = run(disconnected, [constant(4800, 1)], []);
    closeDb(r1.gr[4799], -15);
    expect(disconnected.sidechainActive).toBe(false);

    const disabled = make({ sidechain: false });
    const r2 = run(disabled, [constant(4800, 1)], [constant(4800, 0)]);
    closeDb(r2.gr[4799], -15);
    expect(disabled.sidechainActive).toBe(false);
  });

  it('non-finite input is treated as silence (no NaN in the output)', () => {
    const x = new Float32Array([NaN, Infinity, -Infinity, 0.5, NaN]);
    const { out } = run(
      make({ attackMs: 1, releaseMs: 10 }),
      [x],
      [new Float32Array([NaN, 1, 0, 0, 0])],
    );
    for (const v of out[0]) expect(Number.isFinite(v)).toBe(true);
  });

  it('setParams changes the curve at run time and sanitises bad values', () => {
    const comp = make();
    comp.setParams({ thresholdDb: -10, ratio: 2 });
    const { gr } = run(comp, [constant(4800, 1)]);
    closeDb(gr[4799], -5);
    comp.setParams({ ratio: 0.5, kneeDb: -3, attackMs: NaN });
    expect(comp.params.ratio).toBe(1);
    expect(comp.params.kneeDb).toBe(0);
    expect(comp.params.attackMs).toBe(0);
  });

  it('takeMeter reports peaks and the deepest gain reduction, then resets', () => {
    const comp = make();
    run(comp, [constant(4800, 1)]);
    const m = comp.takeMeter();
    closeDb(m.inputPeakDb, 0);
    closeDb(m.outputPeakDb, -15);
    closeDb(m.gainReductionDb, -15);
    run(comp, [constant(128, 0)]);
    const m2 = comp.takeMeter();
    expect(m2.inputPeakDb).toBe(LEVEL_FLOOR_DB);
    expect(m2.gainReductionDb).toBe(0); // release 0 ms: instant recovery
  });
});
