import { describe, expect, it } from 'vitest';
import { gainComputerDb } from '../../audio/compressor-core';
import { DEMO_CONFIGS, TYPE_PROFILES } from './demos';
import {
  DEFAULT_SETTINGS,
  STEMS,
  applySettings,
  blockLevels,
  changedParams,
  describeSettings,
  formatRatio,
  levelSpreadDb,
  parseSourceId,
  simulateDetection,
  simulateEnvelope,
  sourceId,
  staticOutputDb,
  staticReductionDb,
} from './model';

const base = { ...DEFAULT_SETTINGS };

describe('settings', () => {
  it('treats ratios at the top of the knob as infinity and clamps the rest', () => {
    expect(applySettings(base, { ratio: 50 }).ratio).toBe(Infinity);
    expect(applySettings(base, { ratio: 0.5 }).ratio).toBe(1);
    expect(applySettings(base, { lookaheadMs: 99 }).lookaheadMs).toBe(20);
    expect(applySettings(base, { mix: -1 }).mix).toBe(0);
    expect(applySettings(base, { thresholdDb: NaN }).thresholdDb).toBe(-24);
    expect(applySettings(base, { matching: false }).matching).toBe(false);
  });

  it('changedParams lists only compressor parameters that changed', () => {
    const next = applySettings(base, { ratio: 8, mix: 0.5, lookaheadMs: 5 });
    expect(changedParams(base, next)).toEqual({ ratio: 8 });
  });

  it('formats ratios and describes fixed settings without the revealed ones', () => {
    expect(formatRatio(4)).toBe('4.0:1');
    expect(formatRatio(20)).toBe('20:1');
    expect(formatRatio(Infinity)).toBe('∞:1');
    const line = describeSettings(base, ['thresholdDb']);
    expect(line).not.toMatch(/threshold/);
    expect(line).toMatch(/ratio 4\.0:1/);
  });
});

describe('sources (song rule)', () => {
  it('round-trips a main + key source and refuses keys from the other song', () => {
    expect(parseSourceId('bass_140+kick_140')).toEqual({
      stem: 'bass_140',
      keyStem: 'kick_140',
    });
    expect(sourceId({ stem: 'bass_140', keyStem: 'kick_140' })).toBe(
      'bass_140+kick_140',
    );
    expect(() => parseSourceId('vocals_lead_150_dry+kick_140')).toThrow(
      /different songs/,
    );
    expect(() => parseSourceId('nope')).toThrow(/Unknown stem/);
  });

  it('every demo config uses known stems, valid sources and same-song keys', () => {
    for (const [id, c] of Object.entries(DEMO_CONFIGS)) {
      expect(STEMS[c.stem], id).toBeDefined();
      if (c.keyStem) expect(STEMS[c.keyStem].song, id).toBe(STEMS[c.stem].song);
      for (const s of c.sources ?? [])
        expect(() => parseSourceId(s), `${id}: ${s}`).not.toThrow();
      for (const p of c.presets) {
        const s = applySettings(applySettings(base, c.initial), p.settings);
        for (const v of Object.values(s))
          if (typeof v === 'number')
            expect(Number.isNaN(v), `${id}/${p.id}`).toBe(false);
      }
    }
  });

  it('uses Song A for the ducking demo (kick keys the bass)', () => {
    const c = DEMO_CONFIGS.sidechain;
    expect([c.stem, c.keyStem]).toEqual(['bass_140', 'kick_140']);
  });
});

describe('static curve', () => {
  it('matches the worked example: T −24, 4:1, hit at −12 → −21 out, 9 dB reduction', () => {
    const s = applySettings(base, { thresholdDb: -24, ratio: 4, kneeDb: 0 });
    expect(staticOutputDb(-12, s)).toBeCloseTo(-21, 10);
    expect(staticReductionDb(-12, s)).toBeCloseTo(9, 10);
    expect(staticReductionDb(-40, s)).toBe(0);
  });

  it('adds makeup on top of the gain computer', () => {
    const s = applySettings(base, { makeupDb: 6 });
    expect(staticOutputDb(-10, s)).toBeCloseTo(
      gainComputerDb(-10, -24, 4, 6) + 6,
      10,
    );
  });

  it('soft knee at the threshold gives (1 − 1/R)·W/8, as the lesson states', () => {
    const s = applySettings(base, { thresholdDb: -30, ratio: 6, kneeDb: 12 });
    expect(staticReductionDb(-30, s)).toBeCloseTo(1.25, 10);
  });
});

describe('simulations', () => {
  it('envelope: after one attack time constant the reduction covers 1 − 1/e of the step', () => {
    const s = applySettings(base, {
      thresholdDb: -30,
      ratio: 4,
      kneeDb: 0,
      attackMs: 20,
      releaseMs: 100,
    });
    const sim = simulateEnvelope(s, { rate: 8000 });
    const target = staticReductionDb(-10, s); // burst = threshold + 20
    const i = sim.tMs.findIndex((t) => t >= sim.burstStartMs + 20);
    expect(-sim.grDb[i] / target).toBeCloseTo(1 - Math.exp(-1), 2);
    const j = sim.tMs.findIndex((t) => t >= sim.burstEndMs + 100);
    const atEnd = -sim.grDb[sim.tMs.findIndex((t) => t >= sim.burstEndMs) - 1];
    expect(-sim.grDb[j] / atEnd).toBeCloseTo(Math.exp(-1), 2);
  });

  it('detection: the peak detector reacts far more to the click than RMS does', () => {
    const s = applySettings(base, {
      thresholdDb: -28,
      ratio: 4,
      kneeDb: 0,
      attackMs: 0.5,
      releaseMs: 100,
      rmsMs: 20,
    });
    const sim = simulateDetection(s);
    const window = sim.tMs
      .map((t, i) => (t >= 20 && t < 26 ? i : -1))
      .filter((i) => i >= 0);
    const deepest = (arr: number[]) => Math.min(...window.map((i) => arr[i]));
    expect(deepest(sim.peakGrDb)).toBeLessThan(deepest(sim.rmsGrDb) - 6);
  });

  it('blockLevels: a full-scale sine has RMS 3.01 dB below its peak', () => {
    const n = 44100;
    const buf = Float32Array.from({ length: n }, (_, i) =>
      Math.sin((2 * Math.PI * 441 * i) / n),
    );
    const l = blockLevels(buf);
    expect(l.peakDb).toBeCloseTo(0, 3);
    expect(l.rmsDb).toBeCloseTo(-3.0103, 2);
    expect(blockLevels(new Float32Array(8)).peakDb).toBe(-120);
  });

  it('levelSpreadDb: 95th minus 10th percentile, floored', () => {
    const v = Array.from({ length: 101 }, (_, i) => -i * 0.5); // 0 .. −50
    expect(levelSpreadDb(v)).toBeCloseTo(-2.5 - -45, 6);
    expect(levelSpreadDb([-200, -200, 0])).toBe(60);
    expect(levelSpreadDb([])).toBe(0);
  });

  it('type profiles get faster from vari-mu to FET', () => {
    const attack = Object.fromEntries(
      TYPE_PROFILES.map((p) => [p.id, p.settings.attackMs]),
    );
    expect(attack.fet!).toBeLessThan(attack.vca!);
    expect(attack.vca!).toBeLessThan(attack.opto!);
    expect(attack.opto!).toBeLessThan(attack['vari-mu']!);
  });
});
