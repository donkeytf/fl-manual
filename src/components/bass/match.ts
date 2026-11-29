/**
 * Loudness-matched bypass for the growl builder (spec.md section 5, A/B honesty).
 *
 * The rule is the bass chain's own (src/audio/bass-graph.ts, "matched bypass"): a block that is
 * on is the reference, and its bypassed path gets a static trim so that on and off sit at the
 * same loudness. Switching a block off changes the tone, not the level.
 *
 * - Distortion, formant, comb, low-pass: the chain stages' own matched bypass, measured live
 *   (stage.getMatchState()).
 * - Sub split: the same live method in graph.ts (K-weighted taps before and after the split,
 *   bass-match-core's stageMatchStep).
 * - FM source: the chain cannot measure it (its "off", a sine, does not exist while it is on),
 *   so this module measures it offline: one bar of the riff rendered with the FM on and off
 *   (render.ts, real cores), K-weighted, and the trim is the difference. It is applied after the
 *   chain, only while the FM is bypassed.
 *
 * Trims are clamped to ±24 dB like the chain's; at the clamp a block does not count as matched.
 */

import { MINUS } from '../ui/mapping';
import type { GrowlSettings } from './model';
import { kWeightedMeanSquare, renderGrowl } from './render';
import { barSeconds, riffTimeline } from './riff';

export const MAX_TRIM_DB = 24;
/** Loudness window: one bar of the riff after the first attack (every synced LFO rate completes whole cycles). */
export const MEASURE_WINDOW: readonly [number, number] = [0.02, barSeconds()];

export interface OfflineTrim {
  trimDb: number;
  /** At the ±24 dB clamp (not matched). */
  limited: boolean;
}

function trimFrom(msOn: number, msOff: number): OfflineTrim {
  if (!(msOn > 1e-12) || !(msOff > 1e-12)) return { trimDb: 0, limited: false };
  const raw = 10 * Math.log10(msOn / msOff);
  const trimDb = Math.max(-MAX_TRIM_DB, Math.min(MAX_TRIM_DB, raw));
  return { trimDb, limited: trimDb !== raw };
}

function barLoudness(
  s: GrowlSettings,
  sampleRate: number,
  pick: 'growl' | 'output',
): number {
  const r = renderGrowl({
    sampleRate,
    settings: s,
    events: riffTimeline(1),
    seconds: barSeconds(),
  });
  const [a, b] = MEASURE_WINDOW;
  return kWeightedMeanSquare(
    r[pick],
    sampleRate,
    Math.round(a * sampleRate),
    Math.round(b * sampleRate),
  );
}

const withFm = (s: GrowlSettings, bypass: boolean): GrowlSettings => ({
  ...s,
  chain: { ...s.chain, bypass: { ...s.chain.bypass, fm: bypass } },
});

/**
 * Trim for the bypassed FM source: loudness of the chain output with the FM on, minus with it
 * bypassed (before the sub split; the other blocks as set).
 */
export function computeFmTrim(
  settings: GrowlSettings,
  sampleRate = 44100,
): OfflineTrim {
  const on = barLoudness(withFm(settings, false), sampleRate, 'growl');
  const off = barLoudness(withFm(settings, true), sampleRate, 'growl');
  return trimFrom(on, off);
}

/**
 * The trim the live sub-split match settles on, estimated offline (the safety tests use it):
 * loudness with the split on, minus with it bypassed.
 */
export function estimateSubTrim(
  settings: GrowlSettings,
  sampleRate = 44100,
): OfflineTrim {
  const on = barLoudness(
    { ...settings, sub: { ...settings.sub, bypass: false } },
    sampleRate,
    'output',
  );
  const off = barLoudness(
    { ...settings, sub: { ...settings.sub, bypass: true } },
    sampleRate,
    'output',
  );
  return trimFrom(on, off);
}

// ------------------------------------------------------------------ badges

/** One block's match, for its badge (the chain stages' StageMatchInfo shape). */
export interface BlockMatchInfo {
  enabled: boolean;
  matched: boolean;
  measuring: boolean;
  trimDb: number;
}

export type BadgeState = 'idle' | 'off' | 'measuring' | 'matched' | 'limited';

export function badgeState(
  m: BlockMatchInfo | null | undefined,
  matching: boolean,
): BadgeState {
  if (!matching) return 'off';
  if (!m) return 'idle';
  if (!m.enabled) return 'off';
  if (m.measuring) return 'measuring';
  if (m.matched) return 'matched';
  return 'limited';
}

function gainText(db: number): string {
  const s = Math.abs(db).toFixed(1);
  if (Number(s) === 0) return '0.0 dB';
  return `${db < 0 ? MINUS : '+'}${s} dB`;
}

export const BLOCK_BADGE = {
  idle: 'Matched bypass',
  off: 'Not matched',
  measuring: 'Measuring…',
  limited: 'At the 24 dB limit',
  matched: (db: number) => `Matched ${gainText(db)}`,
} as const;

export const BLOCK_BADGE_SIZERS: readonly string[] = [
  BLOCK_BADGE.idle,
  BLOCK_BADGE.off,
  BLOCK_BADGE.measuring,
  BLOCK_BADGE.limited,
  BLOCK_BADGE.matched(-24),
  BLOCK_BADGE.matched(24),
];

/** Per-block badge: the trim its bypassed path plays at. */
export function blockBadge(state: BadgeState, trimDb: number): string {
  if (state === 'matched') return BLOCK_BADGE.matched(trimDb);
  return BLOCK_BADGE[state];
}

export const TOTAL_BADGE = {
  idle: 'Bypass is loudness matched',
  off: 'Matching off: louder wins',
  measuring: 'Measuring loudness…',
  matched: 'Every bypass matched',
  limited: 'A block is at the 24 dB limit',
} as const;

export const TOTAL_BADGE_SIZERS: readonly string[] = Object.values(TOTAL_BADGE);

/** Summary for the A/B row: the most important state among the blocks. */
export function totalState(states: readonly BadgeState[]): BadgeState {
  for (const s of ['off', 'measuring', 'limited', 'idle'] as const)
    if (states.includes(s)) return s;
  return 'matched';
}
