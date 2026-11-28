/**
 * Text and state of the loudness-match badge, shared by every demo family. The badge is
 * always rendered; only its text and colour change, and StableText keeps it at the width
 * of the longest text in MATCH_BADGE_SIZERS, so a state change never moves the layout.
 */

import type { MatchInfo } from '../../audio/engine';

export type MatchBadgeState =
  'idle' | 'off' | 'measuring' | 'matched' | 'limited';

export interface MatchBadge {
  state: MatchBadgeState;
  text: string;
}

const MINUS = '−';

/** Signed gain with one decimal and the true minus sign: "+3.2 dB", "−12.0 dB", "0.0 dB". */
export function formatMatchGain(db: number): string {
  const s = Math.abs(db).toFixed(1);
  if (Number(s) === 0) return '0.0 dB';
  return `${db < 0 ? MINUS : '+'}${s} dB`;
}

export const MATCH_TEXT = {
  idle: 'Loudness matching on',
  off: 'Matching off: louder wins',
  measuring: 'Measuring loudness…',
  limited: 'Match at the 24 dB limit',
  matchedPlain: 'Loudness matched',
  matched: (gainDb: number) => `Matched: B ${formatMatchGain(gainDb)}`,
} as const;

/** Every text the badge can show, with the widest numbers (the ±24 dB clamp). */
export const MATCH_BADGE_SIZERS: readonly string[] = [
  MATCH_TEXT.idle,
  MATCH_TEXT.off,
  MATCH_TEXT.measuring,
  MATCH_TEXT.limited,
  MATCH_TEXT.matchedPlain,
  MATCH_TEXT.matched(-24),
  MATCH_TEXT.matched(24),
];

export interface MatchBadgeInput {
  /** Is this demo playing (owns the engine and has audio running)? */
  running: boolean;
  /** Matching as the demo's own setting says (defaults to the engine's state). */
  enabled?: boolean;
  match: MatchInfo | null | undefined;
  /** Show the B gain in the matched text (off for ear training: it could give the answer away). */
  showGain?: boolean;
}

export function matchBadge(input: MatchBadgeInput): MatchBadge {
  const { match: m, running } = input;
  const enabled = input.enabled ?? m?.enabled ?? true;
  if (!enabled) return { state: 'off', text: MATCH_TEXT.off };
  if (!running || !m) return { state: 'idle', text: MATCH_TEXT.idle };
  if (m.matched)
    return {
      state: 'matched',
      text:
        input.showGain === false
          ? MATCH_TEXT.matchedPlain
          : MATCH_TEXT.matched(m.gainDb),
    };
  // matched is false at the clamp: the static gain is applied but cannot fully match
  if (m.enabled && !m.measuring && Math.abs(m.gainDb) >= 24)
    return { state: 'limited', text: MATCH_TEXT.limited };
  return { state: 'measuring', text: MATCH_TEXT.measuring };
}
