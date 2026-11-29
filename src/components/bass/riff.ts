/**
 * The growl builder's synthesised riff and tempo maths: one bar at Song A's 140 bpm on a
 * 1/8-note grid, its note-on/off timeline, the tempo-synced vowel LFO rates, and a small timer
 * that plays the riff live. Pure apart from RiffPlayer, whose clock and timer are injected.
 *
 * The live chain's notes are port messages without timestamps, so the player fires each event
 * from a timer when it is due (a few milliseconds of jitter). The offline renders
 * (render.ts) use the same timeline, sample-exact.
 */

import { midiToHz, syncedRateHz } from '../../audio/synth-core';

/** Song A's tempo. The bass lesson only ever plays synthesised parts at this tempo. */
export const RIFF_BPM = 140;
/** Grid step of the riff: an eighth note, in beats. */
export const STEP_BEATS = 0.5;
export const STEPS_PER_BAR = 8;
/** Part of each step the gate stays open (a short gap retriggers the envelopes). */
export const GATE = 0.85;

export interface RiffNote {
  /** Start, in 1/8-note steps from the bar start. */
  step: number;
  /** Length, in steps. */
  steps: number;
  midi: number;
}

/** E1 . . G1 E1 . A1 G1: a half-time dubstep-style figure around E1 (41.2 Hz). */
export const RIFF: readonly RiffNote[] = Object.freeze([
  { step: 0, steps: 3, midi: 28 },
  { step: 3, steps: 1, midi: 31 },
  { step: 4, steps: 2, midi: 28 },
  { step: 6, steps: 1, midi: 33 },
  { step: 7, steps: 1, midi: 31 },
]);

export function stepSeconds(bpm = RIFF_BPM): number {
  return (60 / bpm) * STEP_BEATS;
}

export function barSeconds(bpm = RIFF_BPM): number {
  return stepSeconds(bpm) * STEPS_PER_BAR;
}

export interface NoteEvent {
  /** Time from the start, s. */
  t: number;
  type: 'on' | 'off';
  /** Note frequency (note-on only), Hz. */
  hz: number;
}

/** The riff's events for `bars` bars, in time order (an off always precedes the next on). */
export function riffTimeline(bars = 1, bpm = RIFF_BPM): NoteEvent[] {
  const step = stepSeconds(bpm);
  const bar = barSeconds(bpm);
  const out: NoteEvent[] = [];
  for (let b = 0; b < bars; b++)
    for (const n of RIFF) {
      const t0 = b * bar + n.step * step;
      out.push({ t: t0, type: 'on', hz: midiToHz(n.midi) });
      out.push({ t: t0 + n.steps * step * GATE, type: 'off', hz: 0 });
    }
  return out.sort((a, b) => a.t - b.t || (a.type === 'off' ? -1 : 1));
}

/** One held note: on at 0, off at `holdSeconds`. */
export function heldNote(hz: number, holdSeconds: number): NoteEvent[] {
  return [
    { t: 0, type: 'on', hz },
    { t: holdSeconds, type: 'off', hz: 0 },
  ];
}

/** Notes for the hold-to-play buttons (the riff's range and a little above). */
export const PLAY_NOTES: readonly { label: string; midi: number }[] =
  Object.freeze([
    { label: 'E1', midi: 28 },
    { label: 'G1', midi: 31 },
    { label: 'A1', midi: 33 },
    { label: 'C2', midi: 36 },
    { label: 'D2', midi: 38 },
    { label: 'E2', midi: 40 },
  ]);

// ------------------------------------------------------------------ tempo-synced LFO

export type LfoDivision =
  'off' | '1/4' | '1/4T' | '1/8' | '1/8T' | '1/16' | '1/16T';

/** The vowel LFO's rate choices, slowest first. */
export const LFO_DIVISIONS: readonly LfoDivision[] = [
  'off',
  '1/4',
  '1/4T',
  '1/8',
  '1/8T',
  '1/16',
  '1/16T',
];

export function isLfoDivision(v: unknown): v is LfoDivision {
  return LFO_DIVISIONS.includes(v as LfoDivision);
}

/** LFO rate for a division at 140 bpm, Hz ('off' = 0: the LFO stands still). */
export function lfoRateHz(div: LfoDivision, bpm = RIFF_BPM): number {
  return div === 'off' ? 0 : syncedRateHz(bpm, div);
}

/** Readable label: "1/8 (6.67 Hz)", "Off". */
export function lfoDivisionLabel(div: LfoDivision, bpm = RIFF_BPM): string {
  if (div === 'off') return 'Off';
  const name = div.endsWith('T') ? `${div.slice(0, -1)} triplet` : div;
  return `${name} (${lfoRateHz(div, bpm).toFixed(2)} Hz)`;
}

// ------------------------------------------------------------------ live player

export interface RiffClock {
  /** Monotonic time, s. */
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export const BROWSER_CLOCK: RiffClock = {
  now: () => performance.now() / 1000,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface RiffTarget {
  noteOn(hz: number): void;
  noteOff(): void;
}

/**
 * Loops the riff on a target. Each timer wake-up fires every event that is due (so a late
 * timer catches up instead of drifting) and sleeps until the next one. Times are absolute from
 * the start, so the tempo never drifts.
 */
export class RiffPlayer {
  private handle: unknown = null;
  private start = 0;
  private bar = 0;
  private index = 0;
  private readonly events: NoteEvent[];
  private readonly barLen: number;
  private running = false;

  constructor(
    private readonly target: RiffTarget,
    private readonly clock: RiffClock = BROWSER_CLOCK,
    bpm = RIFF_BPM,
  ) {
    this.events = riffTimeline(1, bpm);
    this.barLen = barSeconds(bpm);
  }

  get playing(): boolean {
    return this.running;
  }

  play(): void {
    if (this.running) return;
    this.running = true;
    this.start = this.clock.now();
    this.bar = 0;
    this.index = 0;
    this.tick();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.handle !== null) this.clock.clearTimer(this.handle);
    this.handle = null;
    this.target.noteOff();
  }

  private due(): number {
    return this.start + this.bar * this.barLen + this.events[this.index].t;
  }

  private tick = (): void => {
    this.handle = null;
    if (!this.running) return;
    const now = this.clock.now();
    while (this.due() <= now) {
      const e = this.events[this.index];
      if (e.type === 'on') this.target.noteOn(e.hz);
      else this.target.noteOff();
      this.index++;
      if (this.index >= this.events.length) {
        this.index = 0;
        this.bar++;
      }
    }
    const wait = Math.max(0, (this.due() - this.clock.now()) * 1000);
    this.handle = this.clock.setTimer(this.tick, wait);
  };
}
