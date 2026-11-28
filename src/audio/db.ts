/** Decibel helpers (amplitude dB: 20 * log10). Pure, shared by engine, UI and tests. */

/** dB -> linear amplitude gain. `-Infinity` maps to 0. */
export function dbToGain(db: number): number {
  if (db === -Infinity) return 0;
  return 10 ** (db / 20);
}

/** Linear amplitude gain -> dB. 0 (or less) maps to `-Infinity`. */
export function gainToDb(gain: number): number {
  if (!(gain > 0)) return -Infinity;
  return 20 * Math.log10(gain);
}
