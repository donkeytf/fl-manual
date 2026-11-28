import { dbToGain } from './db';

export interface StemMixState {
  gainDb: number;
  muted: boolean;
  solo: boolean;
}

/**
 * Linear gain per stem after gain, mute and solo.
 * If any stem is soloed, only soloed stems play. Mute always wins over solo.
 */
export function effectiveStemGains(stems: readonly StemMixState[]): number[] {
  const anySolo = stems.some((s) => s.solo);
  return stems.map((s) => {
    if (s.muted) return 0;
    if (anySolo && !s.solo) return 0;
    return dbToGain(s.gainDb);
  });
}
