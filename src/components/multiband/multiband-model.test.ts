// Pure model of the multiband lesson: the Song A guard, settings patches and clamping,
// the settings diff the session applies, matching pause on solo/mute, fixed-width text
// sizers and the band-response maths (the sum of the bands is flat).
import { describe, expect, it } from 'vitest';
import { MIN_CROSSOVER_RATIO } from '../../audio/bands-core';
import { DEMO_CONFIGS, soloOnly } from './demos';
import {
  CROSSOVER_RANGES,
  MATCH_PAUSED_TEXT,
  MB_BADGE_SIZERS,
  SOURCE_IDS,
  applyPatch,
  bandCurveDb,
  bandCurves,
  bandRangeSizers,
  bandRangeText,
  defaultSettings,
  describeFixed,
  diffSettings,
  effectiveMatching,
  formatHz,
  mbMatchBadge,
  moveCrossover,
  sourceStems,
  summedCurveDb,
  toParams,
} from './model';

describe('sources (Song A only)', () => {
  it('every source is made of Song A stems', () => {
    for (const id of SOURCE_IDS)
      for (const s of sourceStems(id)) expect(s).toMatch(/_140/);
    expect(sourceStems('mix')).toEqual([
      'drums_140',
      'bass_140',
      'synths_140_wet',
    ]);
  });

  it('refuses a stem the manifest says is from Song B', () => {
    expect(() =>
      sourceStems('mix', (id) => (id === 'bass_140' ? 'B' : 'A')),
    ).toThrow(/Song A and Song B never play together/);
    expect(() => sourceStems('nope' as never)).toThrow(/Unknown source/);
  });
});

describe('applyPatch', () => {
  it('clamps compressor values and treats ratios >= 50 as infinity', () => {
    const s = applyPatch(defaultSettings(), {
      bands: [{ thresholdDb: -500, ratio: 60 }, { makeupDb: 99 }, {}],
    });
    expect(s.bands[0].thresholdDb).toBe(-100);
    expect(s.bands[0].ratio).toBe(Infinity);
    expect(s.bands[1].makeupDb).toBe(40);
    expect(s.bands[2]).toEqual(defaultSettings().bands[2]);
  });

  it('everywhere sets every band and the single compressor; bands override', () => {
    const s = applyPatch(defaultSettings(), {
      everywhere: { ratio: 8 },
      bands: [{}, { ratio: 2 }, {}],
    });
    expect(s.bands.map((b) => b.ratio)).toEqual([8, 2, 8]);
    expect(s.single.ratio).toBe(8);
  });

  it('keeps crossovers in range and at least 1/6 octave apart', () => {
    const base = defaultSettings();
    expect(moveCrossover(base.crossovers, 0, 5)).toEqual([
      CROSSOVER_RANGES[0].min,
      2500,
    ]);
    expect(moveCrossover(base.crossovers, 1, 99999)[1]).toBe(
      CROSSOVER_RANGES[1].max,
    );
    const close = moveCrossover([900, 1000], 0, 1000);
    expect(close[1] / close[0]).toBeCloseTo(MIN_CROSSOVER_RATIO, 9);
    expect(moveCrossover([150, 2500], 0, NaN)).toEqual([150, 2500]);
    // a pair given in one patch is applied in an order that keeps it valid
    const s = applyPatch(applyPatch(base, { crossovers: [60, 800] }), {
      crossovers: [900, 5000],
    });
    expect(s.crossovers).toEqual([900, 5000]);
  });
});

describe('effective matching and the badge', () => {
  it('pauses matching while a band is soloed or muted (multi mode only)', () => {
    const s = defaultSettings();
    expect(effectiveMatching(s)).toBe(true);
    const solo = applyPatch(s, { bands: soloOnly(1) });
    expect(effectiveMatching(solo)).toBe(false);
    expect(effectiveMatching(applyPatch(solo, { mode: 'single' }))).toBe(true);
    expect(effectiveMatching(applyPatch(s, { matching: false }))).toBe(false);
  });

  it('shows the paused text, which is one of the badge sizers', () => {
    const solo = applyPatch(defaultSettings(), { bands: soloOnly(0) });
    const b = mbMatchBadge({ running: true, settings: solo, match: null });
    expect(b).toEqual({ state: 'off', text: MATCH_PAUSED_TEXT });
    expect(MB_BADGE_SIZERS).toContain(MATCH_PAUSED_TEXT);
    const normal = mbMatchBadge({
      running: true,
      settings: defaultSettings(),
      match: {
        enabled: true,
        matched: true,
        measuring: false,
        gainDb: -3,
        targetDb: -3,
      },
    });
    expect(normal.state).toBe('matched');
    expect(MB_BADGE_SIZERS).toContain('Matched: B −24.0 dB');
  });
});

describe('diffSettings', () => {
  const base = defaultSettings();

  it('reports only what changed, with full band updates per band', () => {
    const next = applyPatch(base, {
      bands: [{}, { ratio: 6 }, {}],
      crossovers: [undefined, 4000],
    });
    const d = diffSettings(base, next);
    expect(d.bands).toEqual([{}, { ratio: 6 }, {}]);
    expect(d.crossovers).toEqual([{ index: 1, hz: 4000 }]);
    expect(d.single).toEqual({});
    expect(d.mode).toBeUndefined();
    expect(d.matching).toBeUndefined();
    expect(d.remeasure).toBe(true);
  });

  it('remeasures only for changes to the path you hear', () => {
    const single = applyPatch(base, { mode: 'single' });
    expect(diffSettings(base, single).remeasure).toBe(true);
    expect(diffSettings(base, single).mode).toBe('single');
    // band edits in single mode are not heard
    const bandEdit = applyPatch(single, { bands: [{ ratio: 9 }, {}, {}] });
    expect(diffSettings(single, bandEdit).remeasure).toBe(false);
    const singleEdit = applyPatch(single, { single: { ratio: 9 } });
    expect(diffSettings(single, singleEdit).remeasure).toBe(true);
    expect(
      diffSettings(base, applyPatch(base, { single: { ratio: 9 } })).remeasure,
    ).toBe(false);
    expect(diffSettings(base, base).remeasure).toBe(false);
  });

  it('solo and mute changes flip effective matching', () => {
    const solo = applyPatch(base, { bands: soloOnly(2) });
    const d = diffSettings(base, solo);
    expect(d.solo).toEqual([{ band: 2, on: true }]);
    expect(d.matching).toBe(false);
    const back = diffSettings(solo, applyPatch(solo, { bands: soloOnly(-1) }));
    expect(back.solo).toEqual([{ band: 2, on: false }]);
    expect(back.matching).toBe(true);
    const mute = diffSettings(
      base,
      applyPatch(base, { bands: [{ muted: true }, {}, {}] }),
    );
    expect(mute.mute).toEqual([{ band: 0, on: true }]);
  });
});

describe('worklet parameters', () => {
  it('fixes knee, detection and sidechain', () => {
    const p = toParams(defaultSettings().bands[0]);
    expect(p).toMatchObject({
      kneeDb: 6,
      detection: 'peak',
      sidechain: false,
      ratio: 3,
    });
  });
});

describe('fixed-width text', () => {
  it('band range texts never exceed their sizers (tabular digits)', () => {
    const lo = CROSSOVER_RANGES[0];
    const hi = CROSSOVER_RANGES[1];
    for (let k = 0; k < 3; k++) {
      const widest = Math.max(...bandRangeSizers(k).map((s) => s.length));
      for (const c0 of [lo.min, 99, 100, 999, lo.max])
        for (const c1 of [hi.min, 999, 1000, 9999, 10000, hi.max]) {
          const t = bandRangeText(k, [c0, c1]);
          expect(t.length, t).toBeLessThanOrEqual(widest);
        }
    }
  });

  it('formats Hz and kHz', () => {
    expect(formatHz(150)).toBe('150 Hz');
    expect(formatHz(2500)).toBe('2.5 kHz');
    expect(formatHz(12000)).toBe('12.0 kHz');
  });

  it('describes what a demo keeps fixed', () => {
    const s = defaultSettings();
    expect(describeFixed(s, ['thresholdDb', 'ratio'])).toMatch(
      /crossovers 150 Hz and 2\.5 kHz; every band: attack 10 ms, release 120 ms, makeup 0\.0 dB; knee 6\.0 dB/,
    );
    const mixed = applyPatch(s, { bands: [{ ratio: 2 }, {}, {}] });
    expect(describeFixed(mixed, ['crossovers'])).toMatch(
      /^low: .*ratio 2\.0:1/,
    );
  });
});

describe('band response maths', () => {
  const curves = bandCurves([150, 2500]);

  it('the sum of the three bands is flat within ±0.1 dB with no gain change', () => {
    for (const v of summedCurveDb(curves, [0, 0, 0], [1, 1, 1]))
      expect(Math.abs(v)).toBeLessThan(0.1);
  });

  it('a uniform gain moves the flat sum by exactly that gain', () => {
    for (const v of summedCurveDb(curves, [-6, -6, -6], [1, 1, 1]))
      expect(v).toBeCloseTo(-6, 1);
  });

  it('the mid band passes its own range, and a muted band leaves a hole', () => {
    const i = curves.freqs.findIndex((f) => f > 1000 && f < 1300);
    const mid = bandCurveDb(curves, 1, 0)[i];
    expect(mid).toBeGreaterThan(-1);
    const hole = summedCurveDb(curves, [0, 0, 0], [1, 0, 1])[i];
    expect(hole).toBeLessThan(-10);
  });
});

describe('demo configs', () => {
  it('every demo source list includes its default and only Song A sources', () => {
    for (const [id, cfg] of Object.entries(DEMO_CONFIGS)) {
      expect(cfg.sources, id).toContain(cfg.source);
      for (const s of cfg.sources) expect(() => sourceStems(s)).not.toThrow();
      for (const p of cfg.presets)
        if (p.source) expect(SOURCE_IDS, `${id}/${p.id}`).toContain(p.source);
    }
  });

  it('every break-it preset says what you will hear', () => {
    for (const [id, cfg] of Object.entries(DEMO_CONFIGS))
      for (const p of cfg.presets)
        if (p.kind === 'break-it')
          expect(p.listenFor, `${id}/${p.id}`).toMatch(/\S{3,}/);
  });

  it('has the teaching failures as break-it presets', () => {
    const ids = (d: keyof typeof DEMO_CONFIGS) =>
      DEMO_CONFIGS[d].presets
        .filter((p) => p.kind === 'break-it')
        .map((p) => p.id);
    expect(ids('mb-why')).toContain('pump');
    expect(ids('mb-timing')).toEqual(
      expect.arrayContaining(['fast-lows', 'slow-highs']),
    );
    expect(ids('mb-break')).toEqual(
      expect.arrayContaining(['squash', 'split-bass', 'seesaw']),
    );
  });
});
