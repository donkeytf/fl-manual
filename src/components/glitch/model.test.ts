import { describe, expect, it } from 'vitest';
import { sanitizeGlitchChain } from '../../audio/glitch-chain-core';
import { parsePattern } from '../../audio/glitch-sequencer-core';
import {
  DEMO_CONFIGS,
  DEMO_IDS,
  initialSettings,
  lessonPresets,
} from './demos';
import {
  INSERT_PLACEMENT,
  PRESETS,
  activeSteps,
  applySettings,
  paintStep,
  presetSettings,
  sanitizePlacement,
  stageForFx,
  stepName,
  widthGains,
} from './model';
import { blockLoudness, estimateMatch, placeLayer } from './safety-render';

describe('placement', () => {
  it('sanitises: clamps, 0 Hz turns the high-pass off, low values snap up to 40 Hz', () => {
    expect(sanitizePlacement({})).toEqual(INSERT_PLACEMENT);
    expect(
      sanitizePlacement({ layer: true, layerDb: -99, hpHz: 10, width: 9 }),
    ).toEqual({ layer: true, layerDb: -30, hpHz: 40, width: 2 });
    expect(sanitizePlacement({ hpHz: 0 }).hpHz).toBe(0);
    expect(sanitizePlacement({ layerDb: Number.NaN }).layerDb).toBe(0);
  });

  it('width gains: 1 is a wire, 0 is mono, 2 doubles the side signal', () => {
    expect(widthGains(1)).toEqual({ same: 1, cross: 0 });
    expect(widthGains(0)).toEqual({ same: 0.5, cross: 0.5 });
    const w = widthGains(2);
    // L' = M + 2S with L = 1, R = 0: M = 0.5, S = 0.5 -> 1.5 and -0.5
    expect(w.same * 1 + w.cross * 0).toBeCloseTo(1.5);
    expect(w.cross * 1 + w.same * 0).toBeCloseTo(-0.5);
  });

  it('insert mode passes the glitch output untouched; layer mode adds the dry source', () => {
    const n = 64;
    const dry = [new Float32Array(n).fill(0.5), new Float32Array(n).fill(-0.5)];
    const wet = [new Float32Array(n).fill(0.2), new Float32Array(n).fill(0.1)];
    const s = initialSettings('stutter');
    const ins = placeLayer(44100, s, dry, wet);
    expect(Array.from(ins[0])).toEqual(Array.from(wet[0]));
    expect(Array.from(ins[1])).toEqual(Array.from(wet[1]));
    const lay = placeLayer(
      44100,
      applySettings(s, {
        placement: { layer: true, layerDb: -6.0206, hpHz: 0, width: 0 },
      }),
      dry,
      wet,
    );
    // mono layer: (0.2 + 0.1) / 2 = 0.15 at half level, on top of the dry source
    expect(lay[0][10]).toBeCloseTo(0.5 + 0.075, 4);
    expect(lay[1][10]).toBeCloseTo(-0.5 + 0.075, 4);
  });

  it('the layer high-pass removes DC (a 12 dB/octave Butterworth)', () => {
    const n = 44100;
    const dry = [new Float32Array(n), new Float32Array(n)];
    const wet = [new Float32Array(n).fill(0.5), new Float32Array(n).fill(0.5)];
    const s = applySettings(initialSettings('stutter'), {
      placement: { layer: true, layerDb: 0, hpHz: 400, width: 1 },
    });
    const out = placeLayer(44100, s, dry, wet);
    expect(Math.abs(out[0][n - 1])).toBeLessThan(1e-6);
  });
});

describe('loudness estimate (the engine match, offline)', () => {
  it('a 6 dB quieter wet path gets +6 dB; silence is gated out', () => {
    const fs = 44100;
    const n = fs * 4;
    const dry = new Float32Array(n);
    const wet = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = i < fs ? 0 : Math.sin((2 * Math.PI * 1000 * i) / fs) * 0.5;
      dry[i] = v;
      wet[i] = v / 2;
    }
    const e = estimateMatch(
      blockLoudness([dry, dry], fs),
      blockLoudness([wet, wet], fs),
      [0, 20, 40],
    );
    expect(e.wholeDb).toBeCloseTo(6.02, 1);
    expect(e.worstDb).toBeCloseTo(6.02, 1);
  });

  it('takes the largest gain over the measurement starts', () => {
    const dry = new Float64Array(200).fill(1e-3);
    const wet = new Float64Array(200).fill(1e-3);
    for (let b = 100; b < 200; b++) wet[b] = 1e-4; // second half 10 dB quieter
    const e = estimateMatch(dry, wet, [0, 100]);
    expect(e.worstDb).toBeCloseTo(10, 5);
    expect(e.wholeDb!).toBeGreaterThan(0);
    expect(e.wholeDb!).toBeLessThan(10);
  });
});

describe('step grid model', () => {
  const c = PRESETS.seqBlank.chain;

  it('paints an effect, switches its stage on, and painting it again clears the step', () => {
    const base = sanitizeGlitchChain({
      ...c,
      bypass: { ...c.bypass, tape: true },
    });
    const p1 = paintStep(base, 3, 'tapestop', null);
    expect(p1.pattern![3]).toEqual({ fx: 'tapestop' });
    expect(p1.bypass).toEqual({ tape: false });
    const after = sanitizeGlitchChain({ ...base, pattern: p1.pattern! });
    expect(paintStep(after, 3, 'tapestop', null).pattern![3]).toEqual({
      fx: 'off',
    });
  });

  it('stutter and reverse steps take the brush division; other effects ignore it', () => {
    expect(paintStep(c, 0, 'stutter', '1/32').pattern![0]).toEqual({
      fx: 'stutter',
      division: '1/32',
    });
    expect(paintStep(c, 0, 'shuffle', '1/32').pattern![0]).toEqual({
      fx: 'shuffle',
    });
  });

  it('a freeze step puts the granular stage in steps mode', () => {
    const cloud = PRESETS.granularCloud.chain;
    const p = paintStep(cloud, 5, 'freeze', null);
    expect(p.granular).toEqual({ mode: 'steps' });
  });

  it('names steps by position, beat and effect', () => {
    expect(stepName(0, { fx: 'off' })).toBe('Step 1, beat 1: off');
    expect(stepName(12, { fx: 'stutter', division: '1/32' })).toBe(
      'Step 13, beat 4: stutter, 1/32',
    );
    expect(stepName(13, { fx: 'tapestop' })).toBe('Step 14: tape stop');
  });

  it('maps effects to stages', () => {
    expect(stageForFx('tapestart')).toBe('tape');
    expect(stageForFx('freeze')).toBe('granular');
    expect(stageForFx('off')).toBeNull();
  });

  it('counts active steps', () => {
    expect(
      activeSteps(sanitizeGlitchChain({ pattern: parsePattern('s . r .') })),
    ).toBe(2);
  });
});

describe('presets and demos', () => {
  it('every preset is sanitised and at 140 bpm', () => {
    for (const p of lessonPresets()) {
      expect(sanitizeGlitchChain(p.chain)).toEqual(p.chain);
      expect(sanitizePlacement(p.placement)).toEqual(p.placement);
      expect(p.chain.bpm).toBe(140);
      expect(p.listenFor.length).toBeGreaterThan(20);
    }
  });

  it('each preset switches on the stages its pattern uses', () => {
    for (const p of lessonPresets())
      for (const s of p.chain.pattern) {
        const stage = stageForFx(s.fx);
        if (stage) expect(p.chain.bypass[stage], `${p.id} ${s.fx}`).toBe(false);
      }
  });

  it('the placement and ear-candy demos use layer mode; the effect demos insert', () => {
    for (const p of DEMO_CONFIGS.candy.presets)
      expect(p.placement.layer).toBe(true);
    for (const p of DEMO_CONFIGS.placement.presets)
      expect(p.placement.layer).toBe(true);
    for (const id of [
      'stutter',
      'reverse-tape',
      'shuffle',
      'granular',
      'crush',
    ] as const)
      for (const p of DEMO_CONFIGS[id].presets)
        expect(p.placement.layer).toBe(false);
  });

  it('the resampled-bass demo starts on the growl; a preset keeps the source unless it names one', () => {
    expect(initialSettings('granular-bass').source).toBe('growl');
    expect(initialSettings('granular').source).toBe('synths');
    const s = presetSettings(PRESETS.crush8, {
      source: 'growl',
      matching: false,
    });
    expect(s.source).toBe('growl');
    expect(s.matching).toBe(false);
    expect(
      presetSettings(PRESETS.growlCloud, { source: 'synths', matching: true })
        .source,
    ).toBe('growl');
  });

  it('every demo starts on one of its own presets, with matching on', () => {
    for (const id of DEMO_IDS) {
      const cfg = DEMO_CONFIGS[id];
      expect((cfg.presets as readonly unknown[]).includes(cfg.initial)).toBe(
        true,
      );
      expect(initialSettings(id).matching).toBe(true);
    }
  });
});
