import { describe, expect, it } from 'vitest';
import realManifest from '../../public/audio/manifest.json';
import {
  type StemInfo,
  loadManifest,
  parseManifest,
  stemsForSong,
  validateStemSet,
} from './manifest';

function stem(
  id: string,
  song: 'A' | 'B',
  extra: Partial<StemInfo> = {},
): StemInfo {
  const bpm = song === 'A' ? 140 : 150;
  return {
    id,
    file: `${id}.wav`,
    song,
    bpm,
    bars: 8,
    barsConfirmed: true,
    lengthSamples: song === 'A' ? 604800 : 564480,
    sampleRate: 44100,
    channels: 2,
    dryWet: 'dry',
    peakDbfs: -6,
    gainDb: 0,
    ...extra,
  };
}

describe('validateStemSet (song-mixing guard)', () => {
  it('accepts stems from one song and returns the shared loop info', () => {
    const info = validateStemSet([
      stem('bass_140', 'A'),
      stem('kick_140', 'A'),
    ]);
    expect(info.song).toBe('A');
    expect(info.bpm).toBe(140);
    expect(info.loopSeconds).toBeCloseTo(604800 / 44100, 12);
    expect(info.lengthSamples).toBe(604800);
  });

  it('refuses a set that mixes Song A and Song B with a clear message', () => {
    expect(() =>
      validateStemSet([stem('bass_140', 'A'), stem('kick_150', 'B')]),
    ).toThrow(/must never play together/);
    expect(() =>
      validateStemSet([stem('bass_140', 'A'), stem('kick_150', 'B')]),
    ).toThrow(/bass_140.*kick_150|kick_150.*bass_140/);
  });

  it('refuses mixed tempos even if the song labels agree', () => {
    expect(() =>
      validateStemSet([stem('a', 'A'), stem('b', 'A', { bpm: 150 })]),
    ).toThrow(/bpm/);
  });

  it('refuses stems whose loop lengths differ (they could not stay in sync)', () => {
    expect(() =>
      validateStemSet([
        stem('a', 'A'),
        stem('b', 'A', { lengthSamples: 604801 }),
      ]),
    ).toThrow(/length/);
    expect(() =>
      validateStemSet([stem('a', 'A'), stem('b', 'A', { sampleRate: 48000 })]),
    ).toThrow(/sample rate/);
  });

  it('refuses an empty set and duplicate ids', () => {
    expect(() => validateStemSet([])).toThrow(/no stems/i);
    expect(() => validateStemSet([stem('a', 'A'), stem('a', 'A')])).toThrow(
      /duplicate/i,
    );
  });
});

describe('parseManifest', () => {
  it('parses the committed manifest and each song set validates on its own', () => {
    const m = parseManifest(realManifest);
    expect(m.stems.length).toBeGreaterThan(0);
    const a = stemsForSong(m, 'A');
    const b = stemsForSong(m, 'B');
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
    expect(a.every((s) => s.song === 'A')).toBe(true);
    expect(b.every((s) => s.song === 'B')).toBe(true);
    expect(validateStemSet(a).bpm).toBe(140);
    expect(validateStemSet(b).bpm).toBe(150);
    expect(() => validateStemSet(m.stems)).toThrow(/must never play together/);
  });

  it('rejects malformed manifests', () => {
    expect(() => parseManifest(null)).toThrow(/manifest/i);
    expect(() => parseManifest({ stems: 'x' })).toThrow(/stems/);
    expect(() => parseManifest({ stems: [{ id: 'x' }] })).toThrow(/x/);
    expect(() =>
      parseManifest({ stems: [{ ...stem('x', 'A'), song: 'C' }] }),
    ).toThrow(/song/);
    expect(() =>
      parseManifest({ stems: [{ ...stem('x', 'A'), lengthSamples: -1 }] }),
    ).toThrow(/lengthSamples/);
  });
});

describe('loadManifest', () => {
  it('fetches and parses the manifest', async () => {
    const fetchFn = async (url: string) => {
      expect(url).toBe('/base/audio/manifest.json');
      return new Response(JSON.stringify(realManifest), { status: 200 });
    };
    const m = await loadManifest('/base/audio/manifest.json', fetchFn);
    expect(m.stems.length).toBe(realManifest.stems.length);
  });

  it('throws on an HTTP error', async () => {
    const fetchFn = async () => new Response('nope', { status: 404 });
    await expect(loadManifest('/x.json', fetchFn)).rejects.toThrow(/404/);
  });
});
