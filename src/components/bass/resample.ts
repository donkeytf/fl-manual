/**
 * Resampling in miniature, for lesson section 7: bounce one bar of the growl to audio (pass 1),
 * then run that audio through the effect blocks again (pass 2). Both passes are rendered
 * offline on the real bass cores, so the demo plays two plain loops and their loudness match
 * is exact.
 *
 *   pass 1: renderGrowl(riff) -> one steady-state bar, peak-normalised to −3 dBFS
 *   pass 2: pass 1 (looped) -> [distortion] -> [formant] -> [comb] -> [low-pass] -> level
 *
 * Loops are seamless: pass 1 is the second bar of a longer render (so the first bar's tail is
 * inside it), with its first 10 ms crossfaded from what follows the bar, and pass 2 processes three loops of pass 1 and keeps the middle one, shifted by
 * the distortion latency. Every synced LFO rate completes whole cycles in one bar.
 */

import { bassFilterCoefficients } from '../../audio/bass-chain-core';
import { CombFilter } from '../../audio/bass-comb-core';
import { Distorter } from '../../audio/bass-distortion-core';
import { FormantFilter } from '../../audio/bass-formant-core';
import { oversamplingLatency } from '../../audio/bass-oversample';
import { processBiquad } from '../../audio/bands-core';
import { dbToGain, gainToDb } from '../../audio/db';
import { BrickwallLimiter } from '../../audio/limiter-core';
import {
  type GrowlPreset,
  type GrowlSettings,
  PRESETS,
  makeSettings,
} from './model';
import { kWeightedMeanSquare, renderGrowl } from './render';
import { barSeconds, riffTimeline } from './riff';

export const RESAMPLE_RATE = 44100;
/** The loop match never lifts pass 2's peak above this, dBFS. */
export const HEADROOM_CEILING_DB = -1.5;
export const MAX_MATCH_CUT_DB = 24;
export const MAX_MATCH_BOOST_DB = 9;
/** Crossfade at the loop point of the pass-1 bounce, s. */
export const LOOP_FADE_SECONDS = 0.01;
/** Peak of the pass-1 bounce, dBFS. */
export const BOUNCE_PEAK_DB = -3;

export function peakDb(x: ArrayLike<number>): number {
  let p = 0;
  for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]));
  return gainToDb(p);
}

/** Bounces one bar of the riff with these settings (no loudness match, no limiter). */
export function bouncePass1(
  settings: GrowlSettings,
  sampleRate = RESAMPLE_RATE,
): Float32Array {
  const bar = Math.round(barSeconds() * sampleRate);
  const fade = Math.round(LOOP_FADE_SECONDS * sampleRate);
  const r = renderGrowl({
    sampleRate,
    settings: { ...settings, matching: false },
    events: riffTimeline(3),
    seconds: (2 * bar + fade) / sampleRate,
  });
  const out = r.output.slice(bar, 2 * bar);
  // what plays after the loop end fades into the loop start, so the wrap is continuous
  for (let i = 0; i < fade; i++) {
    const w = i / fade;
    out[i] = w * out[i] + (1 - w) * r.output[2 * bar + i];
  }
  const p = peakDb(out);
  if (Number.isFinite(p)) {
    const g = dbToGain(BOUNCE_PEAK_DB - p);
    for (let i = 0; i < out.length; i++) out[i] *= g;
  }
  return out;
}

const BLOCK = 128;

/** Runs a bounced loop through the effect blocks of `settings` (the FM source is ignored). */
export function processPass2(
  loop: Float32Array,
  settings: GrowlSettings,
  sampleRate = RESAMPLE_RATE,
): Float32Array {
  const c = settings.chain;
  const L = loop.length;
  const lat = c.bypass.distortion ? 0 : oversamplingLatency(c.oversample);
  const n = 3 * L;
  let x: Float32Array = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = loop[i % L];
  const run = (proc: {
    process(i: Float32Array[], o: Float32Array[], n: number): void;
  }) => {
    const y = new Float32Array(n);
    for (let o = 0; o < n; o += BLOCK) {
      const len = Math.min(BLOCK, n - o);
      proc.process([x.subarray(o, o + len)], [y.subarray(o, o + len)], len);
    }
    x = y;
  };
  if (!c.bypass.distortion)
    run(
      new Distorter({
        sampleRate,
        oversample: c.oversample,
        params: c.distortion,
      }),
    );
  if (!c.bypass.formant)
    run(new FormantFilter({ sampleRate, params: c.formant }));
  if (!c.bypass.comb) run(new CombFilter({ sampleRate, params: c.comb }));
  let y: ArrayLike<number> = x;
  if (!c.bypass.filter)
    y = processBiquad(bassFilterCoefficients(c.filter, sampleRate), x);
  const level = dbToGain(c.levelDb);
  const out = new Float32Array(L);
  for (let i = 0; i < L; i++) out[i] = y[L + lat + i] * level;
  return out;
}

export interface LoopMatch {
  /** Gain on pass 2 so it is as loud as pass 1, dB. */
  gainDb: number;
  limited: boolean;
}

/** Static match of `b` to `a` (K-weighted), clamped to −24..+9 dB and the headroom ceiling. */
export function matchLoops(
  a: Float32Array,
  b: Float32Array,
  sampleRate = RESAMPLE_RATE,
): LoopMatch {
  const ma = kWeightedMeanSquare(a, sampleRate);
  const mb = kWeightedMeanSquare(b, sampleRate);
  if (!(ma > 1e-12) || !(mb > 1e-12)) return { gainDb: 0, limited: false };
  const raw = 10 * Math.log10(ma / mb);
  let g = Math.max(-MAX_MATCH_CUT_DB, Math.min(MAX_MATCH_BOOST_DB, raw));
  let limited = g !== raw;
  const room = HEADROOM_CEILING_DB - peakDb(b);
  if (g > room) {
    g = room;
    limited = true;
  }
  return { gainDb: g, limited };
}

/** Peak and limiter gain reduction of a loop at a gain, played twice through the real limiter. */
export function loopSafety(
  loop: Float32Array,
  gainDb: number,
  sampleRate = RESAMPLE_RATE,
): { outputPeakDb: number; limiterGrDb: number; preLimiterPeakDb: number } {
  const g = dbToGain(gainDb);
  const n = loop.length * 2;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = loop[i % loop.length] * g;
  const lim = new BrickwallLimiter({ sampleRate });
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  let peak = 0;
  let gr = 0;
  for (let o = 0; o < n; o += BLOCK) {
    const len = Math.min(BLOCK, n - o);
    const b = x.subarray(o, o + len);
    lim.process([b, b], [l.subarray(0, len), r.subarray(0, len)], len);
    gr = Math.min(gr, lim.gainReductionDb);
    for (let i = 0; i < len; i++)
      peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  }
  return {
    outputPeakDb: gainToDb(peak),
    limiterGrDb: gr,
    preLimiterPeakDb: peakDb(x),
  };
}

// ------------------------------------------------------------------ presets

/** What gets bounced in pass 1. */
export const PASS1_PRESETS: readonly GrowlPreset[] = [
  { ...PRESETS.walkDrive, id: 'bounce-fm', label: 'Driven FM' },
  { ...PRESETS.walkTalk, id: 'bounce-talk', label: 'Talking growl' },
  { ...PRESETS.distSineFold, id: 'bounce-fold', label: 'Folded sine' },
];

const sine = PRESETS.walkSine.settings.chain;
const OFF = {
  fm: true,
  distortion: true,
  formant: true,
  comb: true,
  filter: true,
};

function pass2(
  id: string,
  label: string,
  listenFor: string,
  p: Parameters<typeof makeSettings>[0],
): GrowlPreset {
  return Object.freeze({ id, label, listenFor, settings: makeSettings(p) });
}

/** What pass 2 does to the bounce. */
export const PASS2_PRESETS: readonly GrowlPreset[] = [
  pass2(
    're-fold',
    'Fold the bounce',
    'The already-complex bounce folds into a denser, more vocal buzz than folding a sine could give.',
    {
      chain: {
        ...sine,
        distortion: {
          ...sine.distortion,
          mode: 'sineFold',
          driveDb: 3,
          folds: 1.5,
          bias: 0,
          outputDb: -3,
        },
        filter: { cutoffHz: 7000, resonance: 0 },
        bypass: { ...OFF, distortion: false, filter: false },
      },
    },
  ),
  pass2(
    're-vowel',
    'Vowel on the bounce, 1/8',
    'A second vowel movement at 1/8 on top of whatever pass 1 already does: the bounce chatters.',
    {
      chain: {
        ...sine,
        formant: {
          ...sine.formant,
          vowel: 1,
          vowelB: 4,
          morph: 0,
          lfoDepth: 1,
          count: 3,
          mix: 1,
          outputDb: 6,
        },
        bypass: { ...OFF, formant: false },
      },
      lfo: '1/8',
    },
  ),
  pass2(
    're-comb',
    'Comb the bounce',
    'A metallic ring at 220 Hz sits on top of the bounce.',
    {
      chain: {
        ...sine,
        comb: {
          mode: 'feedback',
          frequencyHz: 220,
          feedback: 0.8,
          damping: 0.3,
          mix: 0.6,
          outputDb: 3,
        },
        bypass: { ...OFF, comb: false },
      },
    },
  ),
  pass2(
    're-crush',
    'Crush the bounce',
    'Bitcrushing the finished growl: a lo-fi, broken-speaker version of it.',
    {
      chain: {
        ...sine,
        distortion: {
          ...sine.distortion,
          mode: 'crush',
          driveDb: 0,
          bits: 5,
          downsampleHz: 6000,
          outputDb: -2,
        },
        bypass: { ...OFF, distortion: false },
      },
    },
  ),
];
