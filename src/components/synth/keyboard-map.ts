/**
 * Computer-keyboard and on-screen piano mapping for the synth demos.
 *
 * Uses KeyboardEvent.code (the physical key), so the piano shape is the same on QWERTY, QWERTZ
 * and AZERTY layouts: the home row is the white keys, the row above is the black keys.
 * Note names use scientific pitch notation (MIDI 60 = C4); some DAWs number octaves differently.
 */

export const KEY_CODE_OFFSETS: Readonly<Record<string, number>> = Object.freeze(
  {
    KeyA: 0,
    KeyW: 1,
    KeyS: 2,
    KeyE: 3,
    KeyD: 4,
    KeyF: 5,
    KeyT: 6,
    KeyG: 7,
    KeyY: 8,
    KeyH: 9,
    KeyU: 10,
    KeyJ: 11,
    KeyK: 12,
    KeyO: 13,
    KeyL: 14,
    KeyP: 15,
    Semicolon: 16,
  },
);

export const OCTAVE_DOWN_CODE = 'KeyZ';
export const OCTAVE_UP_CODE = 'KeyX';

/** C3: the on-screen keyboard shows two octaves from here (C3..C5). */
export const DEFAULT_BASE_NOTE = 48;
export const MIN_BASE_NOTE = 24;
export const MAX_BASE_NOTE = 96;
/** On-screen range above the base note, semitones. */
export const KEYBOARD_SPAN = 24;

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(note: number): string {
  return `${NAMES[((note % 12) + 12) % 12]}${Math.floor(note / 12) - 1}`;
}

export function isBlackKey(note: number): boolean {
  return NAMES[((note % 12) + 12) % 12].includes('#');
}

export interface KeyInfo {
  note: number;
  black: boolean;
  name: string;
}

/** Keys from `low` to `high` inclusive. */
export function keyboardKeys(low: number, high: number): KeyInfo[] {
  const out: KeyInfo[] = [];
  for (let n = low; n <= high; n++) {
    out.push({ note: n, black: isBlackKey(n), name: noteName(n) });
  }
  return out;
}

export function noteForCode(code: string, baseNote: number): number | null {
  const off = KEY_CODE_OFFSETS[code];
  return off === undefined ? null : baseNote + off;
}

/** Keys with Ctrl, Cmd/Meta or Alt are shortcuts: never play them, never block them. */
export function isPlayableKeyEvent(e: {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): boolean {
  return !e.ctrlKey && !e.metaKey && !e.altKey;
}

export function shiftBase(base: number, octaves: number): number {
  return Math.min(MAX_BASE_NOTE, Math.max(MIN_BASE_NOTE, base + 12 * octaves));
}
