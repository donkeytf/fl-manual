import { describe, expect, it, vi } from 'vitest';
import { validateStemSet } from '../../audio/manifest';
import { parseWav16 } from '../compression/safety-render';
import { GROWL_FILE } from './model';
import {
  encodeWav16,
  growlAwareFetch,
  growlStemInfo,
  renderGrowlLoop,
} from './growl-source';

describe('resampled growl source', () => {
  it('is one bar at 140 bpm (75600 samples at 44.1 kHz), peak −3 dBFS, deterministic', () => {
    const a = renderGrowlLoop();
    expect(a.length).toBe(75600);
    let p = 0;
    for (const v of a) p = Math.max(p, Math.abs(v));
    expect(20 * Math.log10(p)).toBeCloseTo(-3, 3);
    expect(renderGrowlLoop()).toBe(a); // cached
  });

  it('its manifest entry passes the song guard on its own, and is refused next to Song B', () => {
    const g = growlStemInfo(75600);
    expect(validateStemSet([g]).bpm).toBe(140);
    const songB = { ...g, id: 'vocals_150', song: 'B' as const, bpm: 150 };
    expect(() => validateStemSet([g, songB])).toThrow(/Song B/);
  });

  it('round-trips through a 16-bit WAV', () => {
    const x = new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]);
    const wav = encodeWav16([x, x], 44100);
    const d = parseWav16(new Uint8Array(wav));
    expect(d.sampleRate).toBe(44100);
    expect(d.channels).toHaveLength(2);
    d.channels[0].forEach((v, i) => expect(v).toBeCloseTo(x[i], 4));
  });

  it('the engine fetch serves the bounce from memory and passes other URLs on', async () => {
    const base = vi.fn(async () => new Response('x'));
    const render = vi.fn(() => new Float32Array([0, 0.1, -0.1]));
    const f = growlAwareFetch(base as unknown as typeof fetch, render);
    const r = await f(`/fl-manual/audio/${GROWL_FILE}`);
    const d = parseWav16(new Uint8Array(await r.arrayBuffer()));
    expect(d.channels[0]).toHaveLength(3);
    expect(base).not.toHaveBeenCalled();
    await f(`/fl-manual/audio/${GROWL_FILE}`);
    expect(render).toHaveBeenCalledTimes(1);
    await f('/fl-manual/audio/synths_140_wet.flac');
    expect(base).toHaveBeenCalledWith(
      '/fl-manual/audio/synths_140_wet.flac',
      undefined,
    );
  });
});
