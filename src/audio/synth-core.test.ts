import { describe, expect, it } from 'vitest';
import {
  ENV_IDLE,
  KEYTRACK_REF_MIDI,
  NOTE_DIVISIONS,
  VoiceAllocator,
  bandLimit,
  bandLimitedPartials,
  basicShapesTable,
  centsToRatio,
  clampCutoff,
  cutoffHz,
  envAmountCents,
  envBreakpoints,
  envLevel,
  envNoteOff,
  envNoteOn,
  envStage,
  keytrackedCutoff,
  lfoValue,
  lowpassMagnitude,
  maxHarmonic,
  midiToHz,
  morphPartials,
  partialAmplitudes,
  pulseWidthTable,
  qToDb,
  ratioToCents,
  renderCycle,
  renderEnvelope,
  resonanceToQ,
  shapeSegment,
  syncedPeriodSeconds,
  syncedRateHz,
  unisonSpread,
  waveformPartials,
  type AdsrParams,
  type Partials,
} from './synth-core';

const SR = 44100;

/** Highest harmonic index with a non-zero coefficient. */
function highestNonZero(p: Partials): number {
  for (let k = p.real.length - 1; k > 0; k--) {
    if (p.real[k] !== 0 || p.imag[k] !== 0) return k;
  }
  return 0;
}

describe('midiToHz', () => {
  it('is exact at A4 and its octaves (A4 = 440 Hz)', () => {
    expect(midiToHz(69)).toBe(440);
    expect(midiToHz(57)).toBe(220);
    expect(midiToHz(81)).toBe(880);
    expect(midiToHz(45)).toBe(110);
    expect(midiToHz(21)).toBe(27.5); // A0, lowest piano key
  });

  it('follows 12-tone equal temperament between octaves', () => {
    expect(midiToHz(60)).toBeCloseTo(261.6255653005986, 10); // middle C
    expect(midiToHz(70) / midiToHz(69)).toBeCloseTo(2 ** (1 / 12), 12);
    expect(midiToHz(127)).toBeCloseTo(12543.853951415975, 8);
  });

  it('accepts another reference pitch', () => {
    expect(midiToHz(69, 432)).toBe(432);
    expect(midiToHz(81, 432)).toBe(864);
  });
});

describe('cents', () => {
  it('converts cents to frequency ratios and back', () => {
    expect(centsToRatio(0)).toBe(1);
    expect(centsToRatio(1200)).toBe(2);
    expect(centsToRatio(-1200)).toBe(0.5);
    expect(centsToRatio(100)).toBeCloseTo(2 ** (1 / 12), 12);
    expect(ratioToCents(2)).toBeCloseTo(1200, 10);
    expect(ratioToCents(centsToRatio(37.5))).toBeCloseTo(37.5, 10);
  });
});

describe('band-limited oscillator partials', () => {
  it('maxHarmonic is the largest k with k·f0 strictly below Nyquist', () => {
    expect(maxHarmonic(1000, SR)).toBe(22); // 22 kHz < 22.05 kHz, 23 kHz is above
    expect(maxHarmonic(22050, SR)).toBe(0); // the fundamental itself sits on Nyquist
    expect(maxHarmonic(11025, SR)).toBe(1);
    expect(maxHarmonic(20, SR, 64)).toBe(64); // capped by the limit
  });

  it('never puts a partial at or above Nyquist, for every shape and many pitches', () => {
    for (const shape of ['sine', 'triangle', 'square', 'saw'] as const) {
      for (let note = 0; note <= 127; note += 7) {
        const f0 = midiToHz(note);
        const p = bandLimitedPartials(shape, f0, SR);
        const top = highestNonZero(p);
        expect(top * f0).toBeLessThan(SR / 2);
        expect(p.real.length).toBe(p.imag.length);
        // and nothing was cut that fits below Nyquist (up to the 512 cap)
        if (shape === 'saw' && maxHarmonic(f0, SR) >= 1) {
          expect(top).toBe(Math.min(512, maxHarmonic(f0, SR)));
        }
      }
    }
  });

  it('uses the textbook Fourier series (sine coefficients, no DC)', () => {
    const saw = waveformPartials('saw', 8);
    const sq = waveformPartials('square', 8);
    const tri = waveformPartials('triangle', 8);
    const sine = waveformPartials('sine', 8);
    for (let k = 1; k <= 8; k++) {
      expect(saw.imag[k]).toBeCloseTo(
        ((2 / Math.PI) * (-1) ** (k + 1)) / k,
        12,
      );
      expect(sq.imag[k]).toBeCloseTo(k % 2 ? 4 / (Math.PI * k) : 0, 12);
      expect(tri.imag[k]).toBeCloseTo(
        k % 2 ? ((8 / Math.PI ** 2) * (-1) ** ((k - 1) / 2)) / k ** 2 : 0,
        12,
      );
      expect(sine.imag[k]).toBe(k === 1 ? 1 : 0);
      expect(saw.real[k]).toBe(0);
    }
    expect(saw.real[0]).toBe(0);
    expect(saw.imag[0]).toBe(0);
  });

  it('bandLimit removes partials above Nyquist from any partial set', () => {
    const p = waveformPartials('saw', 100);
    const limited = bandLimit(p, 1000, SR);
    expect(highestNonZero(limited)).toBe(22);
    expect(limited.imag[22]).toBe(p.imag[22]);
  });

  it('renderCycle sums the partials (a many-harmonic square approaches ±1)', () => {
    const cycle = renderCycle(waveformPartials('square', 255), 1024);
    expect(cycle.length).toBe(1024);
    expect(cycle[256]).toBeCloseTo(1, 1); // middle of the high half
    expect(cycle[768]).toBeCloseTo(-1, 1);
    const sine = renderCycle(waveformPartials('sine', 1), 4);
    expect(sine[0]).toBeCloseTo(0, 12);
    expect(sine[1]).toBeCloseTo(1, 12);
  });

  it('partialAmplitudes gives the magnitude per harmonic', () => {
    const a = partialAmplitudes(waveformPartials('square', 5));
    expect(a[1]).toBeCloseTo(4 / Math.PI, 12);
    expect(a[2]).toBe(0);
    expect(a[3]).toBeCloseTo(4 / (3 * Math.PI), 12);
  });
});

describe('wavetables', () => {
  it('position 0 and 1 are the first and last frames; halfway is the average', () => {
    const table = basicShapesTable(32);
    const first = morphPartials(table.frames, 0);
    const last = morphPartials(table.frames, 1);
    expect(Array.from(first.imag)).toEqual(Array.from(table.frames[0].imag));
    expect(Array.from(last.imag)).toEqual(
      Array.from(table.frames[table.frames.length - 1].imag),
    );
    const two = [waveformPartials('sine', 4), waveformPartials('saw', 4)];
    const mid = morphPartials(two, 0.5);
    for (let k = 0; k <= 4; k++) {
      expect(mid.imag[k]).toBeCloseTo(
        (two[0].imag[k] + two[1].imag[k]) / 2,
        12,
      );
    }
  });

  it('morphing between frames gives the same waveform as crossfading them', () => {
    const table = basicShapesTable(16);
    const pos = 0.4; // between frame 1 and 2 of 4 frames
    const seg = pos * (table.frames.length - 1);
    const i = Math.floor(seg);
    const f = seg - i;
    const a = renderCycle(table.frames[i], 64);
    const b = renderCycle(table.frames[i + 1], 64);
    const m = renderCycle(morphPartials(table.frames, pos), 64);
    for (let n = 0; n < 64; n++) {
      expect(m[n]).toBeCloseTo(a[n] * (1 - f) + b[n] * f, 6); // float32 output
    }
  });

  it('clamps the position', () => {
    const t = basicShapesTable(8);
    expect(Array.from(morphPartials(t.frames, -3).imag)).toEqual(
      Array.from(t.frames[0].imag),
    );
    expect(Array.from(morphPartials(t.frames, 7).imag)).toEqual(
      Array.from(t.frames[t.frames.length - 1].imag),
    );
  });

  it('pulse-width table starts as a square and narrows', () => {
    const t = pulseWidthTable(64, 8);
    expect(t.frames.length).toBe(8);
    // a 50 % pulse has no even harmonics
    const a0 = partialAmplitudes(t.frames[0]);
    expect(a0[2]).toBeCloseTo(0, 12);
    expect(a0[1]).toBeGreaterThan(0);
    // a narrow pulse has even harmonics
    const aN = partialAmplitudes(t.frames[7]);
    expect(aN[2]).toBeGreaterThan(0.01);
  });

  it('a morphed frame band-limited for a pitch has nothing above Nyquist', () => {
    const t = basicShapesTable(512);
    const f0 = midiToHz(96);
    const p = bandLimit(morphPartials(t.frames, 0.77), f0, SR);
    expect(highestNonZero(p) * f0).toBeLessThan(SR / 2);
  });
});

describe('ADSR envelope', () => {
  const lin: AdsrParams = {
    attack: 0.1,
    decay: 0.2,
    sustain: 0.5,
    release: 0.4,
    curve: 'linear',
  };
  const exp: AdsrParams = { ...lin, curve: 'exponential' };

  it('hits exact values at every stage boundary (linear and exponential)', () => {
    for (const p of [lin, exp]) {
      const on = envNoteOn(p, ENV_IDLE, 1);
      expect(envLevel(p, on, 1)).toBe(0); // attack starts from silence
      expect(envLevel(p, on, 1.1)).toBeCloseTo(1, 12); // end of attack = peak
      expect(envLevel(p, on, 1.3)).toBeCloseTo(0.5, 12); // end of decay = sustain
      expect(envLevel(p, on, 5)).toBe(0.5); // sustain holds while the key is down
      const off = envNoteOff(p, on, 5);
      expect(envLevel(p, off, 5)).toBe(0.5); // release starts from the sustain level
      expect(envLevel(p, off, 5.4)).toBeCloseTo(0, 12); // and ends at zero after R
      expect(envLevel(p, off, 9)).toBe(0);
    }
  });

  it('reports the stage', () => {
    const on = envNoteOn(lin, ENV_IDLE, 0);
    expect(envStage(lin, ENV_IDLE, 0)).toBe('idle');
    expect(envStage(lin, on, 0.05)).toBe('attack');
    expect(envStage(lin, on, 0.2)).toBe('decay');
    expect(envStage(lin, on, 0.5)).toBe('sustain');
    const off = envNoteOff(lin, on, 0.5);
    expect(envStage(lin, off, 0.6)).toBe('release');
    expect(envStage(lin, off, 1)).toBe('idle');
  });

  it('linear segments are straight lines', () => {
    const on = envNoteOn(lin, ENV_IDLE, 0);
    expect(envLevel(lin, on, 0.05)).toBeCloseTo(0.5, 12);
    expect(envLevel(lin, on, 0.2)).toBeCloseTo(0.75, 12);
  });

  it('exponential segments move fast first, then slow down', () => {
    const on = envNoteOn(exp, ENV_IDLE, 0);
    expect(envLevel(exp, on, 0.05)).toBeGreaterThan(0.5); // attack halfway: past half
    expect(envLevel(exp, on, 0.2)).toBeLessThan(0.75); // decay halfway: past half way down
    expect(shapeSegment(0, 1, 0.5, 'exponential')).toBeCloseTo(
      (1 - Math.exp(-2.5)) / (1 - Math.exp(-5)),
      12,
    );
  });

  it('note-off during the attack releases from the current level (no jump)', () => {
    const on = envNoteOn(lin, ENV_IDLE, 0);
    const level = envLevel(lin, on, 0.05); // 0.5
    const off = envNoteOff(lin, on, 0.05);
    expect(envLevel(lin, off, 0.05)).toBeCloseTo(level, 12);
    expect(envLevel(lin, off, 0.25)).toBeCloseTo(level / 2, 12);
    expect(envLevel(lin, off, 0.45)).toBeCloseTo(0, 12);
  });

  it('retrigger restarts the attack from the current level (no click)', () => {
    const on = envNoteOn(lin, ENV_IDLE, 0);
    const off = envNoteOff(lin, on, 1); // releasing from 0.5
    const level = envLevel(lin, off, 1.2); // 0.25
    const again = envNoteOn(lin, off, 1.2);
    expect(envLevel(lin, again, 1.2)).toBeCloseTo(level, 12);
    expect(envLevel(lin, again, 1.3)).toBeCloseTo(1, 12);
    expect(envLevel(lin, again, 1.5)).toBeCloseTo(0.5, 12);
  });

  it('zero-length stages jump instead of dividing by zero', () => {
    const p: AdsrParams = { ...lin, attack: 0, decay: 0, release: 0 };
    const on = envNoteOn(p, ENV_IDLE, 0);
    expect(envLevel(p, on, 0)).toBe(0.5);
    const off = envNoteOff(p, on, 1);
    expect(envLevel(p, off, 1)).toBe(0);
  });

  it('renderEnvelope is sample accurate and matches envLevel', () => {
    const sr = 1000;
    const out = renderEnvelope(
      lin,
      [
        { time: 0, gate: true },
        { time: 0.5, gate: false },
      ],
      sr,
      1000,
    );
    expect(out[0]).toBe(0);
    expect(out[100]).toBeCloseTo(1, 12);
    expect(out[300]).toBeCloseTo(0.5, 12);
    expect(out[499]).toBe(0.5);
    expect(out[700]).toBeCloseTo(0.25, 12);
    expect(out[900]).toBeCloseTo(0, 12);
    expect(out[999]).toBe(0);
  });

  it('breakpoints reproduce the curve for AudioParam scheduling', () => {
    const on = envNoteOn(lin, ENV_IDLE, 2);
    expect(envBreakpoints(lin, on)).toEqual([
      { time: 2, value: 0 },
      { time: 2.1, value: 1 },
      { time: 2.3000000000000003, value: 0.5 },
    ]);
    const expOn = envNoteOn(exp, ENV_IDLE, 0);
    const pts = envBreakpoints(exp, expOn, 16);
    for (const pt of pts) {
      expect(pt.value).toBeCloseTo(envLevel(exp, expOn, pt.time), 12);
    }
    expect(pts[pts.length - 1].time).toBeCloseTo(0.3, 12);
    const off = envNoteOff(lin, on, 3);
    expect(envBreakpoints(lin, off)).toEqual([
      { time: 3, value: 0.5 },
      { time: 3.4, value: 0 },
    ]);
  });
});

describe('filter maths', () => {
  it('keytracking: 100 % doubles the cutoff per octave above middle C', () => {
    expect(KEYTRACK_REF_MIDI).toBe(60);
    expect(keytrackedCutoff(1000, 1, 72)).toBeCloseTo(2000, 9);
    expect(keytrackedCutoff(1000, 1, 48)).toBeCloseTo(500, 9);
    expect(keytrackedCutoff(1000, 0, 96)).toBe(1000);
    expect(keytrackedCutoff(1000, 0.5, 84)).toBeCloseTo(2000, 9);
  });

  it('envelope amount is in octaves: amount × level', () => {
    const base = { baseHz: 500, keytrack: 0, note: 60, envAmountOct: 2 };
    expect(cutoffHz({ ...base, envLevel: 0 })).toBe(500);
    expect(cutoffHz({ ...base, envLevel: 1 })).toBeCloseTo(2000, 9);
    expect(cutoffHz({ ...base, envLevel: 0.5 })).toBeCloseTo(1000, 9);
    expect(cutoffHz({ ...base, envAmountOct: -1, envLevel: 1 })).toBeCloseTo(
      250,
      9,
    );
    expect(cutoffHz({ ...base, envLevel: 0, lfoOct: 1 })).toBeCloseTo(1000, 9);
  });

  it('the same envelope amount in cents (BiquadFilterNode.detune) moves the cutoff equally', () => {
    expect(envAmountCents(2, 1)).toBe(2400);
    expect(envAmountCents(-1, 0.5)).toBe(-600);
    const base = { baseHz: 500, keytrack: 0, note: 60, envAmountOct: 2 };
    expect(cutoffHz({ ...base, envLevel: 0.25 })).toBeCloseTo(
      500 * centsToRatio(envAmountCents(2, 0.25)),
      9,
    );
  });

  it('clamps the cutoff into the usable range', () => {
    expect(clampCutoff(5, SR)).toBe(10);
    expect(clampCutoff(1e9, SR)).toBeLessThan(SR / 2);
  });

  it('resonance 0..1 maps from Butterworth Q (no peak) to a strong peak', () => {
    expect(resonanceToQ(0)).toBeCloseTo(Math.SQRT1_2, 12);
    expect(resonanceToQ(1)).toBeCloseTo(12, 9);
    expect(resonanceToQ(0.5)).toBeGreaterThan(resonanceToQ(0.25));
    // Web Audio's lowpass Q is in dB
    expect(qToDb(Math.SQRT1_2)).toBeCloseTo(-3.0103, 4);
    expect(qToDb(1)).toBe(0);
  });

  it('the RBJ low-pass response is 1 at DC and Q at the cutoff', () => {
    expect(lowpassMagnitude(0, 1000, 0.7071, SR)).toBeCloseTo(1, 12);
    for (const q of [Math.SQRT1_2, 2, 8]) {
      expect(lowpassMagnitude(1000, 1000, q, SR)).toBeCloseTo(q, 9);
    }
    expect(lowpassMagnitude(10000, 1000, Math.SQRT1_2, SR)).toBeLessThan(0.02);
  });
});

describe('LFO', () => {
  it('shapes match the waveforms an OscillatorNode makes (same phase)', () => {
    for (const shape of ['sine', 'triangle', 'saw', 'square'] as const) {
      const cycle = renderCycle(waveformPartials(shape, 1023), 512);
      for (const n of [16, 100, 200, 300, 400, 480]) {
        expect(lfoValue(shape, n / 512)).toBeCloseTo(cycle[n], 1);
      }
    }
    expect(lfoValue('sine', 0.25)).toBeCloseTo(1, 12);
    expect(lfoValue('triangle', 0.25)).toBeCloseTo(1, 12);
    expect(lfoValue('triangle', 0.75)).toBeCloseTo(-1, 12);
    expect(lfoValue('square', 0.1)).toBe(1);
    expect(lfoValue('square', 0.6)).toBe(-1);
    expect(lfoValue('saw', 0.25)).toBeCloseTo(0.5, 12);
    expect(lfoValue('sine', 1.25)).toBeCloseTo(1, 12); // periodic
  });

  it('a synced period is 60 / bpm × division (division in beats)', () => {
    for (const bpm of [60, 120, 140, 150, 173]) {
      for (const [name, beats] of Object.entries(NOTE_DIVISIONS)) {
        expect(syncedPeriodSeconds(bpm, beats)).toBeCloseTo(
          (60 / bpm) * beats,
          12,
        );
        expect(syncedRateHz(bpm, name)).toBeCloseTo(
          1 / ((60 / bpm) * beats),
          9,
        );
      }
    }
    expect(NOTE_DIVISIONS['1/4']).toBe(1);
    expect(NOTE_DIVISIONS['1/1']).toBe(4);
    expect(NOTE_DIVISIONS['1/8']).toBe(0.5);
    expect(NOTE_DIVISIONS['1/8T']).toBeCloseTo(1 / 3, 12);
    expect(NOTE_DIVISIONS['1/8.']).toBe(0.75);
    expect(syncedPeriodSeconds(120, 1)).toBe(0.5);
  });
});

describe('unison', () => {
  it('spreads detune and pan symmetrically around the centre', () => {
    for (let n = 1; n <= 9; n++) {
      const v = unisonSpread(n, 30, 0.8);
      expect(v.length).toBe(n);
      const cents = v.map((x) => x.cents);
      expect(cents.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 12);
      for (let i = 0; i < n; i++) {
        expect(v[i].cents).toBeCloseTo(-v[n - 1 - i].cents, 12);
        expect(v[i].pan).toBeCloseTo(-v[n - 1 - i].pan, 12);
        expect(v[i].ratio * v[n - 1 - i].ratio).toBeCloseTo(1, 12);
        expect(v[i].ratio).toBeCloseTo(centsToRatio(v[i].cents), 12);
        expect(v[i].gain).toBeCloseTo(1 / Math.sqrt(n), 12);
      }
    }
  });

  it('detune is the total spread from the lowest to the highest voice', () => {
    const v = unisonSpread(3, 30, 1);
    expect(v.map((x) => x.cents)).toEqual([-15, 0, 15]);
    expect(v.map((x) => x.pan)).toEqual([-1, 0, 1]);
    expect(unisonSpread(1, 50, 1)).toEqual([
      { cents: 0, ratio: 1, pan: 0, gain: 1 },
    ]);
    expect(unisonSpread(2, 20, 0.5).map((x) => x.cents)).toEqual([-10, 10]);
  });
});

describe('VoiceAllocator', () => {
  it('uses free voices first, lowest index first', () => {
    const a = new VoiceAllocator(3);
    expect(a.noteOn(60)).toEqual({
      voice: 0,
      retrigger: false,
      stolenNote: null,
    });
    expect(a.noteOn(64)).toEqual({
      voice: 1,
      retrigger: false,
      stolenNote: null,
    });
    expect(a.noteOn(67)).toEqual({
      voice: 2,
      retrigger: false,
      stolenNote: null,
    });
  });

  it('steals the oldest held voice when all are held', () => {
    const a = new VoiceAllocator(3);
    a.noteOn(60);
    a.noteOn(62);
    a.noteOn(64);
    expect(a.noteOn(65)).toEqual({
      voice: 0,
      retrigger: false,
      stolenNote: 60,
    });
    expect(a.noteOn(67)).toEqual({
      voice: 1,
      retrigger: false,
      stolenNote: 62,
    });
    expect(a.noteOn(69)).toEqual({
      voice: 2,
      retrigger: false,
      stolenNote: 64,
    });
    expect(a.noteOn(71)).toEqual({
      voice: 0,
      retrigger: false,
      stolenNote: 65,
    });
  });

  it('prefers a releasing voice (oldest release first) over stealing a held one', () => {
    const a = new VoiceAllocator(3);
    a.noteOn(60);
    a.noteOn(62);
    a.noteOn(64);
    expect(a.noteOff(64)).toBe(2);
    expect(a.noteOff(62)).toBe(1);
    expect(a.noteOn(65)).toEqual({
      voice: 2,
      retrigger: false,
      stolenNote: 64,
    });
    expect(a.noteOn(67)).toEqual({
      voice: 1,
      retrigger: false,
      stolenNote: 62,
    });
    expect(a.noteOn(69)).toEqual({
      voice: 0,
      retrigger: false,
      stolenNote: 60,
    });
  });

  it('retriggers the same voice for a repeated note', () => {
    const a = new VoiceAllocator(2);
    a.noteOn(60);
    a.noteOn(62);
    expect(a.noteOn(60)).toEqual({
      voice: 0,
      retrigger: true,
      stolenNote: null,
    });
    a.noteOff(62);
    expect(a.noteOn(62)).toEqual({
      voice: 1,
      retrigger: true,
      stolenNote: null,
    });
    // retriggering refreshes the age: 60 is now older than 62
    expect(a.noteOn(64).stolenNote).toBe(60);
  });

  it('frees voices after their release and ignores unknown note-offs', () => {
    const a = new VoiceAllocator(1);
    a.noteOn(60);
    expect(a.noteOff(61)).toBeNull();
    expect(a.noteOff(60)).toBe(0);
    expect(a.noteOff(60)).toBeNull();
    a.markIdle(0);
    expect(a.voices[0]).toMatchObject({ state: 'idle', note: null });
    expect(a.noteOn(62)).toEqual({
      voice: 0,
      retrigger: false,
      stolenNote: null,
    });
    a.markIdle(0); // still held: ignored
    expect(a.voices[0].state).toBe('held');
  });

  it('allNotesOff releases every held voice', () => {
    const a = new VoiceAllocator(4);
    a.noteOn(60);
    a.noteOn(64);
    expect(a.allNotesOff()).toEqual([0, 1]);
    expect(a.voices.map((v) => v.state)).toEqual([
      'released',
      'released',
      'idle',
      'idle',
    ]);
  });

  it('rejects a bad polyphony', () => {
    expect(() => new VoiceAllocator(0)).toThrow(RangeError);
    expect(() => new VoiceAllocator(1.5)).toThrow(RangeError);
  });
});
