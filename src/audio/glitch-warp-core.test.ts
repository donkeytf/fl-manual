import { describe, expect, it } from 'vitest';
import { fadeLength } from './glitch-buffer-core';
import {
  type GlitchPattern,
  type Transport,
  divisionSamples,
  gridBoundary,
  parsePattern,
} from './glitch-sequencer-core';
import {
  DEFAULT_SHUFFLE_PARAMS,
  DEFAULT_STUTTER_PARAMS,
  type WarpKind,
  WarpStage,
  type WarpStageOptions,
  sanitizeShuffleParams,
  sanitizeStutterParams,
  sanitizeTapeParams,
  shuffleOrder,
  shufflePermutation,
  tapePitchSt,
  tapeProgress,
  tapeSpeed,
} from './glitch-warp-core';

const FS = 44100;
const BAR = 75600;
const STEP = 4725;
const X = fadeLength(FS);
const tr = (originFrame = 0): Transport => ({
  originFrame,
  bpm: 140,
  sampleRate: FS,
});

/** Deterministic, non-periodic test signal (two inharmonic sines). */
function signal(n: number): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++)
    x[i] =
      0.4 * Math.sin((2 * Math.PI * 220 * i) / FS) +
      0.2 * Math.sin((2 * Math.PI * 331.7 * i) / FS);
  return x;
}

/** Runs a stage over a mono signal in 128-sample blocks from absolute frame `frame0`. */
function run(
  kind: WarpKind,
  pattern: GlitchPattern,
  x: Float32Array,
  opts: Partial<WarpStageOptions> = {},
  frame0 = 0,
): Float32Array {
  const st = new WarpStage({
    sampleRate: FS,
    kind,
    pattern,
    transport: tr(frame0),
    ...opts,
  });
  const y = new Float32Array(x.length);
  for (let o = 0; o < x.length; o += 128) {
    const n = Math.min(128, x.length - o);
    st.process([x.subarray(o, o + n)], [y.subarray(o, o + n)], n, frame0 + o);
  }
  return y;
}

function maxStep(y: Float32Array, from = 1, to = y.length): number {
  let m = 0;
  for (let i = Math.max(1, from); i < to; i++)
    m = Math.max(m, Math.abs(y[i] - y[i - 1]));
  return m;
}

describe('stutter / retrigger', () => {
  const x = signal(2 * BAR);

  it('with no fx in the pattern the stage is an exact wire', () => {
    const y = run('stutter', parsePattern('. r t x f'), x);
    expect(Array.from(y)).toEqual(Array.from(x));
  });

  it('1/16 slice repeated over a 4-step run: each repeat replays the captured slice', () => {
    const p = parsePattern('. . . . s s s s');
    const y = run('stutter', p, x, {
      params: { division: '1/16', repeats: 0, pitchStepSt: 0, decayDb: 0 },
    });
    const t0 = 4 * STEP;
    for (let r = 0; r < 4; r++)
      for (let k = X; k < STEP; k += 37)
        expect(y[t0 + r * STEP + k]).toBeCloseTo(x[t0 + k], 6);
    // the first repeat is the live signal, so the run starts without a seam
    for (let k = 0; k < STEP; k++) expect(y[t0 + k]).toBeCloseTo(x[t0 + k], 6);
    // after the run the stage is dry again (past the fade)
    for (let k = X; k < STEP; k += 41)
      expect(y[t0 + 4 * STEP + k]).toBe(x[t0 + 4 * STEP + k]);
  });

  it('1/32 slices at 140 bpm repeat on the sample-accurate 2362/2363 grid', () => {
    const L = divisionSamples(140, FS, '1/32');
    const p = parsePattern('s:1/32 s:1/32');
    const y = run('stutter', p, x, {
      params: { ...DEFAULT_STUTTER_PARAMS, repeats: 0, decayDb: 0 },
    });
    for (let r = 1; r < 4; r++) {
      const b = gridBoundary(0, L, r);
      // just after each boundary (past the fade) the slice restarts from its first sample
      expect(y[b + X + 5]).toBeCloseTo(x[X + 5], 6);
    }
  });

  it('repeats N: after N repeats the rest of the run is dry', () => {
    const y = run('stutter', parsePattern('s s s s'), x, {
      params: { division: '1/16', repeats: 2, pitchStepSt: 0, decayDb: 0 },
    });
    for (let k = X; k < STEP; k += 53) {
      expect(y[STEP + k]).toBeCloseTo(x[k], 6); // repeat 2
      expect(y[2 * STEP + k]).toBe(x[2 * STEP + k]); // dry again
    }
  });

  it('volume decay: repeat r is decayDb·r quieter', () => {
    const y = run('stutter', parsePattern('s s s s'), x, {
      params: { division: '1/16', repeats: 0, pitchStepSt: 0, decayDb: 3 },
    });
    for (let r = 1; r < 4; r++) {
      const g = 10 ** ((-3 * r) / 20);
      for (let k = X; k < STEP; k += 61)
        expect(y[r * STEP + k]).toBeCloseTo(g * x[k], 6);
    }
  });

  it('pitch ramp: repeat r plays at 2^(r·step/12) (wrapping inside the slice)', () => {
    const st = new WarpStage({
      sampleRate: FS,
      kind: 'stutter',
      pattern: parsePattern('s s s s'),
      transport: tr(),
      params: { division: '1/16', repeats: 0, pitchStepSt: 2, decayDb: 0 },
    });
    for (let r = 0; r < 4; r++) {
      const seg = st.segmentAt(r * STEP + 10);
      expect(seg.rate).toBeCloseTo(2 ** ((r * 2) / 12), 12);
    }
    // a 12-semitone ramp: repeat 1 runs at 2x and wraps half-way through the repeat
    const oct = new WarpStage({
      sampleRate: FS,
      kind: 'stutter',
      pattern: parsePattern('s s'),
      transport: tr(),
      params: { division: '1/16', repeats: 0, pitchStepSt: 12, decayDb: 0 },
    });
    const a = oct.segmentAt(STEP + 100);
    const b = oct.segmentAt(STEP + Math.ceil(STEP / 2) + 100);
    expect(a.rate).toBe(2);
    expect(b.t0).toBe(STEP + Math.ceil(STEP / 2));
  });

  it('a repeat decayed below −120 dB is silent (gain 0)', () => {
    const st = new WarpStage({
      sampleRate: FS,
      kind: 'stutter',
      pattern: parsePattern('s:1/64 s:1/64 s:1/64 s:1/64'),
      transport: tr(),
      params: { division: '1/64', repeats: 0, pitchStepSt: 0, decayDb: 12 },
    });
    expect(st.segmentAt(4 * STEP - 10).gain).toBe(0); // repeat 15: −180 dB
    expect(st.segmentAt(1181 * 5 + 10).gain).toBeCloseTo(10 ** -3, 9); // repeat 5: −60 dB
  });

  it('clamps the pitch rate to 0.25..4', () => {
    const st = new WarpStage({
      sampleRate: FS,
      kind: 'stutter',
      pattern: parsePattern('s:1/64 s:1/64 s:1/64 s:1/64'),
      transport: tr(),
      params: { division: '1/64', repeats: 0, pitchStepSt: 12, decayDb: 0 },
    });
    expect(st.segmentAt(4 * STEP - 10).rate).toBe(4);
  });

  it('sanitises', () => {
    expect(
      sanitizeStutterParams({
        division: '1/5' as never,
        repeats: 99.4,
        pitchStepSt: -40,
        decayDb: -1,
      }),
    ).toEqual({
      division: DEFAULT_STUTTER_PARAMS.division,
      repeats: 64,
      pitchStepSt: -12,
      decayDb: 0,
    });
  });
});

describe('reverse', () => {
  const x = signal(2 * BAR);

  it('plays the slice just heard backwards, restarting on the tempo grid', () => {
    const y = run('reverse', parsePattern('. . r r'), x, {
      params: { division: '1/16' },
    });
    for (const t0 of [2 * STEP, 3 * STEP])
      for (let k = X; k < STEP; k += 29)
        expect(y[t0 + k]).toBeCloseTo(x[t0 - 1 - k], 6);
  });

  it('a step division overrides the stage division', () => {
    const y = run('reverse', parsePattern('. . r:1/8 r:1/8'), x, {
      params: { division: '1/16' },
    });
    const t0 = 2 * STEP;
    // one 1/8 slice (two steps) played backwards, no restart after one step
    for (let k = X; k < 2 * STEP; k += 97)
      expect(y[t0 + k]).toBeCloseTo(x[t0 - 1 - k], 6);
  });
});

describe('tape stop / tape start', () => {
  it('speed falls from 1 to 0 (stop) or rises from 0 to 1 (start), shaped by the curve', () => {
    expect(tapeSpeed('stop', 0, 1)).toBe(1);
    expect(tapeSpeed('stop', 1, 1)).toBe(0);
    expect(tapeSpeed('stop', 0.5, 1)).toBeCloseTo(0.5, 12);
    expect(tapeSpeed('stop', 0.5, 2)).toBeCloseTo(0.25, 12);
    expect(tapeSpeed('start', 0.5, 1)).toBeCloseTo(0.5, 12);
    expect(tapeSpeed('start', 0, 1)).toBe(0);
  });

  it('pitch curve: 12·log2(speed); a linear stop is −12 st half-way, −24 st at 3/4', () => {
    expect(tapePitchSt('stop', 0, 1)).toBeCloseTo(0, 12);
    expect(tapePitchSt('stop', 0.5, 1)).toBeCloseTo(-12, 9);
    expect(tapePitchSt('stop', 0.75, 1)).toBeCloseTo(-24, 9);
    expect(tapePitchSt('stop', 1, 1)).toBe(-Infinity);
    let prev = 1;
    for (let u = 0.05; u < 1; u += 0.05) {
      const v = tapePitchSt('stop', u, 1.5);
      expect(v).toBeLessThan(prev);
      prev = v;
    }
  });

  it('position is the integral of speed: 1/(curve + 1) of the run at the end', () => {
    for (const c of [0.5, 1, 2, 3]) {
      expect(tapeProgress('stop', 1, c)).toBeCloseTo(1 / (c + 1), 12);
      expect(tapeProgress('start', 1, c)).toBeCloseTo(1 / (c + 1), 12);
      // numerical integral matches
      let s = 0;
      const N = 20000;
      for (let i = 0; i < N; i++) s += tapeSpeed('stop', (i + 0.5) / N, c) / N;
      expect(tapeProgress('stop', 1, c)).toBeCloseTo(s, 6);
    }
  });

  it('the stage reads the source on that curve over the synced run length', () => {
    const st = new WarpStage({
      sampleRate: FS,
      kind: 'tape',
      pattern: parsePattern('. . . . t t t t'),
      transport: tr(),
      params: { curve: 1 },
    });
    const t0 = 4 * STEP;
    const D = 4 * STEP;
    const seg = st.segmentAt(t0 + D / 2);
    expect(seg.t0).toBe(t0);
    expect(seg.t1).toBe(t0 + D);
    expect(st.positionAt(t0 + D / 2)).toBeCloseTo(t0 + D * 0.375, 6);
    expect(st.positionAt(t0 + D - 1)).toBeCloseTo(t0 + D / 2, 0);
  });

  it('a tape stop ends in silence (gain fade over the last 10 %)', () => {
    const x = signal(BAR);
    const y = run('tape', parsePattern('t t t t'), x, { params: { curve: 1 } });
    expect(Math.abs(y[4 * STEP - 2])).toBeLessThan(1e-3);
  });

  it('tape start begins held on the first sample and speeds up', () => {
    const st = new WarpStage({
      sampleRate: FS,
      kind: 'tape',
      pattern: parsePattern('u u'),
      transport: tr(),
      params: { curve: 1 },
    });
    expect(st.positionAt(0)).toBe(0);
    // D·u²/2 at the run's last frame, u = (D − 1)/D
    const D = 2 * STEP;
    expect(st.positionAt(D - 1)).toBeCloseTo((D - 1) ** 2 / (2 * D), 9);
  });

  it('sanitises the curve', () => {
    expect(sanitizeTapeParams({ curve: 9 }).curve).toBe(3);
    expect(sanitizeTapeParams({ curve: 0 }).curve).toBe(0.5);
  });
});

describe('slice shuffle', () => {
  it('is deterministic for a seed: a permutation, the same every time', () => {
    const a = shuffleOrder(16, 1234);
    expect(shuffleOrder(16, 1234)).toEqual(a);
    expect([...a].sort((p, q) => p - q)).toEqual(
      Array.from({ length: 16 }, (_, i) => i),
    );
    expect(shuffleOrder(16, 1235)).not.toEqual(a);
  });

  it('patterned orders', () => {
    const base = { ...DEFAULT_SHUFFLE_PARAMS, slices: 8 };
    expect(shufflePermutation({ ...base, order: 'reverse' }, 0)).toEqual([
      7, 6, 5, 4, 3, 2, 1, 0,
    ]);
    expect(shufflePermutation({ ...base, order: 'swapPairs' }, 0)).toEqual([
      1, 0, 3, 2, 5, 4, 7, 6,
    ]);
    expect(
      shufflePermutation(
        { ...base, order: 'custom', custom: [0, 0, 2, 2, 4, 4, 6, 6] },
        0,
      ),
    ).toEqual([0, 0, 2, 2, 4, 4, 6, 6]);
    // reseeding each bar: a different, still deterministic order per bar
    const rb = { ...base, order: 'random' as const, reseedEachBar: true };
    expect(shufflePermutation(rb, 3)).toEqual(shufflePermutation(rb, 3));
    expect(shufflePermutation(rb, 3)).not.toEqual(shufflePermutation(rb, 4));
    expect(shufflePermutation({ ...rb, reseedEachBar: false }, 3)).toEqual(
      shufflePermutation({ ...rb, reseedEachBar: false }, 4),
    );
  });

  it('sanitises (custom indices clamped into range, slices an integer 2..32)', () => {
    const p = sanitizeShuffleParams({
      slices: 40,
      order: 'custom',
      custom: [99, -3],
    });
    expect(p.slices).toBe(32);
    expect(p.custom?.slice(0, 2)).toEqual([31, 0]);
    expect(p.custom).toHaveLength(32);
  });

  it('plays each slice from the newest copy of its source slice (this bar if heard, else the bar before)', () => {
    const x = signal(3 * BAR);
    const pattern = parsePattern('x x x x x x x x x x x x x x x x');
    const y = run('shuffle', pattern, x, {
      params: { ...DEFAULT_SHUFFLE_PARAMS, slices: 8, order: 'reverse' },
    });
    const S = BAR / 8;
    const bar = BAR; // check bar 1
    for (let j = 0; j < 8; j++) {
      const q = 7 - j;
      const src = (q <= j ? bar : 0) + q * S;
      for (let k = X; k < S; k += 101)
        expect(y[bar + j * S + k]).toBeCloseTo(x[src + k], 6);
    }
  });

  it('bar 1 after the origin has no previous bar: those slices play straight, none silent', () => {
    const x = signal(BAR);
    const y = run(
      'shuffle',
      parsePattern('x x x x x x x x x x x x x x x x'),
      x,
      { params: { ...DEFAULT_SHUFFLE_PARAMS, slices: 8, order: 'reverse' } },
      5000,
    );
    const S = BAR / 8;
    for (let j = 0; j < 8; j++) {
      let sq = 0;
      for (let k = X; k < S; k++) sq += y[j * S + k] ** 2;
      expect(Math.sqrt(sq / (S - X)), `slice ${j}`).toBeGreaterThan(0.1);
      const q = 7 - j;
      // q ≤ j: this bar's slice q; q > j: no bar before, so slice j itself (dry)
      const src = q <= j ? q * S : j * S;
      for (let k = X; k < S; k += 211)
        expect(y[j * S + k]).toBeCloseTo(x[src + k], 6);
    }
  });

  it('is deterministic end to end (same seed, same output)', () => {
    const x = signal(2 * BAR);
    const p = parsePattern('x x x x x x x x . . . . x x x x');
    const o = { params: { ...DEFAULT_SHUFFLE_PARAMS, seed: 99 } };
    expect(Array.from(run('shuffle', p, x, o))).toEqual(
      Array.from(run('shuffle', p, x, o)),
    );
  });
});

describe('no clicks: discontinuity at slice edges', () => {
  // A 220 Hz + 331.7 Hz signal: the largest sample-to-sample step of the input itself.
  const x = signal(2 * BAR + 20000);
  const inputStep = maxStep(x);
  const LIMIT = 3 * inputStep;

  const cases: [string, WarpKind, string, Partial<WarpStageOptions>][] = [
    [
      'stutter 1/32 and 1/64T with decay',
      'stutter',
      's:1/32 s:1/32 s:1/32 s:1/32 . . s s s s . . s:1/64T s:1/64T s:1/64T s:1/64T',
      { params: { division: '1/16', repeats: 0, pitchStepSt: 0, decayDb: 2 } },
    ],
    [
      // pitch raises the signal's own slope by the rate (here at most 2^(6/12)), so the ramp
      // stays small enough for the 3x limit to isolate the edges
      'stutter 1/16 with a pitch ramp (wraps inside each repeat)',
      'stutter',
      's s s s . . . . s s s s',
      { params: { division: '1/16', repeats: 0, pitchStepSt: 2, decayDb: 1 } },
    ],
    [
      'reverse 1/16',
      'reverse',
      'r r . r . . r:1/32 r:1/32 r . r r r . . r',
      {},
    ],
    ['tape stop and start', 'tape', 't t t t u u u u . . t t . u u .', {}],
    [
      'shuffle 16 random',
      'shuffle',
      'x x x x x x x x x x x x x x x x',
      { params: { ...DEFAULT_SHUFFLE_PARAMS, slices: 16, seed: 5 } },
    ],
  ];

  it.each(cases)(
    '%s: every sample-to-sample step stays under 3x the input’s largest step',
    (_n, kind, pat, opts) => {
      const y = run(kind, parsePattern(pat), x, opts, 777);
      expect(maxStep(y)).toBeLessThan(LIMIT);
    },
  );

  it('the check catches clicks: the same stutter with the crossfade switched off fails it', () => {
    const [, kind, pat, opts] = cases[0];
    const y = run(kind, parsePattern(pat), x, { ...opts, fadeSamples: 1 }, 777);
    expect(maxStep(y)).toBeGreaterThan(LIMIT);
  });
});

describe('stage housekeeping', () => {
  it('without a transport the stage is a wire', () => {
    const x = signal(4000);
    const st = new WarpStage({
      sampleRate: FS,
      kind: 'stutter',
      pattern: parsePattern('s s s s s s s s s s s s s s s s'),
      transport: null,
    });
    const y = new Float32Array(4000);
    st.process([x], [y], 4000, 0);
    expect(Array.from(y)).toEqual(Array.from(x));
  });

  it('processes stereo, and a mono input feeds both channels', () => {
    const x = signal(STEP * 2);
    const st = new WarpStage({
      sampleRate: FS,
      kind: 'reverse',
      pattern: parsePattern('. r'),
      transport: tr(),
    });
    const l = new Float32Array(x.length);
    const r = new Float32Array(x.length);
    st.process([x], [l, r], x.length, 0);
    expect(Array.from(r)).toEqual(Array.from(l));
  });

  it('non-finite input is treated as silence', () => {
    const st = new WarpStage({
      sampleRate: FS,
      kind: 'stutter',
      pattern: parsePattern('s'),
      transport: tr(),
    });
    const y = new Float32Array(4);
    st.process([Float32Array.from([NaN, Infinity, 1, 0])], [y], 4, 0);
    expect(Array.from(y).every(Number.isFinite)).toBe(true);
  });
});
