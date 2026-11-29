import { describe, expect, it } from 'vitest';
import { LoopSource } from './glitch-buffer-core';
import {
  DEFAULT_GRANULAR_PARAMS,
  GRAIN_WINDOWS,
  GranularEngine,
  type GranularParams,
  GranularStage,
  MAX_GRAINS,
  MAX_OVERLAP,
  granularCapacitySamples,
  normalisationGain,
  overlapOf,
  planGrains,
  sanitizeGranularParams,
  windowEnergy,
  windowMean,
  windowValue,
} from './glitch-granular-core';
import { type Transport, parsePattern } from './glitch-sequencer-core';

const FS = 44100;
const STEP = 4725;
const BAR = 75600;
const tr = (originFrame = 0): Transport => ({
  originFrame,
  bpm: 140,
  sampleRate: FS,
});
const P = (patch: Partial<GranularParams> = {}): GranularParams =>
  sanitizeGranularParams({ ...DEFAULT_GRANULAR_PARAMS, ...patch });

describe('grain windows', () => {
  it.each(GRAIN_WINDOWS)(
    '%s is 0 at both edges, 1 at the centre, symmetric',
    (w) => {
      expect(windowValue(w, 0)).toBeCloseTo(0, 12);
      expect(windowValue(w, 1)).toBeCloseTo(0, 12);
      expect(windowValue(w, 0.5)).toBeCloseTo(1, 12);
      for (const x of [0.1, 0.2, 0.33, 0.45])
        expect(windowValue(w, x)).toBeCloseTo(windowValue(w, 1 - x), 12);
    },
  );

  it('Hann mean 1/2, energy 3/8; trapezoid (25 % ramps) mean 3/4, energy 2/3', () => {
    expect(windowMean('hann')).toBeCloseTo(0.5, 12);
    expect(windowEnergy('hann')).toBeCloseTo(3 / 8, 12);
    expect(windowMean('trapezoid')).toBeCloseTo(0.75, 12);
    expect(windowEnergy('trapezoid')).toBeCloseTo(2 / 3, 12);
  });

  it.each(GRAIN_WINDOWS)(
    '%s: mean and energy match a numerical integral',
    (w) => {
      const N = 100000;
      let m = 0;
      let e = 0;
      for (let i = 0; i < N; i++) {
        const v = windowValue(w, (i + 0.5) / N);
        m += v / N;
        e += (v * v) / N;
      }
      expect(windowMean(w)).toBeCloseTo(m, 6);
      expect(windowEnergy(w)).toBeCloseTo(e, 6);
    },
  );
});

describe('overlap normalisation', () => {
  it('overlap = density × grain size', () => {
    expect(overlapOf(P({ density: 20, sizeMs: 100 }))).toBeCloseTo(2, 12);
  });

  it('gain = 1 / max(1, overlap × window mean)', () => {
    expect(
      normalisationGain(P({ density: 5, sizeMs: 100, window: 'hann' })),
    ).toBe(1);
    expect(
      normalisationGain(P({ density: 80, sizeMs: 100, window: 'hann' })),
    ).toBeCloseTo(1 / 4, 12);
  });

  it.each(
    GRAIN_WINDOWS.flatMap((w) => [2, 4, 8, 16].map((o) => [w, o] as const)),
  )(
    '%s at overlap %d: the normalised window sum averages min(1, overlap × mean); ripple ≤ 1.35 (≤ 1.05 from overlap 4)',
    (w, o) => {
      const p = P({ window: w, sizeMs: 100, density: o / 0.1 });
      const len = Math.round(0.1 * FS);
      const interval = FS / p.density;
      const sum = new Float64Array(FS);
      for (let k = 0; k * interval < FS; k++) {
        const on = Math.round(k * interval);
        for (let i = 0; i < len && on + i < FS; i++)
          sum[on + i] += windowValue(w, i / len);
      }
      const g = normalisationGain(p);
      let mean = 0;
      let peak = 0;
      for (let i = len; i < FS - len; i++) {
        mean += (sum[i] * g) / (FS - 2 * len);
        peak = Math.max(peak, sum[i] * g);
      }
      // sparse clouds (overlap × mean < 1) keep unity grains, so their sum averages below 1
      expect(mean).toBeCloseTo(Math.min(1, o * windowMean(w)), 2);
      // overlap 2 is the worst case: Gaussian and trapezoid sums ripple to 4/3 of the mean
      expect(peak).toBeLessThan(o >= 4 ? 1.05 : 1.35);
    },
  );

  it('a coherent full-scale DC source through dense, frozen grains does not exceed its level', () => {
    const src = new LoopSource([new Float32Array(FS).fill(1)]);
    const eng = new GranularEngine({
      sampleRate: FS,
      params: P({
        density: 200,
        sizeMs: 100,
        sprayMs: 0,
        pitchSpreadSt: 0,
        stereoSpread: 0,
      }),
      seed: 1,
    });
    const l = new Float32Array(FS);
    const r = new Float32Array(FS);
    eng.process([l, r], FS, 0, src, () => 1000);
    let peak = 0;
    for (let i = 0; i < FS; i++)
      peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    expect(peak).toBeLessThan(1.25);
    expect(peak).toBeGreaterThan(0.8);
  });
});

describe('grain scheduling', () => {
  it('regular onsets: density grains per second at k·fs/density, sizes from sizeMs', () => {
    const p = P({ density: 20, sizeMs: 50, jitter: 0, sprayMs: 0 });
    const g = planGrains(p, FS, 0, FS, { seed: 3, head: () => 5000 });
    expect(g).toHaveLength(20);
    g.forEach((e, k) => {
      expect(e.onset).toBe(Math.round((k * FS) / 20));
      expect(e.length).toBe(Math.round(0.05 * FS));
      expect(e.position).toBe(5000);
    });
  });

  it('count over a window follows density × duration', () => {
    for (const d of [1, 7.5, 33, 120]) {
      const g = planGrains(
        P({ density: d, jitter: 0 }),
        FS,
        1000,
        1000 + 2 * FS,
        {
          seed: 1,
        },
      );
      expect(Math.abs(g.length - 2 * d)).toBeLessThanOrEqual(1);
      for (const e of g) {
        expect(e.onset).toBeGreaterThanOrEqual(1000);
        expect(e.onset).toBeLessThan(1000 + 2 * FS);
      }
    }
  });

  it('onset jitter stays within ±half an interval', () => {
    const p = P({ density: 10, jitter: 1 });
    const g = planGrains(p, FS, 0, 10 * FS, { seed: 9 });
    const I = FS / 10;
    g.forEach((e, k) =>
      expect(Math.abs(e.onset - k * I)).toBeLessThanOrEqual(I / 2 + 1),
    );
  });

  it('position = head + spray jitter, within ±spray', () => {
    const p = P({ density: 100, sprayMs: 40 });
    const spray = 0.04 * FS;
    const head = (t: number) => 20000 + 0.5 * t;
    const g = planGrains(p, FS, 0, 4 * FS, { seed: 11, head });
    let lo = Infinity;
    let hi = -Infinity;
    for (const e of g) {
      const d = e.position - head(e.onset);
      expect(Math.abs(d)).toBeLessThanOrEqual(spray);
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    // the jitter really spreads over most of the range
    expect(lo).toBeLessThan(-0.8 * spray);
    expect(hi).toBeGreaterThan(0.8 * spray);
  });

  it('pitch: rate 2^(st/12), random spread within ±spread; pan balance within ±stereoSpread', () => {
    const g = planGrains(
      P({ density: 100, pitchSt: 7, pitchSpreadSt: 2, stereoSpread: 0.5 }),
      FS,
      0,
      2 * FS,
      { seed: 5 },
    );
    for (const e of g) {
      const st = 12 * Math.log2(e.rate);
      expect(st).toBeGreaterThanOrEqual(5 - 1e-9);
      expect(st).toBeLessThanOrEqual(9 + 1e-9);
      expect(Math.max(e.gainL, e.gainR)).toBeCloseTo(1, 12);
      expect(Math.min(e.gainL, e.gainR)).toBeGreaterThanOrEqual(0.5 - 1e-12);
    }
    const centred = planGrains(
      P({ stereoSpread: 0, pitchSpreadSt: 0 }),
      FS,
      0,
      FS,
      {
        seed: 5,
      },
    );
    for (const e of centred) {
      expect([e.gainL, e.gainR]).toEqual([1, 1]);
      expect(e.rate).toBe(1);
    }
  });

  it('is deterministic for a seed', () => {
    const p = P({
      density: 50,
      sprayMs: 100,
      pitchSpreadSt: 5,
      stereoSpread: 1,
      jitter: 0.5,
    });
    expect(planGrains(p, FS, 0, FS, { seed: 77 })).toEqual(
      planGrains(p, FS, 0, FS, { seed: 77 }),
    );
    expect(planGrains(p, FS, 0, FS, { seed: 78 })).not.toEqual(
      planGrains(p, FS, 0, FS, { seed: 77 }),
    );
  });

  it('warm start pre-spawns grains already under way, so a cloud starts full', () => {
    const p = P({ density: 40, sizeMs: 200, jitter: 0 });
    const g = planGrains(p, FS, 10000, 20000, { seed: 1, warm: true });
    const early = g.filter((e) => e.onset < 10000);
    expect(early.length).toBe(Math.ceil(0.2 * 40) - 1);
    for (const e of early) expect(e.onset + e.length).toBeGreaterThan(10000);
  });

  it('the engine caps simultaneous grains', () => {
    const eng = new GranularEngine({
      sampleRate: FS,
      params: P({ density: 400, sizeMs: 500 }),
      seed: 1,
    });
    const src = new LoopSource([new Float32Array(1000).fill(0.1)]);
    const l = new Float32Array(FS);
    eng.process([l, new Float32Array(FS)], FS, 0, src, () => 0);
    expect(eng.activeGrains).toBeLessThanOrEqual(MAX_GRAINS);
  });

  it('limits pitch + spread to 24 st (4×) and density × size to an overlap of 100', () => {
    expect(
      sanitizeGranularParams({ pitchSt: 12, pitchSpreadSt: 24 }).pitchSpreadSt,
    ).toBe(12);
    expect(
      sanitizeGranularParams({ pitchSt: -24, pitchSpreadSt: 24 }).pitchSpreadSt,
    ).toBe(24);
    const p = sanitizeGranularParams({ density: 400, sizeMs: 500 });
    expect(p.density).toBe(200);
    expect(overlapOf(p)).toBe(MAX_OVERLAP);
    expect(MAX_OVERLAP).toBeLessThan(MAX_GRAINS);
    expect(normalisationGain(p)).toBeCloseTo(1 / (MAX_OVERLAP * 0.5), 12);
    expect(sanitizeGranularParams({ density: 400, sizeMs: 50 }).density).toBe(
      400,
    );
  });

  it('the capture ring holds a frozen 500 ms grain at 4× plus the position window and spray', () => {
    const need = (2 + 4 * 0.5 + 1) * FS;
    expect(granularCapacitySamples(FS)).toBeGreaterThan(need);
  });

  it('extreme pitch (12 st + 12 st spread, 500 ms, 1 s spray, position 1) keeps reading real audio when frozen', () => {
    const x = new Float32Array(10 * FS).fill(0.5);
    const st = new GranularStage({
      sampleRate: FS,
      params: P({
        mode: 'cloud',
        freeze: true,
        pitchSt: 12,
        pitchSpreadSt: 12,
        sizeMs: 500,
        density: 40,
        sprayMs: 1000,
        position: 1,
        stereoSpread: 0,
        mix: 1,
      }),
      transport: tr(),
    });
    const [l] = runStage(st, x);
    // after the cloud has built up (2 grain lengths past the freeze), it never drops out
    let min = Infinity;
    for (let i = 7 * FS; i < 10 * FS; i += 50) min = Math.min(min, l[i]);
    expect(min).toBeGreaterThan(0.1);
    expect(l.every(Number.isFinite)).toBe(true);
  });

  it('sanitises the ranges from the brief (5–500 ms, …)', () => {
    const p = sanitizeGranularParams({
      sizeMs: 1,
      density: 0,
      position: 2,
      scan: 9,
      sprayMs: -5,
      pitchSt: 99,
      pitchSpreadSt: 99,
      window: 'blackman' as never,
      stereoSpread: 3,
      mix: 2,
    });
    expect(p.sizeMs).toBe(5);
    expect(p.density).toBe(1);
    expect(p.position).toBe(1);
    expect(p.scan).toBe(2);
    expect(p.sprayMs).toBe(0);
    expect(p.pitchSt).toBe(24);
    expect(p.pitchSpreadSt).toBe(0); // pitch + spread ≤ 24 st
    expect(p.window).toBe(DEFAULT_GRANULAR_PARAMS.window);
    expect(p.stereoSpread).toBe(1);
    expect(p.mix).toBe(1);
    expect(sanitizeGranularParams({ sizeMs: 900 }).sizeMs).toBe(500);
  });
});

function sine(n: number, hz = 220, amp = 0.5): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++)
    x[i] = amp * Math.sin((2 * Math.PI * hz * i) / FS);
  return x;
}

function runStage(st: GranularStage, x: Float32Array, frame0 = 0) {
  const l = new Float32Array(x.length);
  const r = new Float32Array(x.length);
  for (let o = 0; o < x.length; o += 128) {
    const n = Math.min(128, x.length - o);
    st.process(
      [x.subarray(o, o + n)],
      [l.subarray(o, o + n), r.subarray(o, o + n)],
      n,
      frame0 + o,
    );
  }
  return [l, r];
}

describe('granular stage (stream)', () => {
  it('steps mode with no freeze steps is an exact wire', () => {
    const x = sine(BAR);
    const st = new GranularStage({
      sampleRate: FS,
      params: P({ mode: 'steps' }),
      pattern: parsePattern('s s r r'),
      transport: tr(),
    });
    const [l, r] = runStage(st, x);
    expect(Array.from(l)).toEqual(Array.from(x));
    expect(Array.from(r)).toEqual(Array.from(x));
  });

  it('a freeze run lets the downbeat through, then holds a grain cloud of it until the run ends', () => {
    // silence before the freeze step, a tone from the downbeat of step 4, silence again after step 5
    const x = new Float32Array(2 * BAR);
    // 300 Hz: grains 1/100 s apart read it in phase (3 whole cycles)
    const tone = sine(2 * BAR, 300, 0.5);
    for (let i = 4 * STEP; i < 5 * STEP; i++) x[i] = tone[i];
    const st = new GranularStage({
      sampleRate: FS,
      params: P({
        mode: 'steps',
        sizeMs: 40,
        density: 100,
        sprayMs: 0,
        mix: 1,
      }),
      pattern: parsePattern('. . . . f f f f'),
      transport: tr(),
    });
    const [l] = runStage(st, x);
    const rms = (a: number, b: number) => {
      let s = 0;
      for (let i = a; i < b; i++) s += l[i] * l[i];
      return Math.sqrt(s / (b - a));
    };
    // the input goes silent at step 5, but the frozen cloud keeps sounding through step 7
    expect(rms(6 * STEP, 8 * STEP - 200)).toBeGreaterThan(0.1);
    // and stops after the run
    expect(rms(8 * STEP + 2000, 9 * STEP)).toBeLessThan(1e-3);
  });

  it('cloud mode: wet only, never clipping a full-scale-ish input, deterministic', () => {
    const x = sine(BAR, 110, 0.9);
    const make = () =>
      new GranularStage({
        sampleRate: FS,
        params: P({
          mode: 'cloud',
          density: 60,
          sizeMs: 120,
          sprayMs: 80,
          mix: 1,
        }),
        pattern: parsePattern(''),
        transport: tr(),
        seed: 4,
      });
    const [l1] = runStage(make(), x);
    const [l2] = runStage(make(), x);
    expect(Array.from(l1)).toEqual(Array.from(l2));
    let peak = 0;
    for (const v of l1) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeLessThan(1);
    expect(peak).toBeGreaterThan(0.2);
  });

  it('every freeze run restarts the grain cloud from the seed (same input bar, same cloud)', () => {
    // a bar-periodic input: every bar is the same, so every frozen pad must be the same
    const bar = sine(BAR, 300, 0.5);
    const x = new Float32Array(4 * BAR);
    for (let b = 0; b < 4; b++) x.set(bar, b * BAR);
    const st = new GranularStage({
      sampleRate: FS,
      params: P({
        mode: 'steps',
        sizeMs: 60,
        density: 50,
        sprayMs: 30,
        pitchSpreadSt: 3,
        stereoSpread: 1,
        jitter: 0.5,
      }),
      pattern: parsePattern('f f f f f f f f'),
      transport: tr(),
    });
    const [l] = runStage(st, x);
    for (let i = 0; i < 8 * STEP; i += 7)
      expect(l[2 * BAR + i]).toBeCloseTo(l[BAR + i], 5);
  });

  it('a new transport (a new play) restarts the cloud from the seed', () => {
    const x = sine(BAR, 300, 0.5);
    const make = () =>
      new GranularStage({
        sampleRate: FS,
        params: P({ mode: 'steps', sprayMs: 40, pitchSpreadSt: 2, jitter: 1 }),
        pattern: parsePattern('. . f f f f'),
        transport: tr(),
        seed: 9,
      });
    const a = make();
    const [first] = runStage(a, x);
    // second play: same stage, new origin, same material relative to it
    a.setTransport(tr(10 * BAR));
    const [second] = runStage(a, x, 10 * BAR);
    for (let i = 2 * STEP; i < 6 * STEP; i += 5)
      expect(second[i]).toBeCloseTo(first[i], 5);
  });

  it.each(['cloud', 'steps'] as const)(
    'no click when the transport goes away mid-%s (stop / natural end)',
    (mode) => {
      const x = sine(BAR, 220, 0.5);
      let inputStep = 0;
      for (let i = 1; i < x.length; i++)
        inputStep = Math.max(inputStep, Math.abs(x[i] - x[i - 1]));
      const st = new GranularStage({
        sampleRate: FS,
        params: P({ mode, density: 60, sizeMs: 80, sprayMs: 20, mix: 1 }),
        pattern: parsePattern('f f f f f f f f f f f f f f f f'),
        transport: tr(),
      });
      const cut = 10 * STEP + 37; // mid-cloud, mid-freeze-run
      const l = new Float32Array(BAR);
      const r = new Float32Array(BAR);
      for (let o = 0; o < BAR; o += 128) {
        const n = Math.min(128, BAR - o);
        if (o <= cut && cut < o + n) {
          const a = cut - o;
          st.process(
            [x.subarray(o, cut)],
            [l.subarray(o, cut), r.subarray(o, cut)],
            a,
            o,
          );
          st.setTransport(null);
          st.process(
            [x.subarray(cut, o + n)],
            [l.subarray(cut, o + n), r.subarray(cut, o + n)],
            n - a,
            cut,
          );
        } else
          st.process(
            [x.subarray(o, o + n)],
            [l.subarray(o, o + n), r.subarray(o, o + n)],
            n,
            o,
          );
      }
      let step = 0;
      for (let i = cut - 2000; i < cut + 4000; i++)
        step = Math.max(
          step,
          Math.abs(l[i] - l[i - 1]),
          Math.abs(r[i] - r[i - 1]),
        );
      expect(step).toBeLessThan(3 * inputStep);
      // and it really was sounding at the cut
      let sq = 0;
      for (let i = cut - 500; i < cut; i++) sq += l[i] ** 2;
      expect(Math.sqrt(sq / 500)).toBeGreaterThan(0.02);
    },
  );

  it('engine.reset reseeds: the same grains as a fresh engine', () => {
    const p = P({
      density: 80,
      sprayMs: 50,
      pitchSpreadSt: 4,
      stereoSpread: 1,
      jitter: 1,
    });
    const src = new LoopSource([sine(FS, 220, 0.5)]);
    const run = (eng: GranularEngine, t0: number) => {
      const l = new Float32Array(4000);
      eng.process([l, new Float32Array(4000)], 4000, t0, src, () => 20000);
      return Array.from(l);
    };
    const used = new GranularEngine({ sampleRate: FS, params: p, seed: 2 });
    run(used, 0);
    used.reset(50000);
    const fresh = new GranularEngine({ sampleRate: FS, params: p, seed: 2 });
    fresh.reset(50000);
    expect(run(used, 50000)).toEqual(run(fresh, 50000));
  });

  it('freeze param holds the position: the output keeps sounding after the input stops', () => {
    const x = new Float32Array(BAR);
    x.set(sine(20000, 220, 0.5));
    const st = new GranularStage({
      sampleRate: FS,
      params: P({
        mode: 'cloud',
        freeze: true,
        density: 80,
        sizeMs: 60,
        mix: 1,
      }),
      pattern: parsePattern(''),
      transport: tr(),
    });
    const [l] = runStage(st, x);
    let s = 0;
    for (let i = 50000; i < BAR; i++) s += l[i] * l[i];
    expect(Math.sqrt(s / (BAR - 50000))).toBeGreaterThan(0.05);
  });
});
