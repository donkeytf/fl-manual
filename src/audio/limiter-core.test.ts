import { describe, expect, it } from 'vitest';
import { BrickwallLimiter, float32AtMost } from './limiter-core';

const SR = 48000;
const CEILING = 10 ** (-1 / 20); // -1 dBFS as a double, the hard requirement

/** Runs a (multi-channel) signal through the limiter in blocks, like the worklet does. */
function run(
  limiter: BrickwallLimiter,
  channels: Float32Array[],
  blockSize = 128,
): Float32Array[] {
  const n = channels[0].length;
  const out = channels.map(() => new Float32Array(n));
  for (let start = 0; start < n; start += blockSize) {
    const frames = Math.min(blockSize, n - start);
    const inBlock = channels.map((c) => c.subarray(start, start + frames));
    const outBlock = out.map((c) => c.subarray(start, start + frames));
    limiter.process(inBlock, outBlock, frames);
  }
  return out;
}

function peak(chs: Float32Array[]): number {
  let p = 0;
  for (const c of chs) for (const v of c) p = Math.max(p, Math.abs(v));
  return p;
}

function sine(n: number, freq: number, amp: number, phase = 0): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++)
    x[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR + phase);
  return x;
}

function square(n: number, freq: number, amp: number): Float32Array {
  const x = new Float32Array(n);
  const period = SR / freq;
  for (let i = 0; i < n; i++) x[i] = i % period < period / 2 ? amp : -amp;
  return x;
}

/** Deterministic pseudo-random generator (LCG) so failures are reproducible. */
function noise(n: number, amp: number, seed = 1): Float32Array {
  let s = seed;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    x[i] = amp * ((s / 2 ** 32) * 2 - 1);
  }
  return x;
}

describe('float32AtMost', () => {
  it('returns the largest float32 not above the input', () => {
    const f = float32AtMost(CEILING);
    expect(f).toBeLessThanOrEqual(CEILING);
    expect(Math.fround(f)).toBe(f);
    // the next float32 up would exceed the ceiling
    const buf = new Float32Array([f]);
    new Uint32Array(buf.buffer)[0] += 1;
    expect(buf[0]).toBeGreaterThan(CEILING);
  });
});

describe('BrickwallLimiter ceiling (sample peak, -1 dBFS, +/-0)', () => {
  const cases: Array<[string, () => Float32Array[]]> = [
    [
      'full-scale square 100 Hz',
      () => [square(SR, 100, 1), square(SR, 100, 1)],
    ],
    [
      'full-scale square 5 kHz',
      () => [square(SR, 5000, 1), square(SR, 5000, -1)],
    ],
    ['+20 dB sine 1 kHz', () => [sine(SR, 1000, 10), sine(SR, 1000, 10, 1)]],
    ['+20 dB sine 15 kHz', () => [sine(SR, 15000, 10), sine(SR, 15000, 10)]],
    ['+20 dB noise', () => [noise(SR, 10, 1), noise(SR, 10, 2)]],
    [
      'impulses +20 dB on silence',
      () => {
        const x = new Float32Array(SR);
        for (let i = 100; i < SR; i += 997) x[i] = i % 2 ? 10 : -10;
        return [x, new Float32Array(SR)];
      },
    ],
    [
      'impulse in the very first sample',
      () => {
        const x = new Float32Array(1000);
        x[0] = 50;
        return [x, x.slice()];
      },
    ],
    [
      'DC step to +14 dB',
      () => {
        const x = new Float32Array(SR);
        x.fill(5, SR / 2);
        return [x, x.slice()];
      },
    ],
    [
      'alternating +/-1e6',
      () => {
        const x = new Float32Array(4096);
        for (let i = 0; i < x.length; i++) x[i] = i % 2 ? 1e6 : -1e6;
        return [x, x.slice()];
      },
    ],
    [
      'sudden burst after quiet signal',
      () => {
        const x = sine(SR, 440, 0.1);
        for (let i = SR / 2; i < SR / 2 + 2000; i++)
          x[i] = 30 * Math.sign(Math.sin(i));
        return [x, x.slice()];
      },
    ],
  ];

  for (const [name, make] of cases) {
    for (const block of [128, 1, 77]) {
      it(`never exceeds -1 dBFS: ${name} (block ${block})`, () => {
        const lim = new BrickwallLimiter({ sampleRate: SR });
        const out = run(lim, make(), block);
        expect(peak(out)).toBeLessThanOrEqual(CEILING);
      });
    }
  }

  it('outputs silence for non-finite input and keeps working afterwards', () => {
    const lim = new BrickwallLimiter({ sampleRate: SR });
    const x = sine(4800, 440, 0.5);
    x[10] = NaN;
    x[20] = Infinity;
    x[30] = -Infinity;
    const out = run(lim, [x, x.slice()]);
    for (const c of out)
      for (const v of c) expect(Number.isFinite(v)).toBe(true);
    expect(peak(out)).toBeLessThanOrEqual(CEILING);
    expect(peak([out[0].subarray(2000)])).toBeGreaterThan(0.4);
  });

  it('the lookahead (not the hard backstop) does the limiting on a +20 dB sine', () => {
    const lim = new BrickwallLimiter({ sampleRate: SR });
    run(lim, [sine(SR, 1000, 10), sine(SR, 1000, 10)]);
    // maxPreClampPeak is the peak before the final safety clamp
    expect(lim.maxPreClampPeak).toBeLessThanOrEqual(CEILING * (1 + 1e-9));
  });

  it('never raises the ceiling above -1 dBFS even if asked to', () => {
    const lim = new BrickwallLimiter({ sampleRate: SR, ceilingDb: 6 });
    const out = run(lim, [square(SR / 4, 100, 4), square(SR / 4, 100, 4)]);
    expect(peak(out)).toBeLessThanOrEqual(CEILING);
  });
});

describe('BrickwallLimiter behaviour', () => {
  it('is transparent below the ceiling apart from the lookahead delay', () => {
    const lim = new BrickwallLimiter({ sampleRate: SR, lookaheadMs: 5 });
    const L = lim.latencySamples;
    expect(L).toBe(240);
    const x = sine(SR / 2, 440, 0.5); // -6 dBFS
    const [y] = run(lim, [x, x.slice()]);
    for (let i = 0; i < L; i++) expect(y[i]).toBe(0);
    for (let i = L; i < x.length; i++) expect(y[i]).toBeCloseTo(x[i - L], 6);
  });

  it('reduces a +20 dB sine by about 21 dB in steady state (peak at the ceiling)', () => {
    const lim = new BrickwallLimiter({ sampleRate: SR });
    const [y] = run(lim, [sine(SR, 100, 10), sine(SR, 100, 10)]);
    const steady = y.subarray(SR / 2);
    expect(peak([steady])).toBeGreaterThan(CEILING * 0.98);
    expect(lim.gainReductionDb).toBeLessThan(-20.5);
    expect(lim.gainReductionDb).toBeGreaterThan(-21.5);
  });

  it('links channels: a loud left channel also turns the right channel down', () => {
    const lim = new BrickwallLimiter({ sampleRate: SR });
    const right = sine(SR / 2, 300, 0.2);
    const [, yR] = run(lim, [sine(SR / 2, 1000, 10), right]);
    const L = lim.latencySamples;
    const i = SR / 4;
    expect(Math.abs(yR[i])).toBeLessThan(Math.abs(right[i - L]) * 0.15 + 1e-6);
  });

  it('releases smoothly: still reduced right after an over, recovered after ~5 release times', () => {
    const releaseMs = 100;
    const lim = new BrickwallLimiter({ sampleRate: SR, releaseMs });
    const burstLen = SR / 4;
    const quietLen = SR;
    const x = new Float32Array(burstLen + quietLen);
    x.set(sine(burstLen, 200, 10), 0);
    x.set(sine(quietLen, 200, 0.1), burstLen);
    const L = lim.latencySamples;
    // gain applied to the last output sample, keyed by input samples processed so far
    const gainAfter = new Map<number, number>();
    const chunk = SR / 100; // 10 ms
    for (let s = 0; s < x.length; s += chunk) {
      const part = x.subarray(s, s + chunk);
      run(lim, [part, part.slice()], chunk);
      gainAfter.set(s + chunk, lim.gainReductionDb);
    }
    // Release starts once the over has left the lookahead window and the attack average (~2L).
    // 10 ms into the release the gain must still be clearly reduced (no instant jump back).
    expect(gainAfter.get(burstLen + 2 * L + 480)).toBeLessThan(-6);
    // After 5 release time constants it is back to (almost) unity.
    expect(
      gainAfter.get(burstLen + 2 * L + (5 * releaseMs * SR) / 1000),
    ).toBeGreaterThan(-0.1);
  });

  it('handles a disconnected input (no input channels) by flushing the delay line', () => {
    const lim = new BrickwallLimiter({ sampleRate: SR });
    const x = sine(1024, 440, 0.5);
    run(lim, [x, x.slice()]);
    const out = [new Float32Array(1024), new Float32Array(1024)];
    lim.process([], out, 1024);
    const L = lim.latencySamples;
    expect(peak([out[0].subarray(0, L)])).toBeGreaterThan(0.1);
    expect(peak([out[0].subarray(L)])).toBe(0);
  });
});
