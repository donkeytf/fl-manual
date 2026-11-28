/**
 * Stem picking for the EQ demos. Song A (140 bpm) and Song B (150 bpm) must never play
 * together (spec section 6): a selection always belongs to exactly one song, and picking a
 * stem from the other song switches songs instead of adding to the mix. The engine's own
 * guard (validateStemSet) is still called before anything loads.
 */

import {
  type Manifest,
  type Song,
  type StemInfo,
  validateStemSet,
} from '../../audio/manifest';

export interface StemSelection {
  song: Song;
  ids: string[];
}

const DEFAULT_IDS: Record<Song, string[]> = {
  A: ['drums_140', 'bass_140', 'synths_140_wet'],
  B: ['vocals_lead_150_dry', 'kick_150'],
};

export const SONG_LABEL: Record<Song, string> = {
  A: 'Song A (140 bpm)',
  B: 'Song B (150 bpm)',
};

const STEM_LABEL: Record<string, string> = {
  drums_140: 'drums',
  bass_140: 'bass',
  kick_140: 'kick (dry)',
  synths_140_wet: 'synths (wet)',
  kick_150: 'kick (dry)',
  vocals_150_wet: 'full vocal mix (wet)',
  vocals_lead_150_dry: 'lead vocal (dry)',
  vocals_quiet_double_150_dry: 'quiet double (dry)',
  vocals_wide_doubles_150_dry: 'wide doubles (dry)',
};

export function stemLabel(id: string): string {
  return STEM_LABEL[id] ?? id;
}

/** "Song A (140 bpm): drums, bass" */
export function describeSelection(sel: StemSelection): string {
  return `${SONG_LABEL[sel.song]}: ${sel.ids.map(stemLabel).join(', ')}`;
}

export function defaultSelection(
  manifest: Manifest,
  song: Song,
): StemSelection {
  const inSong = manifest.stems.filter((s) => s.song === song).map((s) => s.id);
  const ids = DEFAULT_IDS[song].filter((id) => inSong.includes(id));
  return { song, ids: ids.length > 0 ? ids : inSong };
}

export function selectSong(manifest: Manifest, song: Song): StemSelection {
  return defaultSelection(manifest, song);
}

export function toggleStem(
  manifest: Manifest,
  sel: StemSelection,
  id: string,
): StemSelection {
  const stem = manifest.stems.find((s) => s.id === id);
  if (!stem) throw new Error(`Unknown stem "${id}".`);
  if (stem.song !== sel.song) return { song: stem.song, ids: [id] };
  if (sel.ids.includes(id)) {
    if (sel.ids.length === 1) return sel; // keep at least one stem
    return { song: sel.song, ids: sel.ids.filter((x) => x !== id) };
  }
  return { song: sel.song, ids: [...sel.ids, id] };
}

/** Selection -> stems to load. Throws for unknown ids or a mixed-song set. */
export function resolveSelection(
  manifest: Manifest,
  sel: StemSelection,
): StemInfo[] {
  const stems = sel.ids.map((id) => {
    const s = manifest.stems.find((x) => x.id === id);
    if (!s) throw new Error(`Unknown stem "${id}".`);
    return s;
  });
  validateStemSet(stems);
  return stems;
}
