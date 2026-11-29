import { describe, expect, it } from 'vitest';
import { sanitizeBassChain } from '../../audio/bass-chain-core';
import {
  DEMO_CONFIGS,
  type DemoId,
  demoPresets,
  initialSettings,
} from './demos';
import {
  ALL_PRESETS,
  BLOCK_IDS,
  CONTROLS,
  PRESETS,
  NATURAL,
  applySettings,
  bypassPatch,
  controlsFor,
  formatVowel,
  isBypassed,
  makeSettings,
  presetById,
  sanitizeSub,
} from './model';
import { lfoRateHz } from './riff';

describe('growl builder settings', () => {
  it('the chain LFO rate always follows the synced division', () => {
    const s = PRESETS.walkTalk.settings;
    expect(s.lfo).toBe('1/4');
    expect(s.chain.formant.lfoRateHz).toBeCloseTo(lfoRateHz('1/4'), 12);
    const t = applySettings(s, { lfo: '1/8T' });
    expect(t.chain.formant.lfoRateHz).toBeCloseTo(lfoRateHz('1/8T'), 12);
    // other formant changes keep the synced rate
    const u = applySettings(t, { chain: { formant: { vowel: 1 } } });
    expect(u.chain.formant.lfoRateHz).toBeCloseTo(lfoRateHz('1/8T'), 12);
    expect(applySettings(u, { lfo: 'off' }).chain.formant.lfoRateHz).toBe(0);
  });

  it('bypass is per block, including the sub split', () => {
    let s = PRESETS.walkSine.settings;
    for (const id of BLOCK_IDS) {
      s = applySettings(s, bypassPatch(id, false));
      expect(isBypassed(s, id), id).toBe(false);
      s = applySettings(s, bypassPatch(id, true));
      expect(isBypassed(s, id), id).toBe(true);
    }
  });

  it('the sub split sanitises its crossover and level', () => {
    expect(sanitizeSub({ crossoverHz: 5, subLevelDb: 9 })).toEqual({
      bypass: true,
      crossoverHz: 50,
      subLevelDb: 0,
    });
    expect(sanitizeSub({ crossoverHz: NaN }).crossoverHz).toBe(120);
  });

  it('every control reads the value its patch writes', () => {
    const s = makeSettings({ chain: PRESETS.walkTalk.settings.chain });
    for (const c of CONTROLS) {
      const v = c.min + (c.max - c.min) * 0.37;
      const t = applySettings(s, c.patch(v, s));
      const want = c.step >= 1 ? Math.round(v) : v;
      expect(c.get(t), c.key).toBeCloseTo(want, c.key === 'fm.ratio' ? 2 : 6);
    }
  });

  it('every block has 1 to 7 main controls', () => {
    for (const id of BLOCK_IDS) {
      const n = controlsFor(id).length;
      expect(n, id).toBeGreaterThanOrEqual(1);
      expect(n, id).toBeLessThanOrEqual(7);
    }
  });

  it('formats vowel positions', () => {
    expect(formatVowel(0)).toBe('a');
    expect(formatVowel(4)).toBe('u');
    expect(formatVowel(3.4)).toBe('o→u 40%');
    expect(formatVowel(1.999)).toBe('i');
  });
});

describe('growl builder presets', () => {
  it('are already sanitised and have unique ids', () => {
    const ids = ALL_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of ALL_PRESETS)
      expect(sanitizeBassChain(p.settings.chain), p.id).toEqual(
        p.settings.chain,
      );
  });

  it('walk from a sine to a talking growl, adding one block per step', () => {
    const walk = [
      PRESETS.walkSine,
      PRESETS.walkFm,
      PRESETS.walkDrive,
      PRESETS.walkVowel,
      PRESETS.walkTalk,
    ].map((p) => p.settings);
    const on = (s: (typeof walk)[0]) =>
      BLOCK_IDS.filter((id) => !isBypassed(s, id));
    expect(on(walk[0])).toEqual([]);
    expect(on(walk[1])).toEqual(['fm']);
    expect(on(walk[2])).toEqual(['fm', 'distortion', 'filter']);
    expect(on(walk[3])).toEqual(['fm', 'distortion', 'formant', 'filter']);
    expect(on(walk[4])).toEqual(on(walk[3]));
    expect(walk[3].chain.formant.lfoDepth).toBe(0);
    expect(walk[4].chain.formant.lfoDepth).toBeGreaterThan(0);
    expect(walk[4].lfo).toBe('1/4');
  });

  it('blocks a preset does not use have natural, audible settings', () => {
    for (const p of ALL_PRESETS) {
      const c = p.settings.chain;
      if (c.bypass.distortion && p.id !== 'walk-fm')
        expect(c.distortion.driveDb, p.id).toBe(NATURAL.distortion.driveDb);
      if (c.bypass.formant && !['walk-fm', 'walk-drive'].includes(p.id))
        expect(c.formant.mix, p.id).toBe(1);
      if (c.bypass.comb) expect(c.comb.mix, p.id).toBe(NATURAL.comb.mix);
    }
  });

  it('presets compare nothing by default (each demo chooses its block)', () => {
    for (const p of ALL_PRESETS) expect(p.settings.compare, p.id).toBeNull();
    const s = applySettings(PRESETS.walkSine.settings, { compare: 'comb' });
    expect(s.compare).toBe('comb');
    expect(applySettings(s, { compare: null }).compare).toBeNull();
    expect(applySettings(s, {}).compare).toBe('comb');
  });

  it('every demo starts on one of its own presets and compares a block it opens', () => {
    for (const id of Object.keys(DEMO_CONFIGS) as DemoId[]) {
      const cfg = DEMO_CONFIGS[id];
      expect(demoPresets(id).map((p) => p.id)).toContain(cfg.initial);
      expect(initialSettings(id)).toBe(presetById(cfg.initial)!.settings);
      expect(cfg.focus as readonly string[]).toContain(cfg.compare);
    }
  });

  it('each section preset switches on the block it is about', () => {
    for (const p of demoPresets('fm').filter((x) => x.id !== 'walk-sine'))
      expect(isBypassed(p.settings, 'fm'), p.id).toBe(false);
    for (const p of demoPresets('distortion'))
      expect(isBypassed(p.settings, 'distortion'), p.id).toBe(false);
    for (const p of demoPresets('formant'))
      expect(isBypassed(p.settings, 'formant'), p.id).toBe(false);
    for (const p of demoPresets('comb'))
      expect(isBypassed(p.settings, 'comb'), p.id).toBe(false);
    for (const p of demoPresets('wobble')) {
      expect(isBypassed(p.settings, 'formant'), p.id).toBe(false);
      expect(p.settings.lfo, p.id).not.toBe('off');
    }
    expect(isBypassed(PRESETS.subFull.settings, 'sub')).toBe(true);
    expect(isBypassed(PRESETS.subSplit.settings, 'sub')).toBe(false);
  });

  it('the wobble demo offers 1/4, 1/8, 1/16 and their triplets', () => {
    expect(
      demoPresets('wobble')
        .map((p) => p.settings.lfo)
        .sort(),
    ).toEqual(['1/16', '1/16T', '1/4', '1/4T', '1/8', '1/8T'].sort());
  });
});
