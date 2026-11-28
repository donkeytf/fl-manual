/** Pure band-list state for the EQ playground: add, update (with clamping), remove. */

import type { GraphBand } from '../../audio/eq-graph';
import type { FilterType } from '../../audio/eq-core';
import { clamp } from '../ui/mapping';
import { FREQ_MAX, FREQ_MIN } from './plot-scale';

export type PlaygroundBand = GraphBand;

export const MAX_BANDS = 5;
export const GAIN_RANGE_DB = 24;
export const Q_MIN = 0.1;
export const Q_MAX = 18;

/** A starting type for a band added at this frequency. */
export function typeForFrequency(f: number): FilterType {
  if (f < 60) return 'highpass';
  if (f > 10000) return 'highshelf';
  return 'peaking';
}

export function clampBand(b: PlaygroundBand): PlaygroundBand {
  return {
    ...b,
    frequency: clamp(b.frequency, FREQ_MIN, FREQ_MAX),
    q: clamp(b.q, Q_MIN, Q_MAX),
    gainDb: clamp(b.gainDb, -GAIN_RANGE_DB, GAIN_RANGE_DB),
    dynamic: b.type === 'peaking' ? (b.dynamic ?? null) : null,
  };
}

export function addBand(
  bands: readonly PlaygroundBand[],
  frequency: number,
): PlaygroundBand[] {
  if (bands.length >= MAX_BANDS) return [...bands];
  let n = bands.length + 1;
  while (bands.some((b) => b.id === `band-${n}`)) n++;
  const type = typeForFrequency(frequency);
  return [
    ...bands,
    clampBand({
      id: `band-${n}`,
      type,
      frequency,
      q: type === 'peaking' ? 1 : Math.SQRT1_2,
      gainDb: 0,
      slope: 12,
      enabled: true,
      dynamic: null,
    }),
  ];
}

export function updateBand(
  bands: readonly PlaygroundBand[],
  id: string,
  patch: Partial<PlaygroundBand>,
): PlaygroundBand[] {
  return bands.map((b) => (b.id === id ? clampBand({ ...b, ...patch }) : b));
}

export function removeBand(
  bands: readonly PlaygroundBand[],
  id: string,
): PlaygroundBand[] {
  return bands.filter((b) => b.id !== id);
}
