import { describe, expect, it } from 'vitest';
import { bassChainLatencySamples } from '../../audio/bass-chain-core';
import { renderBassChain } from '../../audio/bass-render';
import { dbToGain } from '../../audio/db';
import { biquadResponse } from '../../audio/eq-core';
import { midiToHz } from '../../audio/synth-core';
import {
  type BadgeState,
  BLOCK_BADGE_SIZERS,
  badgeState,
  blockBadge,
  computeFmTrim,
  estimateSubTrim,
  NO_COMPARE,
  TOTAL_BADGE_SIZERS,
  totalBadge,
} from './match';
import { PRESETS, applySettings, bypassPatch, makeSettings } from './model';
import {
  crossoverCoefficients,
  kWeightedMeanSquare,
  renderGrowl,
} from './render';
import { heldNote } from './riff';

const FS = 44100;
const A1 = midiToHz(33);

describe('renderGrowl', () => {
  it('matches the 14.1 offline render sample for sample (one held note, distortion on, sub off)', () => {
    const s = PRESETS.walkTalk.settings;
    const ours = renderGrowl({
      sampleRate: FS,
      settings: s,
      events: heldNote(A1, 0.5),
      seconds: 0.8,
    });
    const ref = renderBassChain({
      sampleRate: FS,
      chain: s.chain,
      noteHz: A1,
      holdSeconds: 0.5,
      tailSeconds: 0.3,
    });
    let maxErr = 0;
    for (let i = 0; i < ref.output.length; i++)
      maxErr = Math.max(maxErr, Math.abs(ref.output[i] - ours.output[i]));
    expect(maxErr).toBeLessThan(1e-6);
  });

  it('applies the matched-bypass trims to bypassed blocks only', () => {
    const s = PRESETS.walkSine.settings; // every block bypassed
    const plain = renderGrowl({
      sampleRate: FS,
      settings: s,
      events: heldNote(A1, 0.3),
      seconds: 0.3,
    });
    const trimmed = renderGrowl({
      sampleRate: FS,
      settings: s,
      events: heldNote(A1, 0.3),
      seconds: 0.3,
      bypassTrimsDb: { formant: -6, comb: 2 },
      fmTrimDb: 1,
      subTrimDb: -3,
    });
    const g = dbToGain(-6 + 2 + 1 - 3);
    for (let i = 0; i < plain.output.length; i += 97)
      expect(trimmed.output[i]).toBeCloseTo(plain.output[i] * g, 6);
    // an "on" block ignores its trim
    const on = applySettings(s, bypassPatch('formant', false));
    const a = renderGrowl({
      sampleRate: FS,
      settings: on,
      events: heldNote(A1, 0.3),
      seconds: 0.3,
    });
    const b = renderGrowl({
      sampleRate: FS,
      settings: on,
      events: heldNote(A1, 0.3),
      seconds: 0.3,
      bypassTrimsDb: { formant: -12 },
    });
    expect(Array.from(b.output)).toEqual(Array.from(a.output));
  });

  it('the sub split: the growl is high-passed at the crossover and a sine sub at the note fills in below', () => {
    const base = PRESETS.walkSine.settings; // a bare 55 Hz sine
    const split = makeSettings({
      chain: base.chain,
      sub: { bypass: false, crossoverHz: 200, subLevelDb: -12 },
    });
    const r = renderGrowl({
      sampleRate: FS,
      settings: split,
      events: heldNote(A1, 1),
      seconds: 1,
    });
    // the 55 Hz growl is almost gone below a 200 Hz, 24 dB/oct crossover; what is left is the
    // −12 dBFS sine sub, delayed by the chain latency
    const hp = crossoverCoefficients(200, FS);
    const residual = biquadResponse(hp, A1, FS).magnitude ** 2;
    expect(residual).toBeLessThan(0.01);
    let peak = 0;
    for (let i = FS * 0.5; i < FS; i++)
      peak = Math.max(peak, Math.abs(r.output[i]));
    expect(Math.abs(peak - dbToGain(-12))).toBeLessThan(0.01);
    const lat = bassChainLatencySamples(split.chain.oversample);
    expect(Math.abs(r.output[lat - 1])).toBeLessThan(1e-5);
  });

  it('K-weighting: a 1 kHz sine at amplitude 1 has a mean square near 0.5', () => {
    const x = new Float32Array(FS).map((_, i) =>
      Math.sin((2 * Math.PI * 1000 * i) / FS),
    );
    const ms = kWeightedMeanSquare(x, FS, FS / 4);
    expect(10 * Math.log10(ms / 0.5)).toBeGreaterThan(-0.5);
    expect(10 * Math.log10(ms / 0.5)).toBeLessThan(1.5);
  });
});

describe('offline matching (FM source and the sub split estimate)', () => {
  it('a bypassed FM source with index 0 needs no trim (both are the same sine)', () => {
    const s = makeSettings({
      chain: {
        ...PRESETS.walkSine.settings.chain,
        fm: { ...PRESETS.walkSine.settings.chain.fm, index: 0, feedback: 0 },
      },
    });
    expect(Math.abs(computeFmTrim(s).trimDb)).toBeLessThan(0.01);
  });

  it('the trim matches the loudness: FM on equals FM bypassed at the trim', () => {
    const s = PRESETS.fmOdd.settings;
    const t = computeFmTrim(s).trimDb;
    const off = applySettings(s, bypassPatch('fm', true));
    const loud = (x: ReturnType<typeof renderGrowl>) =>
      10 * Math.log10(kWeightedMeanSquare(x.growl, FS, 900, x.growl.length));
    const ev = { sampleRate: FS, events: heldNote(A1, 2), seconds: 1.714 };
    const a = loud(renderGrowl({ ...ev, settings: s }));
    const b = loud(renderGrowl({ ...ev, settings: off, fmTrimDb: t }));
    expect(Math.abs(a - b)).toBeLessThan(0.75);
  });

  it('a louder sine sub needs a bigger sub-split trim', () => {
    const s = (db: number) =>
      makeSettings({
        chain: PRESETS.walkTalk.settings.chain,
        sub: { bypass: true, subLevelDb: db },
      });
    expect(estimateSubTrim(s(-3)).trimDb).toBeGreaterThan(
      estimateSubTrim(s(-20)).trimDb,
    );
  });
});

describe('match badges', () => {
  const info = (
    o: Partial<{
      enabled: boolean;
      matched: boolean;
      measuring: boolean;
      trimDb: number;
    }>,
  ) => ({
    enabled: true,
    matched: false,
    measuring: false,
    trimDb: 0,
    ...o,
  });

  it('maps the stage match state to a badge', () => {
    expect(badgeState(info({ matched: true }), false)).toBe('off');
    expect(badgeState(null, true)).toBe('idle');
    expect(badgeState(info({ enabled: false }), true)).toBe('off');
    expect(badgeState(info({ measuring: true }), true)).toBe('measuring');
    expect(badgeState(info({ matched: true, trimDb: -7.9 }), true)).toBe(
      'matched',
    );
    expect(badgeState(info({ trimDb: 24 }), true)).toBe('limited');
    expect(blockBadge('matched', -7.94)).toBe('Matched −7.9 dB');
    expect(blockBadge('matched', 0.01)).toBe('Matched 0.0 dB');
  });

  it('every badge text fits its sizers (no layout shift)', () => {
    const longest = Math.max(...BLOCK_BADGE_SIZERS.map((x) => x.length));
    for (const st of [
      'idle',
      'off',
      'measuring',
      'limited',
      'matched',
    ] as BadgeState[])
      for (const db of [-24, -7.9, 0, 3.3, 24])
        expect(blockBadge(st, db).length).toBeLessThanOrEqual(longest);
  });

  it('the A/B badge says what is matched', () => {
    expect(totalBadge('matched', 'formant')).toBe(
      'Matched: vowel filter on vs off',
    );
    expect(totalBadge('measuring', 'sub')).toBe(
      'Measuring: sub split on vs off…',
    );
    expect(totalBadge('off', 'fm')).toBe('Matching off: louder wins');
    expect(totalBadge('idle', null)).toBe(NO_COMPARE);
    expect(TOTAL_BADGE_SIZERS).toContain(totalBadge('limited', 'comb'));
  });
});
