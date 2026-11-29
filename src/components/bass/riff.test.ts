import { describe, expect, it } from 'vitest';
import { midiToHz } from '../../audio/synth-core';
import {
  GATE,
  LFO_DIVISIONS,
  RIFF,
  RIFF_BPM,
  type RiffClock,
  RiffPlayer,
  STEPS_PER_BAR,
  barSeconds,
  lfoDivisionLabel,
  lfoRateHz,
  riffTimeline,
  stepSeconds,
} from './riff';

describe('riff and tempo maths', () => {
  it('is Song A tempo: 140 bpm, an eighth-note step of 60/140/2 s, a bar of 8 steps', () => {
    expect(RIFF_BPM).toBe(140);
    expect(stepSeconds()).toBeCloseTo(60 / 140 / 2, 12);
    expect(barSeconds()).toBeCloseTo(stepSeconds() * STEPS_PER_BAR, 12);
  });

  it('the riff fills one bar exactly, without overlaps', () => {
    let end = 0;
    for (const n of RIFF) {
      expect(n.step).toBe(end);
      end = n.step + n.steps;
    }
    expect(end).toBe(STEPS_PER_BAR);
  });

  it('the timeline alternates on/off, gates each note at 85%, and repeats per bar', () => {
    const t = riffTimeline(2);
    expect(t).toHaveLength(RIFF.length * 4);
    t.forEach((e, i) => expect(e.type).toBe(i % 2 === 0 ? 'on' : 'off'));
    expect(t[0]).toEqual({ t: 0, type: 'on', hz: midiToHz(28) });
    expect(t[1].t).toBeCloseTo(3 * stepSeconds() * GATE, 12);
    expect(t[RIFF.length * 2].t).toBeCloseTo(barSeconds(), 12);
    for (let i = 1; i < t.length; i++)
      expect(t[i].t).toBeGreaterThan(t[i - 1].t);
  });

  it('synced LFO rates are 1 / (60/bpm × beats); triplets are 3/2 faster; off is 0', () => {
    expect(lfoRateHz('off')).toBe(0);
    expect(lfoRateHz('1/4')).toBeCloseTo(140 / 60, 12);
    expect(lfoRateHz('1/8')).toBeCloseTo((2 * 140) / 60, 12);
    expect(lfoRateHz('1/16')).toBeCloseTo((4 * 140) / 60, 12);
    expect(lfoRateHz('1/8T')).toBeCloseTo(lfoRateHz('1/8') * 1.5, 12);
    expect(lfoRateHz('1/4T')).toBeCloseTo(lfoRateHz('1/4') * 1.5, 12);
    expect(lfoRateHz('1/16T')).toBeCloseTo(lfoRateHz('1/16') * 1.5, 12);
    expect(lfoDivisionLabel('1/8T')).toBe('1/8 triplet (7.00 Hz)');
  });

  it('every synced rate completes a whole number of cycles in one bar (seamless loops, exact match window)', () => {
    for (const d of LFO_DIVISIONS.filter((x) => x !== 'off')) {
      const cycles = lfoRateHz(d) * barSeconds();
      expect(Math.abs(cycles - Math.round(cycles)), d).toBeLessThan(1e-9);
    }
  });
});

function fakeClock() {
  let now = 0;
  let pending: { fn: () => void; at: number } | null = null;
  const clock: RiffClock = {
    now: () => now,
    setTimer: (fn, ms) => {
      pending = { fn, at: now + ms / 1000 };
      return pending;
    },
    clearTimer: (h) => {
      if (pending === h) pending = null;
    },
  };
  return {
    clock,
    advance(to: number) {
      while (pending && pending.at <= to) {
        const p = pending;
        pending = null;
        now = p.at;
        p.fn();
      }
      now = to;
    },
  };
}

describe('RiffPlayer', () => {
  it('fires every event at its time, loops, and stops with a note-off', () => {
    const f = fakeClock();
    const log: [string, number, number][] = [];
    const p = new RiffPlayer(
      {
        noteOn: (hz) => log.push(['on', f.clock.now(), hz]),
        noteOff: () => log.push(['off', f.clock.now(), 0]),
      },
      f.clock,
    );
    p.play();
    f.advance(barSeconds() * 2 - 1e-6);
    const tl = riffTimeline(2);
    expect(log.map((l) => l[0])).toEqual(tl.map((e) => e.type));
    log.forEach((l, i) => expect(l[1]).toBeCloseTo(tl[i].t, 9));
    p.stop();
    expect(log.at(-1)![0]).toBe('off');
    expect(p.playing).toBe(false);
  });

  it('a late timer catches up instead of drifting', () => {
    const f = fakeClock();
    let ons = 0;
    const p = new RiffPlayer(
      { noteOn: () => ons++, noteOff: () => {} },
      {
        ...f.clock,
        // every timer fires 30 ms late
        setTimer: (fn, ms) => f.clock.setTimer(fn, ms + 30),
      },
    );
    p.play();
    f.advance(barSeconds() * 4 + 0.1);
    expect(ons).toBe(RIFF.length * 4 + 1);
  });
});
