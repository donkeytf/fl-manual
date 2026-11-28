import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseManifest, validateStemSet } from '../../audio/manifest';
import {
  BAND_CENTRES_ALL,
  BAND_LEVELS,
  BAND_STEM_SETS,
  COMPRESSION_LEVELS,
  COMPRESSION_STEM_SETS,
  STEP_UP_AFTER,
  applyResult,
  answerFromKey,
  availableStemSets,
  bandCentres,
  boostBand,
  checkAnswer,
  chooseStem,
  correctAnswer,
  createRng,
  generateBandRound,
  generateCompressionRound,
  initialAdaptive,
  initialScore,
  keyForAnswer,
  ratioChoices,
  roundPoints,
  stepAdaptive,
  type BandRound,
  type CompressionRound,
} from './logic';

const root = resolve(__dirname, '../../..');
const manifest = parseManifest(
  JSON.parse(readFileSync(join(root, 'public/audio/manifest.json'), 'utf8')),
);
const stems = manifest.stems;

describe('createRng', () => {
  it('is deterministic per seed and stays in [0, 1)', () => {
    const a = createRng(42);
    const b = createRng(42);
    const xs = Array.from({ length: 200 }, () => a());
    const ys = Array.from({ length: 200 }, () => b());
    expect(xs).toEqual(ys);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });
  it('gives different streams for different seeds', () => {
    const a = createRng(1);
    const b = createRng(2);
    const xs = Array.from({ length: 8 }, () => a());
    const ys = Array.from({ length: 8 }, () => b());
    expect(xs).not.toEqual(ys);
  });
  it('is roughly uniform', () => {
    const r = createRng(7);
    const bins = new Array<number>(10).fill(0);
    for (let i = 0; i < 20000; i++) bins[Math.floor(r() * 10)]!++;
    for (const c of bins) expect(Math.abs(c - 2000)).toBeLessThan(200);
  });
});

describe('difficulty tables', () => {
  it('uses octave centres, and N of 3, 5 or 10', () => {
    expect(BAND_CENTRES_ALL).toHaveLength(10);
    for (const l of BAND_LEVELS) {
      expect([3, 5, 10]).toContain(l.bands);
      expect([6, 9, 12]).toContain(l.boostDb);
      const c = bandCentres(l.bands);
      expect(c).toHaveLength(l.bands);
      for (const f of c) expect(BAND_CENTRES_ALL).toContain(f);
      expect([...c].sort((x, y) => x - y)).toEqual([...c]);
    }
  });
  it('gets harder with the level: more bands or a smaller boost, never easier', () => {
    for (let i = 1; i < BAND_LEVELS.length; i++) {
      const a = BAND_LEVELS[i - 1]!;
      const b = BAND_LEVELS[i]!;
      expect(b.bands).toBeGreaterThanOrEqual(a.bands);
      expect(b.boostDb).toBeLessThanOrEqual(a.boostDb);
      expect(b.bands > a.bands || b.boostDb < a.boostDb).toBe(true);
    }
    for (let i = 1; i < COMPRESSION_LEVELS.length; i++) {
      expect(COMPRESSION_LEVELS[i]!.ratio[0]).toBeLessThan(
        COMPRESSION_LEVELS[i - 1]!.ratio[0],
      );
      expect(COMPRESSION_LEVELS[i]!.ratio[1]).toBeLessThan(
        COMPRESSION_LEVELS[i - 1]!.ratio[1],
      );
    }
  });
  it('rejects an unsupported band count', () => {
    expect(() => bandCentres(4)).toThrow();
  });
});

describe('stem choice and the song rule', () => {
  it('every default stem set is one song and passes the engine guard', () => {
    for (const set of [...BAND_STEM_SETS, ...COMPRESSION_STEM_SETS]) {
      const infos = set.ids.map((id) => stems.find((s) => s.id === id)!);
      expect(infos.every(Boolean)).toBe(true);
      expect(() => validateStemSet(infos)).not.toThrow();
      expect(new Set(infos.map((s) => s.song)).size).toBe(1);
    }
  });
  it('never offers a set that mixes songs, even if one is listed', () => {
    const bad = { ids: ['drums_140', 'kick_150'], label: 'mixed' };
    const good = { ids: ['drums_140'], label: 'drums' };
    expect(availableStemSets([bad, good], stems)).toEqual([good]);
    const rng = createRng(3);
    for (let i = 0; i < 50; i++) {
      expect(chooseStem(rng, [bad, good], stems, null).ids).toEqual([
        'drums_140',
      ]);
    }
  });
  it('drops sets whose stems are missing from the manifest', () => {
    const missing = { ids: ['nope_1'], label: 'x' };
    expect(availableStemSets([missing], stems)).toEqual([]);
    expect(() => chooseStem(createRng(1), [missing], stems, null)).toThrow(
      /no playable stem set/i,
    );
  });
  it('does not repeat the previous stem choice when there is another', () => {
    const rng = createRng(11);
    let prev: string | null = null;
    for (let i = 0; i < 300; i++) {
      const c = chooseStem(rng, BAND_STEM_SETS, stems, prev);
      expect(c.key).not.toBe(prev);
      expect(c.song).toBe(stems.find((s) => s.id === c.ids[0])!.song);
      prev = c.key;
    }
  });
  it('is uniform over the available sets', () => {
    const rng = createRng(5);
    const counts = new Map<string, number>();
    for (let i = 0; i < 6000; i++) {
      const c = chooseStem(rng, COMPRESSION_STEM_SETS, stems, null);
      counts.set(c.key, (counts.get(c.key) ?? 0) + 1);
    }
    const n = availableStemSets(COMPRESSION_STEM_SETS, stems).length;
    expect(counts.size).toBe(n);
    for (const c of counts.values())
      expect(Math.abs(c - 6000 / n)).toBeLessThan((6000 / n) * 0.2);
  });
});

describe('band rounds', () => {
  it('are deterministic for a seed', () => {
    const run = (seed: number) => {
      const rng = createRng(seed);
      let prev: BandRound | null = null;
      const out: BandRound[] = [];
      for (let i = 0; i < 40; i++) {
        prev = generateBandRound(rng, i % BAND_LEVELS.length, prev, stems);
        out.push(prev);
      }
      return out;
    };
    expect(run(99)).toEqual(run(99));
    expect(run(99)).not.toEqual(run(100));
  });
  it('target is one of the level centres, boost and Q match the level', () => {
    const rng = createRng(1);
    BAND_LEVELS.forEach((lv, level) => {
      const r = generateBandRound(rng, level, null, stems);
      expect(r.centres).toEqual(bandCentres(lv.bands));
      expect(r.targetIndex).toBeGreaterThanOrEqual(0);
      expect(r.targetIndex).toBeLessThan(lv.bands);
      expect(r.boostDb).toBe(lv.boostDb);
      expect(r.q).toBeCloseTo(1.4, 5);
      expect(boostBand(r)).toMatchObject({
        type: 'peaking',
        frequency: r.centres[r.targetIndex],
        gainDb: lv.boostDb,
      });
    });
  });
  it('never repeats the target immediately and is uniform over bands', () => {
    for (const [level, n] of [
      [0, 3],
      [2, 5],
      [4, 10],
    ] as const) {
      const rng = createRng(1000 + level);
      const N = 6000;
      const counts = new Array<number>(n).fill(0);
      let prev: BandRound | null = null;
      for (let i = 0; i < N; i++) {
        const r: BandRound = generateBandRound(rng, level, prev, stems);
        if (prev) expect(r.targetIndex).not.toBe(prev.targetIndex);
        counts[r.targetIndex]!++;
        prev = r;
      }
      for (const c of counts)
        expect(Math.abs(c - N / n)).toBeLessThan((N / n) * 0.15);
    }
  });
  it('avoids a repeat across a level change by centre frequency', () => {
    const rng = createRng(8);
    for (let i = 0; i < 300; i++) {
      const a = generateBandRound(rng, 1, null, stems);
      const b = generateBandRound(rng, 2, a, stems);
      expect(b.centres[b.targetIndex]).not.toBe(a.centres[a.targetIndex]);
    }
  });
  it('increments the round id', () => {
    const rng = createRng(2);
    const a = generateBandRound(rng, 0, null, stems);
    const b = generateBandRound(rng, 0, a, stems);
    expect(a.id).toBe(1);
    expect(b.id).toBe(2);
  });
});

describe('compression rounds', () => {
  it('keeps the settings inside the level ranges', () => {
    const rng = createRng(4);
    COMPRESSION_LEVELS.forEach((lv, level) => {
      let prev: CompressionRound | null = null;
      for (let i = 0; i < 300; i++) {
        const r: CompressionRound = generateCompressionRound(
          rng,
          level,
          'detect',
          prev,
          stems,
        );
        prev = r;
        expect(r.params.ratio).toBeGreaterThanOrEqual(lv.ratio[0]);
        expect(r.params.ratio).toBeLessThanOrEqual(lv.ratio[1]);
        expect(r.params.thresholdDb).toBeGreaterThanOrEqual(lv.thresholdDb[0]);
        expect(r.params.thresholdDb).toBeLessThanOrEqual(lv.thresholdDb[1]);
        expect(r.params.attackMs).toBeGreaterThan(0);
        expect(r.params.releaseMs).toBeGreaterThan(r.params.attackMs);
      }
    });
  });
  it('puts the compressed copy on A about half the time and is deterministic', () => {
    const rng = createRng(21);
    let a = 0;
    let prev: CompressionRound | null = null;
    for (let i = 0; i < 4000; i++) {
      prev = generateCompressionRound(rng, 2, 'detect', prev, stems);
      if (prev.compressedIsA) a++;
    }
    expect(Math.abs(a - 2000)).toBeLessThan(150);
    const run = () => {
      const r = createRng(5);
      let p: CompressionRound | null = null;
      return Array.from(
        { length: 20 },
        () => (p = generateCompressionRound(r, 3, 'detect', p, stems)),
      );
    };
    expect(run()).toEqual(run());
  });
  it('never repeats the same stem, side and ratio back to back', () => {
    const rng = createRng(6);
    let prev: CompressionRound | null = null;
    for (let i = 0; i < 1000; i++) {
      const r: CompressionRound = generateCompressionRound(
        rng,
        4,
        'detect',
        prev,
        stems,
      );
      if (prev)
        expect(
          r.stem.key === prev.stem.key &&
            r.compressedIsA === prev.compressedIsA &&
            r.params.ratio === prev.params.ratio,
        ).toBe(false);
      prev = r;
    }
  });
  it('ratio mode picks one of the level choices, uniformly, without repeating', () => {
    for (const level of [0, 2, 4]) {
      const choices = ratioChoices(level);
      expect(choices.length).toBeGreaterThanOrEqual(3);
      const rng = createRng(30 + level);
      const counts = new Map<number, number>();
      let prev: CompressionRound | null = null;
      const N = 5000;
      for (let i = 0; i < N; i++) {
        const r: CompressionRound = generateCompressionRound(
          rng,
          level,
          'ratio',
          prev,
          stems,
        );
        expect(r.ratioChoices).toEqual(choices);
        expect(choices).toContain(r.params.ratio);
        if (prev) expect(r.params.ratio).not.toBe(prev.params.ratio);
        counts.set(r.params.ratio, (counts.get(r.params.ratio) ?? 0) + 1);
        prev = r;
      }
      for (const c of counts.values())
        expect(Math.abs(c - N / choices.length)).toBeLessThan(
          (N / choices.length) * 0.15,
        );
    }
  });
});

describe('answers', () => {
  const rng = createRng(77);
  const band = generateBandRound(rng, 1, null, stems);
  const det = generateCompressionRound(rng, 1, 'detect', null, stems);
  const rat = generateCompressionRound(rng, 1, 'ratio', null, stems);

  it('band: the target index is the only correct answer', () => {
    expect(correctAnswer(band)).toBe(band.targetIndex);
    for (let i = 0; i < band.centres.length; i++)
      expect(checkAnswer(band, i)).toBe(i === band.targetIndex);
    expect(checkAnswer(band, 'A')).toBe(false);
  });
  it('detect: the side holding the compressed copy is correct', () => {
    expect(correctAnswer(det)).toBe(det.compressedIsA ? 'A' : 'B');
    expect(checkAnswer(det, det.compressedIsA ? 'A' : 'B')).toBe(true);
    expect(checkAnswer(det, det.compressedIsA ? 'B' : 'A')).toBe(false);
    expect(checkAnswer(det, 0)).toBe(false);
  });
  it('ratio: the ratio value is correct', () => {
    expect(correctAnswer(rat)).toBe(rat.params.ratio);
    expect(checkAnswer(rat, rat.params.ratio)).toBe(true);
    const other = rat.ratioChoices!.find((x) => x !== rat.params.ratio)!;
    expect(checkAnswer(rat, other)).toBe(false);
  });
  it('maps number keys to answers (1-9 then 0 for the tenth)', () => {
    const ten = generateBandRound(createRng(1), 4, null, stems);
    expect(answerFromKey(ten, '1')).toBe(0);
    expect(answerFromKey(ten, '9')).toBe(8);
    expect(answerFromKey(ten, '0')).toBe(9);
    expect(answerFromKey(band, '9')).toBeNull();
    expect(answerFromKey(band, 'x')).toBeNull();
    expect(answerFromKey(det, '1')).toBe('A');
    expect(answerFromKey(det, '2')).toBe('B');
    expect(answerFromKey(det, '3')).toBeNull();
    expect(answerFromKey(rat, '1')).toBe(rat.ratioChoices![0]);
    expect(keyForAnswer(ten, 9)).toBe('0');
    expect(keyForAnswer(det, 'B')).toBe('2');
  });
});

describe('scoring', () => {
  it('awards more for harder levels and builds a streak bonus', () => {
    expect(roundPoints(0, 0)).toBeLessThan(roundPoints(3, 0));
    expect(roundPoints(0, 3)).toBeGreaterThan(roundPoints(0, 0));
    expect(roundPoints(0, 100)).toBe(roundPoints(0, 5)); // capped
  });
  it('tracks streak, best streak, rounds and correct', () => {
    let s = initialScore();
    s = applyResult(s, true, 0);
    s = applyResult(s, true, 0);
    s = applyResult(s, true, 0);
    expect(s).toMatchObject({
      streak: 3,
      bestStreak: 3,
      rounds: 3,
      correct: 3,
    });
    const before = s.points;
    s = applyResult(s, false, 0);
    expect(s).toMatchObject({
      streak: 0,
      bestStreak: 3,
      rounds: 4,
      correct: 3,
    });
    expect(s.points).toBe(before);
    s = applyResult(s, true, 0);
    expect(s.streak).toBe(1);
    expect(s.bestStreak).toBe(3);
  });
  it('does not mutate the previous state', () => {
    const s = initialScore();
    applyResult(s, true, 2);
    expect(s).toEqual(initialScore());
  });
});

describe('adaptive difficulty', () => {
  it('steps up after K correct in a row and resets the run', () => {
    let a = initialAdaptive();
    for (let i = 0; i < STEP_UP_AFTER - 1; i++) {
      a = stepAdaptive(a, true, 4);
      expect(a.level).toBe(0);
    }
    a = stepAdaptive(a, true, 4);
    expect(a).toEqual({ level: 1, run: 0 });
  });
  it('steps down after a miss and never below 0', () => {
    let a = { level: 2, run: 2 };
    a = stepAdaptive(a, false, 4);
    expect(a).toEqual({ level: 1, run: 0 });
    a = stepAdaptive(a, false, 4);
    a = stepAdaptive(a, false, 4);
    expect(a.level).toBe(0);
  });
  it('is capped at the top level', () => {
    let a = { level: 4, run: 0 };
    for (let i = 0; i < 10; i++) a = stepAdaptive(a, true, 4);
    expect(a.level).toBe(4);
  });
  it('honours a custom K', () => {
    const a = stepAdaptive({ level: 0, run: 1 }, true, 4, 2);
    expect(a.level).toBe(1);
  });
});
