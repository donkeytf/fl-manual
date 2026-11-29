/**
 * Tempo grid and the glitch sequencer (glitch and granular lesson, Phase 14). Pure: shared by the
 * glitch stage cores (glitch-warp-core.ts, glitch-granular-core.ts), the worklets and the offline
 * render.
 *
 * Time is in absolute sample frames: in a worklet, `currentFrame + i` (the AudioContext clock); in
 * the offline render, the sample index. A Transport ties that clock to the music: `originFrame` is
 * the frame of bar 1, beat 1 (the engine's `transportStartTime × sampleRate`).
 *
 * Grid points are rounded per point, never accumulated: boundary k of a grid of (fractional)
 * length L from t0 is `t0 + round(k·L)`. So a 1/32 at 140 bpm (2362.5 samples) alternates 2362 and
 * 2363 samples and 32 of them are exactly one bar (75600 samples): sample-accurate, no drift.
 *
 * Pattern: 16 steps per bar (1/16 notes in 4/4). Each step picks one effect or off. Consecutive
 * identical steps (same effect and division) merge into one run, so `s s s s` is one stutter
 * lasting a beat. Runs never cross the bar line: each bar starts the pattern afresh.
 */

import { num } from './bass-util';

export type NoteDivision =
  | '1/4'
  | '1/8'
  | '1/16'
  | '1/32'
  | '1/64'
  | '1/4T'
  | '1/8T'
  | '1/16T'
  | '1/32T'
  | '1/64T';

export const NOTE_DIVISIONS: readonly NoteDivision[] = [
  '1/4',
  '1/8',
  '1/16',
  '1/32',
  '1/64',
  '1/4T',
  '1/8T',
  '1/16T',
  '1/32T',
  '1/64T',
];

export const BEATS_PER_BAR = 4;
export const STEPS_PER_BAR = 16;
export const MIN_BPM = 60;
export const MAX_BPM = 200;

export function isNoteDivision(v: unknown): v is NoteDivision {
  return NOTE_DIVISIONS.includes(v as NoteDivision);
}

/** Length of a division in beats (quarter notes): 1/4 = 1, 1/16 = 0.25, triplets × 2/3. */
export function divisionBeats(div: NoteDivision): number {
  const triplet = div.endsWith('T');
  const den = Number(div.slice(2, triplet ? -1 : undefined));
  return (4 / den) * (triplet ? 2 / 3 : 1);
}

/** Exact (possibly fractional) length of a division, samples. */
export function divisionSamples(
  bpm: number,
  sampleRate: number,
  div: NoteDivision,
): number {
  return ((sampleRate * 60) / bpm) * divisionBeats(div);
}

/** One 1/16 step, samples (exact). */
export function stepSamples(bpm: number, sampleRate: number): number {
  return (sampleRate * 60) / bpm / 4;
}

/** One 4/4 bar, samples (exact). */
export function barSamples(bpm: number, sampleRate: number): number {
  return ((sampleRate * 60) / bpm) * BEATS_PER_BAR;
}

/** Boundary k of a grid of length `length` starting at integer frame `t0`: t0 + round(k·length). */
export function gridBoundary(t0: number, length: number, k: number): number {
  return t0 + Math.round(k * length);
}

/** Index of the grid cell containing frame t (largest k with gridBoundary(t0, length, k) ≤ t). */
export function gridIndexAt(t0: number, length: number, t: number): number {
  let k = Math.floor((t - t0) / length);
  while (gridBoundary(t0, length, k + 1) <= t) k++;
  while (gridBoundary(t0, length, k) > t) k--;
  return k;
}

export interface Transport {
  /** Absolute frame of bar 1, beat 1. */
  originFrame: number;
  bpm: number;
  sampleRate: number;
}

export function sanitizeTransport(t: Partial<Transport>): Transport {
  const sampleRate = num(t.sampleRate, 8000, 384000, 44100);
  return {
    originFrame: Math.round(num(t.originFrame, -1e15, 1e15, 0)),
    bpm: num(t.bpm, MIN_BPM, MAX_BPM, 140),
    sampleRate,
  };
}

/** Frame where global step g starts (g = bar·16 + step; negative before the origin). */
export function stepStart(tr: Transport, g: number): number {
  return gridBoundary(tr.originFrame, stepSamples(tr.bpm, tr.sampleRate), g);
}

/** Global step index containing frame t. */
export function stepIndexAt(tr: Transport, t: number): number {
  return gridIndexAt(tr.originFrame, stepSamples(tr.bpm, tr.sampleRate), t);
}

/** Frame where bar b starts. */
export function barStart(tr: Transport, b: number): number {
  return stepStart(tr, b * STEPS_PER_BAR);
}

// ---------------------------------------------------------------- pattern

export type GlitchFx =
  | 'off'
  | 'stutter'
  | 'reverse'
  | 'tapestop'
  | 'tapestart'
  | 'shuffle'
  | 'freeze';

export const GLITCH_FX: readonly GlitchFx[] = [
  'off',
  'stutter',
  'reverse',
  'tapestop',
  'tapestart',
  'shuffle',
  'freeze',
];

export interface GlitchStep {
  fx: GlitchFx;
  /** Overrides the stage's slice length (stutter, reverse). */
  division?: NoteDivision;
}

export type GlitchPattern = readonly GlitchStep[];

/** Text tokens: one per step, optional `:division` suffix (`s:1/32`). */
export const FX_TOKENS: Readonly<Record<string, GlitchFx>> = Object.freeze({
  '.': 'off',
  s: 'stutter',
  r: 'reverse',
  t: 'tapestop',
  u: 'tapestart',
  x: 'shuffle',
  f: 'freeze',
});

const TOKEN_OF: Record<GlitchFx, string> = {
  off: '.',
  stutter: 's',
  reverse: 'r',
  tapestop: 't',
  tapestart: 'u',
  shuffle: 'x',
  freeze: 'f',
};

function sanitizeStep(s: unknown): GlitchStep {
  const o = (s ?? {}) as Partial<GlitchStep>;
  const fx = GLITCH_FX.includes(o.fx as GlitchFx) ? (o.fx as GlitchFx) : 'off';
  if (fx !== 'off' && isNoteDivision(o.division))
    return { fx, division: o.division };
  return { fx };
}

/** Exactly 16 valid steps (missing ones are off). */
export function sanitizePattern(p: unknown): GlitchStep[] {
  const arr = Array.isArray(p) ? p : [];
  return Array.from({ length: STEPS_PER_BAR }, (_, i) => sanitizeStep(arr[i]));
}

/** Parses "s s s:1/32 . r t t u x f …" (whitespace separated, padded with off). */
export function parsePattern(text: string): GlitchStep[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  const steps = tokens.slice(0, STEPS_PER_BAR).map((tok) => {
    const [k, div] = tok.split(':');
    const fx = FX_TOKENS[k];
    if (!fx) throw new Error(`unknown glitch pattern token "${tok}"`);
    if (div !== undefined && !isNoteDivision(div))
      throw new Error(`unknown division in glitch pattern token "${tok}"`);
    return div && fx !== 'off' ? { fx, division: div } : { fx };
  });
  return sanitizePattern(steps);
}

export function formatPattern(p: GlitchPattern): string {
  return sanitizePattern(p)
    .map((s) => TOKEN_OF[s.fx] + (s.division ? `:${s.division}` : ''))
    .join(' ');
}

export interface StepRun {
  fx: Exclude<GlitchFx, 'off'>;
  division?: NoteDivision;
  /** First step of the run (0..15). */
  startStep: number;
  /** One past the last step (1..16). */
  endStep: number;
}

/** Merges consecutive identical non-off steps of one bar into runs. */
export function patternRuns(p: GlitchPattern): StepRun[] {
  const steps = sanitizePattern(p);
  const runs: StepRun[] = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.fx === 'off') continue;
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.endStep === i &&
      prev.fx === s.fx &&
      prev.division === s.division
    ) {
      prev.endStep = i + 1;
    } else {
      const r: StepRun = { fx: s.fx, startStep: i, endStep: i + 1 };
      if (s.division) r.division = s.division;
      runs.push(r);
    }
  }
  return runs;
}

export interface ActiveRun extends StepRun {
  bar: number;
  /** First frame of the run. */
  t0: number;
  /** One past its last frame. */
  t1: number;
}

/** The run playing at frame t, or null if that step is off. */
export function runAt(
  p: GlitchPattern | readonly StepRun[],
  tr: Transport,
  t: number,
): ActiveRun | null {
  const runs = isRunList(p) ? p : patternRuns(p);
  const g = stepIndexAt(tr, t);
  const bar = Math.floor(g / STEPS_PER_BAR);
  const step = g - bar * STEPS_PER_BAR;
  for (const r of runs) {
    if (step >= r.startStep && step < r.endStep) {
      return {
        ...r,
        bar,
        t0: stepStart(tr, bar * STEPS_PER_BAR + r.startStep),
        t1: stepStart(tr, bar * STEPS_PER_BAR + r.endStep),
      };
    }
  }
  return null;
}

function isRunList(
  p: GlitchPattern | readonly StepRun[],
): p is readonly StepRun[] {
  return p.length === 0 || 'startStep' in (p[0] as object);
}
