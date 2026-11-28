/**
 * Stem manifest (public/audio/manifest.json, written by scripts/prep-stems.mjs) and the
 * song-mixing guard. Song A (140 bpm) and Song B (150 bpm) must never play together
 * (spec.md section 6), so every stem set is validated before anything is fetched.
 */

export type Song = 'A' | 'B';

export interface StemInfo {
  id: string;
  file: string;
  song: Song;
  bpm: number;
  bars: number;
  barsConfirmed: boolean;
  lengthSamples: number;
  sampleRate: number;
  channels: number;
  dryWet: string;
  peakDbfs: number;
  gainDb: number;
  sourceSong?: string;
}

export interface Manifest {
  version?: number;
  stems: StemInfo[];
}

export interface StemSetInfo {
  song: Song;
  bpm: number;
  bars: number;
  sampleRate: number;
  lengthSamples: number;
  /** Exact loop length in seconds: lengthSamples / sampleRate. */
  loopSeconds: number;
}

function fail(msg: string): never {
  throw new Error(`Invalid audio manifest: ${msg}`);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

function parseStem(raw: unknown, index: number): StemInfo {
  if (typeof raw !== 'object' || raw === null)
    fail(`stems[${index}] is not an object`);
  const s = raw as Record<string, unknown>;
  const id =
    typeof s.id === 'string' && s.id ? s.id : fail(`stems[${index}] has no id`);
  const where = `stem "${id}"`;
  if (typeof s.file !== 'string' || !s.file)
    fail(`${where}: file must be a non-empty string`);
  if (/[/\\]|\.\./.test(s.file))
    fail(`${where}: file must be a plain file name`);
  if (s.song !== 'A' && s.song !== 'B')
    fail(`${where}: song must be "A" or "B"`);
  if (typeof s.bpm !== 'number' || !(s.bpm > 0))
    fail(`${where}: bpm must be a positive number`);
  if (!isPositiveInt(s.bars)) fail(`${where}: bars must be a positive integer`);
  if (!isPositiveInt(s.lengthSamples))
    fail(`${where}: lengthSamples must be a positive integer`);
  if (!isPositiveInt(s.sampleRate))
    fail(`${where}: sampleRate must be a positive integer`);
  if (!isPositiveInt(s.channels))
    fail(`${where}: channels must be a positive integer`);
  return {
    id,
    file: s.file,
    song: s.song,
    bpm: s.bpm,
    bars: s.bars,
    barsConfirmed: s.barsConfirmed === true,
    lengthSamples: s.lengthSamples,
    sampleRate: s.sampleRate,
    channels: s.channels,
    dryWet: typeof s.dryWet === 'string' ? s.dryWet : 'unknown',
    peakDbfs: typeof s.peakDbfs === 'number' ? s.peakDbfs : NaN,
    gainDb: typeof s.gainDb === 'number' ? s.gainDb : 0,
    ...(typeof s.sourceSong === 'string' ? { sourceSong: s.sourceSong } : {}),
  };
}

/** Validates the JSON shape of a manifest. Does not check song mixing (sets do that). */
export function parseManifest(json: unknown): Manifest {
  if (typeof json !== 'object' || json === null)
    fail('manifest is not an object');
  const m = json as Record<string, unknown>;
  if (!Array.isArray(m.stems)) fail('stems must be an array');
  const stems = m.stems.map(parseStem);
  return {
    ...(typeof m.version === 'number' ? { version: m.version } : {}),
    stems,
  };
}

export async function loadManifest(
  url: string,
  fetchFn: (url: string) => Promise<Response> = (u) => fetch(u),
): Promise<Manifest> {
  const res = await fetchFn(url);
  if (!res.ok)
    throw new Error(`Could not load audio manifest ${url}: HTTP ${res.status}`);
  return parseManifest(await res.json());
}

/** All stems of one song, in manifest order. */
export function stemsForSong(manifest: Manifest, song: Song): StemInfo[] {
  return manifest.stems.filter((s) => s.song === song);
}

/**
 * Song-mixing guard. Throws unless every stem belongs to the same song and shares
 * tempo, sample rate and loop length (required for sample-accurate looping in sync).
 */
export function validateStemSet(stems: readonly StemInfo[]): StemSetInfo {
  if (stems.length === 0) throw new Error('No stems to load.');
  const ids = new Set<string>();
  for (const s of stems) {
    if (ids.has(s.id))
      throw new Error(`Duplicate stem id "${s.id}" in one stem set.`);
    ids.add(s.id);
  }
  const songs = new Set(stems.map((s) => s.song));
  if (songs.size > 1) {
    const bySong = [...songs]
      .map(
        (song) =>
          `Song ${song} (${stems
            .filter((s) => s.song === song)
            .map((s) => s.id)
            .join(', ')})`,
      )
      .join(' and ');
    throw new Error(
      `Refusing to load stems from different songs: ${bySong}. ` +
        'Song A (140 bpm) and Song B (150 bpm) must never play together.',
    );
  }
  const first = stems[0];
  for (const s of stems) {
    if (s.bpm !== first.bpm) {
      throw new Error(
        `Stem "${s.id}" is ${s.bpm} bpm but "${first.id}" is ${first.bpm} bpm.`,
      );
    }
    if (s.sampleRate !== first.sampleRate) {
      throw new Error(
        `Stem "${s.id}" has sample rate ${s.sampleRate} but "${first.id}" has ${first.sampleRate}.`,
      );
    }
    if (s.lengthSamples !== first.lengthSamples) {
      throw new Error(
        `Stem "${s.id}" loop length is ${s.lengthSamples} samples but "${first.id}" is ` +
          `${first.lengthSamples}; they would drift out of sync.`,
      );
    }
  }
  return {
    song: first.song,
    bpm: first.bpm,
    bars: first.bars,
    sampleRate: first.sampleRate,
    lengthSamples: first.lengthSamples,
    loopSeconds: first.lengthSamples / first.sampleRate,
  };
}
