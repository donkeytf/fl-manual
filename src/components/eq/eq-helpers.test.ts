import { describe, expect, it, vi } from 'vitest';
import { parseManifest, type Manifest } from '../../audio/manifest';
import manifestJson from '../../../public/audio/manifest.json';
import {
  FREQ_MAX,
  FREQ_MIN,
  curvePath,
  dbToY,
  freqToX,
  spectrumPath,
  xToFreq,
  yToDb,
} from './plot-scale';
import {
  defaultSelection,
  resolveSelection,
  selectSong,
  toggleStem,
  type StemSelection,
} from './stem-selection';
import {
  MAX_BANDS,
  addBand,
  clampBand,
  removeBand,
  updateBand,
  type PlaygroundBand,
} from './playground-model';
import { createEngineSession } from './shared-engine';

const manifest: Manifest = parseManifest(manifestJson);

describe('plot-scale', () => {
  it('maps 20 Hz..20 kHz onto a log axis', () => {
    expect(freqToX(FREQ_MIN, 600)).toBe(0);
    expect(freqToX(FREQ_MAX, 600)).toBe(600);
    expect(freqToX(632.456, 600)).toBeCloseTo(300, 1); // geometric middle
    for (const f of [31, 440, 5000, 19000]) {
      expect(xToFreq(freqToX(f, 600), 600)).toBeCloseTo(f, 6);
    }
  });

  it('maps dB with 0 dB in the middle and clamps outside the range', () => {
    expect(dbToY(0, 200, 24)).toBe(100);
    expect(dbToY(24, 200, 24)).toBe(0);
    expect(dbToY(-24, 200, 24)).toBe(200);
    expect(dbToY(-90, 200, 24)).toBe(200);
    expect(yToDb(50, 200, 24)).toBe(12);
  });

  it('builds an SVG path from a curve', () => {
    const d = curvePath(
      Float32Array.of(20, 20000),
      Float32Array.of(0, 24),
      100,
      50,
      24,
    );
    expect(d).toBe('M0.0 25.0L100.0 0.0');
  });

  it('turns analyser bins into a path, keeping the loudest bin per pixel', () => {
    const fft = 1024;
    const bins = new Float32Array(fft / 2).fill(-100);
    bins[10] = -20; // 10 * 44100 / 1024 = 430.7 Hz
    bins[11] = -40;
    const d = spectrumPath(bins, 44100, fft, 300, 100, -100, -10);
    expect(d.startsWith('M')).toBe(true);
    const ys = [...d.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));
    // -20 dB in a -100..-10 window is 2/9 from the top
    expect(Math.min(...ys)).toBeCloseTo((10 / 90) * 100 + 0, 0);
  });
});

describe('stem selection obeys the song rule', () => {
  it('defaults are single-song and validate', () => {
    for (const song of ['A', 'B'] as const) {
      const sel = defaultSelection(manifest, song);
      expect(sel.song).toBe(song);
      const stems = resolveSelection(manifest, sel);
      expect(stems.every((s) => s.song === song)).toBe(true);
    }
  });

  it('toggling a stem from the other song switches songs instead of mixing', () => {
    let sel = defaultSelection(manifest, 'A');
    sel = toggleStem(manifest, sel, 'vocals_lead_150_dry');
    expect(sel.song).toBe('B');
    expect(sel.ids).toEqual(['vocals_lead_150_dry']);
    expect(resolveSelection(manifest, sel).every((s) => s.song === 'B')).toBe(
      true,
    );
  });

  it('toggling within a song adds and removes, but never empties the set', () => {
    let sel: StemSelection = { song: 'A', ids: ['bass_140'] };
    sel = toggleStem(manifest, sel, 'kick_140');
    expect(sel.ids).toEqual(['bass_140', 'kick_140']);
    sel = toggleStem(manifest, sel, 'bass_140');
    expect(sel.ids).toEqual(['kick_140']);
    sel = toggleStem(manifest, sel, 'kick_140');
    expect(sel.ids).toEqual(['kick_140']);
  });

  it('selectSong replaces the whole selection', () => {
    const sel = selectSong(manifest, 'B');
    expect(sel.ids.every((id) => id.includes('150'))).toBe(true);
  });

  it('resolveSelection refuses a hand-built mixed set', () => {
    expect(() =>
      resolveSelection(manifest, { song: 'A', ids: ['bass_140', 'kick_150'] }),
    ).toThrow(/never play together|different songs/);
    expect(() =>
      resolveSelection(manifest, { song: 'A', ids: ['nope'] }),
    ).toThrow(/Unknown stem/);
  });
});

describe('playground band model', () => {
  const base: PlaygroundBand[] = [];

  it('adds bands up to the maximum, picking a sensible type for the frequency', () => {
    let bands = base;
    for (const f of [30, 300, 3000, 15000, 1000, 500])
      bands = addBand(bands, f);
    expect(bands).toHaveLength(MAX_BANDS);
    expect(MAX_BANDS).toBe(5);
    expect(bands[0].type).toBe('highpass');
    expect(bands[1].type).toBe('peaking');
    expect(bands[3].type).toBe('highshelf');
    expect(new Set(bands.map((b) => b.id)).size).toBe(MAX_BANDS);
  });

  it('clamps frequency, gain and Q into the playable range', () => {
    const b = clampBand({
      id: 'x',
      type: 'peaking',
      frequency: 5,
      q: 100,
      gainDb: 99,
    });
    expect(b.frequency).toBe(20);
    expect(b.q).toBe(18);
    expect(b.gainDb).toBe(24);
    expect(
      clampBand({ ...b, frequency: 1e6, q: 0, gainDb: -99 }),
    ).toMatchObject({
      frequency: 20000,
      q: 0.1,
      gainDb: -24,
    });
  });

  it('switching to a dynamic band is only allowed for peaking bands', () => {
    let bands = addBand([], 3000);
    const id = bands[0].id;
    bands = updateBand(bands, id, {
      dynamic: {
        thresholdDb: -30,
        ratio: 3,
        rangeDb: 9,
        attackMs: 3,
        releaseMs: 80,
      },
    });
    expect(bands[0].dynamic).toBeTruthy();
    bands = updateBand(bands, id, { type: 'lowshelf' });
    expect(bands[0].dynamic).toBeNull();
    expect(removeBand(bands, id)).toEqual([]);
  });
});

describe('shared engine session (one active demo per page)', () => {
  function fakeEngine() {
    return {
      start: vi.fn(async () => {}),
      loadStems: vi.fn(async () => {}),
      play: vi.fn(),
      stop: vi.fn(),
      setProcessor: vi.fn(),
      setBypass: vi.fn(),
      setMatchingEnabled: vi.fn(),
      setStemGainDb: vi.fn(),
      setStemMute: vi.fn(),
      setStemSolo: vi.fn(),
      loadedStems: [] as { id: string }[],
      isPlaying: false,
      context: {} as AudioContext,
    };
  }

  it('claiming hands the engine to one owner and notifies the others', async () => {
    const eng = fakeEngine();
    const s = createEngineSession(() => eng as never);
    const seen: (string | null)[] = [];
    s.subscribe((o) => seen.push(o));
    await s.claim('a');
    await s.claim('b');
    expect(s.owner).toBe('b');
    expect(seen).toEqual(['a', 'b']);
    // a fresh claim resets the A/B, matching and processor left by the previous demo
    expect(eng.setBypass).toHaveBeenLastCalledWith(false);
    expect(eng.setMatchingEnabled).toHaveBeenLastCalledWith(true);
    expect(eng.setProcessor).toHaveBeenLastCalledWith(null);
    expect(eng.stop).toHaveBeenCalled();
  });

  it('start() is the first await of claim (gesture rule)', async () => {
    const order: string[] = [];
    const eng = fakeEngine();
    eng.start = vi.fn(async () => {
      order.push('start');
    });
    eng.stop = vi.fn(() => order.push('stop'));
    const s = createEngineSession(() => eng as never);
    const p = s.claim('a');
    // start() is called synchronously, before claim yields
    expect(order[0]).toBe('start');
    await p;
  });

  it('loadSelection skips reloading the same stems but resets their mix state', async () => {
    const eng = fakeEngine();
    const s = createEngineSession(() => eng as never);
    await s.claim('a');
    const stems = resolveSelection(manifest, {
      song: 'A',
      ids: ['kick_140', 'bass_140'],
    });
    await s.loadStems(stems, '/audio/');
    expect(eng.loadStems).toHaveBeenCalledTimes(1);
    eng.loadedStems = stems;
    await s.loadStems(stems, '/audio/');
    expect(eng.loadStems).toHaveBeenCalledTimes(1);
    expect(eng.setStemGainDb).toHaveBeenCalledWith('kick_140', 0);
    expect(eng.setStemSolo).toHaveBeenCalledWith('bass_140', false);
  });

  it('release() only lets the current owner stop the engine', async () => {
    const eng = fakeEngine();
    const s = createEngineSession(() => eng as never);
    await s.claim('a');
    eng.stop.mockClear();
    s.release('someone-else');
    expect(eng.stop).not.toHaveBeenCalled();
    s.release('a');
    expect(eng.stop).toHaveBeenCalled();
    expect(s.owner).toBeNull();
  });
});
