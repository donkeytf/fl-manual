import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { combinedResponseDb, webAudioCoefficients } from '../../audio/eq-core';
import { DEFAULT_ORDER, STAGE_IDS, moveStage } from './chain-plan';
import { DEMO_CONFIGS, type DemoId, initialSettings } from './demos';
import {
  BACKING_STEM,
  DEFAULT_PARAMS,
  NUMERIC_CONTROLS,
  type NumericControlKey,
  STAGE_INFO,
  VOCAL_STEM,
  applySettings,
  biquadSettings,
  bypassAfter,
  changesSound,
  cleanupBands,
  controlValue,
  defaultSettings,
  describeOrder,
  diffSettings,
  formatControl,
  lessonStemIds,
  presetSettings,
  stageControls,
  toneBands,
  widestReadout,
} from './model';

const root = resolve(__dirname, '../../..');
const manifest = JSON.parse(
  readFileSync(resolve(root, 'public/audio/manifest.json'), 'utf8'),
) as { stems: { id: string; song: string; bpm: number; dryWet: string }[] };

describe('stems (song rule)', () => {
  it('plays only Song B: the dry lead vocal, plus optionally the Song B kick', () => {
    expect(lessonStemIds(false)).toEqual([VOCAL_STEM]);
    expect(lessonStemIds(true)).toEqual([VOCAL_STEM, BACKING_STEM]);
    for (const id of lessonStemIds(true)) {
      const s = manifest.stems.find((x) => x.id === id);
      expect(s, id).toBeDefined();
      expect(s!.song).toBe('B');
      expect(s!.bpm).toBe(150);
    }
    expect(manifest.stems.find((s) => s.id === VOCAL_STEM)!.dryWet).toBe('dry');
  });
});

describe('settings', () => {
  it('defaults sit inside every control range', () => {
    const s = defaultSettings();
    for (const k of Object.keys(NUMERIC_CONTROLS) as NumericControlKey[]) {
      const c = NUMERIC_CONTROLS[k];
      const v = controlValue(s, k);
      expect(v, k).toBeGreaterThanOrEqual(c.min);
      expect(v, k).toBeLessThanOrEqual(c.max);
    }
    expect(s.order).toEqual([...DEFAULT_ORDER]);
    expect(s.matching).toBe(true);
    expect(s.backing).toBe(false);
  });

  it('every stage has a name, a "what" line, a "listen for" line and 1 to 3 controls', () => {
    for (const id of STAGE_IDS) {
      expect(STAGE_INFO[id].name).not.toBe('');
      expect(STAGE_INFO[id].what).not.toBe('');
      expect(STAGE_INFO[id].listenFor).not.toBe('');
      const n = stageControls(id).length;
      expect(n, id).toBeGreaterThanOrEqual(1);
      expect(n, id).toBeLessThanOrEqual(3);
    }
  });

  it('applySettings clamps numbers, ignores NaN and invalid orders, and never mutates the base', () => {
    const base = defaultSettings();
    const snapshot = structuredClone(base);
    const next = applySettings(base, {
      params: {
        compressor: { ratio: 1000, thresholdDb: Number.NaN },
        saturation: { driveDb: -5 },
      },
      order: ['tone', 'tone', 'tone', 'tone', 'tone'],
    });
    expect(next.params.compressor.ratio).toBe(20);
    expect(next.params.compressor.thresholdDb).toBe(
      DEFAULT_PARAMS.compressor.thresholdDb,
    );
    expect(next.params.saturation.driveDb).toBe(0);
    expect(next.order).toEqual([...DEFAULT_ORDER]);
    expect(base).toEqual(snapshot);
  });

  it('applies booleans, the curve and a valid order', () => {
    const order = moveStage(DEFAULT_ORDER, 'saturation', -2);
    const s = applySettings(defaultSettings(), {
      order,
      bypass: { sends: true },
      params: {
        deesser: { listen: true },
        saturation: { curve: 'asym' },
        sends: { duck: false },
      },
      matching: false,
      backing: true,
    });
    expect(s.order).toEqual(order);
    expect(s.bypass.sends).toBe(true);
    expect(s.params.deesser.listen).toBe(true);
    expect(s.params.saturation.curve).toBe('asym');
    expect(s.params.sends.duck).toBe(false);
    expect(s.matching).toBe(false);
    expect(s.backing).toBe(true);
  });

  it('bypassAfter keeps the stages up to and including one, and bypasses the rest', () => {
    expect(bypassAfter('deesser')).toEqual({
      cleanup: false,
      compressor: false,
      deesser: false,
      saturation: true,
      tone: true,
      sends: true,
    });
  });

  it('describes the order with arrows', () => {
    expect(describeOrder(DEFAULT_ORDER)).toBe(
      'Clean-up EQ → Compressor → De-esser → Saturation → Tone EQ',
    );
  });

  it('formats readouts, and the widest readout is at least as long as any value', () => {
    expect(formatControl('compressor.ratio', 4)).toBe('4:1');
    expect(formatControl('deesser.frequencyHz', 5000)).toBe('5 kHz');
    for (const k of Object.keys(NUMERIC_CONTROLS) as NumericControlKey[]) {
      const c = NUMERIC_CONTROLS[k];
      const w = widestReadout(k).length;
      for (let v = c.min; v <= c.max; v += (c.max - c.min) / 40)
        expect(formatControl(k, v).length, k).toBeLessThanOrEqual(w);
    }
  });
});

describe('diff', () => {
  it('reports exactly what changed', () => {
    const a = defaultSettings();
    const b = applySettings(a, {
      params: { tone: { airDb: 6 }, deesser: { listen: true } },
      bypass: { saturation: true },
      order: moveStage(a.order, 'tone', -1),
    });
    const d = diffSettings(a, b);
    expect(d.params).toEqual(['deesser', 'tone']);
    expect(d.bypass).toEqual(['saturation']);
    expect(d.order).toBe(true);
    expect(d.matching).toBe(false);
    expect(d.backing).toBe(false);
    expect(changesSound(d)).toBe(true);
  });

  it('a matching or backing change alone does not change the sound of B', () => {
    const a = defaultSettings();
    const d = diffSettings(
      a,
      applySettings(a, { matching: false, backing: true }),
    );
    expect(d.matching && d.backing).toBe(true);
    expect(changesSound(d)).toBe(false);
    expect(changesSound(diffSettings(a, a))).toBe(false);
  });
});

describe('EQ stages', () => {
  it('clean-up: a 24 dB/oct Butterworth high-pass (two biquads, Q in dB on the node) and one bell', () => {
    const s = biquadSettings(cleanupBands(DEFAULT_PARAMS.cleanup));
    expect(s.map((x) => x.type)).toEqual(['highpass', 'highpass', 'peaking']);
    // Butterworth 4th order: Q = 0.5412 and 1.3066, written to the node in dB
    expect(s[0].Q).toBeCloseTo(20 * Math.log10(0.541196), 3);
    expect(s[1].Q).toBeCloseTo(20 * Math.log10(1.306563), 3);
    expect(s[2]).toMatchObject({ frequency: 300, gain: -3 });
  });

  it('clean-up high-pass is −3 dB at its corner and 24 dB/oct below', () => {
    const bands = cleanupBands({ highpassHz: 100, mudHz: 300, mudDb: 0 });
    const [at, octBelow, twoOct] = combinedResponseDb(
      bands,
      [100, 50, 25],
      44100,
    );
    expect(at).toBeCloseTo(-3.01, 1);
    expect(twoOct - octBelow).toBeCloseTo(-24, 0);
  });

  it('tone EQ: low shelf, presence bell, high shelf; flat when every gain is 0', () => {
    const bands = toneBands({ warmthDb: 0, presenceDb: 0, airDb: 0 });
    expect(biquadSettings(bands).map((x) => x.type)).toEqual([
      'lowshelf',
      'peaking',
      'highshelf',
    ]);
    const r = combinedResponseDb(
      bands,
      [50, 250, 1000, 3000, 10000, 16000],
      44100,
    );
    for (const v of r) expect(Math.abs(v)).toBeLessThan(1e-9);
  });

  it('tone EQ boosts land where the labels say (bell exact at 3 kHz, shelves half at the corner)', () => {
    const bands = toneBands({ warmthDb: 6, presenceDb: 6, airDb: 6 });
    const settings = biquadSettings(bands);
    const at = (i: number, f: number) => {
      const c = webAudioCoefficients(settings[i], 44100);
      const w = (2 * Math.PI * f) / 44100;
      const re = (b0: number, b1: number, b2: number) => [
        b0 + b1 * Math.cos(w) + b2 * Math.cos(2 * w),
        -(b1 * Math.sin(w) + b2 * Math.sin(2 * w)),
      ];
      const [nr, ni] = re(c.b0, c.b1, c.b2);
      const [dr, di] = re(1, c.a1, c.a2);
      return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
    };
    expect(at(1, 3000)).toBeCloseTo(6, 6);
    expect(at(0, 250)).toBeCloseTo(3, 1);
    expect(at(2, 10000)).toBeCloseTo(3, 1);
  });
});

describe('demo configurations', () => {
  const ids = Object.keys(DEMO_CONFIGS) as DemoId[];

  it('every stage section opens its own panel and bypasses the stages after it', () => {
    const sections: [DemoId, string][] = [
      ['cleanup', 'cleanup'],
      ['compression', 'compressor'],
      ['deesser', 'deesser'],
      ['saturation', 'saturation'],
      ['tone', 'tone'],
      ['sends', 'sends'],
    ];
    for (const [demo, stage] of sections) {
      expect(DEMO_CONFIGS[demo].focus, demo).toEqual([stage]);
      const s = initialSettings(demo);
      expect(s.bypass[stage as keyof typeof s.bypass], demo).toBe(false);
    }
  });

  it('the order demo and the playground can reorder; every demo has presets with a listen-for note', () => {
    expect(DEMO_CONFIGS.order.reorder).toBe(true);
    expect(DEMO_CONFIGS.playground.reorder).toBe(true);
    for (const id of ids) {
      expect(DEMO_CONFIGS[id].presets.length, id).toBeGreaterThan(0);
      for (const p of DEMO_CONFIGS[id].presets)
        expect(p.listenFor.length, `${id}/${p.id}`).toBeGreaterThan(20);
    }
  });

  it('each pair of order presets differs only in the order', () => {
    const presets = DEMO_CONFIGS.order.presets;
    const groups = new Map<string, typeof presets>();
    for (const p of presets) {
      expect(p.kind).toBe('order');
      groups.set(p.group!, [...(groups.get(p.group!) ?? []), p]);
    }
    expect(groups.size).toBeGreaterThanOrEqual(3);
    const init = initialSettings('order');
    for (const [g, pair] of groups) {
      expect(pair, g).toHaveLength(2);
      const [a, b] = pair.map((p) => presetSettings(init, p));
      const d = diffSettings(a, b);
      expect(d.order, g).toBe(true);
      expect(d.params, g).toEqual([]);
      expect(d.bypass, g).toEqual([]);
    }
  });

  it('includes the two order examples from the brief: saturation vs de-esser, compressor vs EQ boost', () => {
    const groups = DEMO_CONFIGS.order.presets.map((p) => p.group);
    expect(groups).toContain('Saturation and de-esser');
    expect(groups).toContain('EQ boost and compressor');
  });
});
