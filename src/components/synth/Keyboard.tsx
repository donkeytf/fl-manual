import type { JSX } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import {
  DEFAULT_BASE_NOTE,
  KEYBOARD_SPAN,
  OCTAVE_DOWN_CODE,
  OCTAVE_UP_CODE,
  isPlayableKeyEvent,
  keyboardKeys,
  noteForCode,
  noteName,
  shiftBase,
} from './keyboard-map';

export interface KeyboardProps {
  onNoteOn: (note: number) => void;
  onNoteOff: (note: number) => void;
  /** Notes to highlight (held in this demo). */
  activeNotes: ReadonlySet<number>;
  label?: string;
}

/**
 * On-screen piano (mouse, pen, multi-touch with glissando) plus computer-keyboard play.
 * Computer keys only work while the keyboard has focus (click it or Tab to it), so the page's
 * own shortcuts keep working everywhere else. Ctrl / Cmd / Alt combinations are never taken.
 */
export function Keyboard(props: KeyboardProps): JSX.Element {
  const [base, setBase] = useState(DEFAULT_BASE_NOTE);
  const baseRef = useRef(base);
  baseRef.current = base;
  const rootRef = useRef<HTMLDivElement>(null);
  /** key code -> note it started (so an octave shift mid-hold releases the right note). */
  const keysDown = useRef(new Map<string, number>());
  /** pointer id -> note under that pointer. */
  const pointers = useRef(new Map<number, number>());
  const propsRef = useRef(props);
  propsRef.current = props;
  const helpId = useId();

  const on = (n: number) => propsRef.current.onNoteOn(n);
  const off = (n: number) => propsRef.current.onNoteOff(n);

  const releaseAll = () => {
    const notes = new Set([
      ...keysDown.current.values(),
      ...pointers.current.values(),
    ]);
    keysDown.current.clear();
    pointers.current.clear();
    for (const n of notes) off(n);
  };

  useEffect(() => {
    // switching windows swallows keyup events: release instead of leaving notes stuck
    const h = () => releaseAll();
    window.addEventListener('blur', h);
    return () => window.removeEventListener('blur', h);
  }, []);

  const onKeyDown = (e: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
    if (!isPlayableKeyEvent(e)) return;
    if (e.code === 'Escape' || e.key === 'Escape') {
      releaseAll();
      rootRef.current?.blur();
      return;
    }
    if (e.code === OCTAVE_DOWN_CODE || e.code === OCTAVE_UP_CODE) {
      e.preventDefault();
      if (!e.repeat)
        setBase((b) => shiftBase(b, e.code === OCTAVE_UP_CODE ? 1 : -1));
      return;
    }
    const note = noteForCode(e.code, baseRef.current);
    if (note === null) return;
    e.preventDefault();
    if (e.repeat || keysDown.current.has(e.code)) return;
    keysDown.current.set(e.code, note);
    on(note);
  };

  const onKeyUp = (e: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
    const note = keysDown.current.get(e.code);
    if (note === undefined) return;
    keysDown.current.delete(e.code);
    off(note);
  };

  const noteAt = (target: EventTarget | null): number | null => {
    const el = (target as Element | null)?.closest?.('[data-note]');
    const v = el?.getAttribute('data-note');
    return v ? Number(v) : null;
  };

  const onPointerDown = (e: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (e.button !== undefined && e.button > 0) return;
    const note = noteAt(e.target);
    if (note === null) return;
    e.preventDefault(); // keep focus handling ours (no text selection, no focus jump)
    rootRef.current?.focus();
    // touch pointers are captured implicitly; release so sliding onto other keys works
    try {
      (e.target as Element).releasePointerCapture?.(e.pointerId);
    } catch {
      /* not captured */
    }
    const prev = pointers.current.get(e.pointerId);
    if (prev !== undefined) off(prev);
    pointers.current.set(e.pointerId, note);
    on(note);
  };

  const onPointerOver = (e: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (prev === undefined) return;
    const note = noteAt(e.target);
    if (note === null || note === prev) return;
    off(prev);
    pointers.current.set(e.pointerId, note);
    on(note);
  };

  const endPointer = (e: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (prev === undefined) return;
    pointers.current.delete(e.pointerId);
    off(prev);
  };

  const keys = keyboardKeys(base, base + KEYBOARD_SPAN);
  const whites = keys.filter((k) => !k.black);
  const whiteW = 100 / whites.length;
  let whiteIndex = 0;

  return (
    <div class="synth-keyboard-wrap">
      <div class="synth-octave">
        <button
          type="button"
          onClick={() => setBase((b) => shiftBase(b, -1))}
          aria-label="Octave down"
        >
          Oct −
        </button>
        <span>
          {noteName(base)}–{noteName(base + KEYBOARD_SPAN)}
        </span>
        <button
          type="button"
          onClick={() => setBase((b) => shiftBase(b, 1))}
          aria-label="Octave up"
        >
          Oct +
        </button>
      </div>
      <div
        ref={rootRef}
        class="synth-keyboard"
        role="group"
        aria-label={props.label ?? 'Synth keyboard'}
        aria-describedby={helpId}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={releaseAll}
        onPointerDown={onPointerDown}
        onPointerOver={onPointerOver}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onPointerLeave={endPointer}
      >
        {keys.map((k) => {
          const active = props.activeNotes.has(k.note);
          if (!k.black) {
            const left = whiteIndex * whiteW;
            whiteIndex++;
            return (
              <div
                key={k.note}
                data-note={k.note}
                class={`synth-key white${active ? ' active' : ''}`}
                style={{ left: `${left}%`, width: `${whiteW}%` }}
                title={k.name}
              >
                {k.note % 12 === 0 && (
                  <span class="synth-key-label">{k.name}</span>
                )}
              </div>
            );
          }
          const left = whiteIndex * whiteW - whiteW * 0.3;
          return (
            <div
              key={k.note}
              data-note={k.note}
              class={`synth-key black${active ? ' active' : ''}`}
              style={{ left: `${left}%`, width: `${whiteW * 0.6}%` }}
              title={k.name}
            />
          );
        })}
      </div>
      <p id={helpId} class="synth-help">
        Click or touch the keys. To use your computer keyboard, click the
        keyboard (or Tab to it) first: <kbd>A</kbd>–<kbd>K</kbd> are the white
        keys, <kbd>W</kbd> <kbd>E</kbd> <kbd>T</kbd> <kbd>Y</kbd> <kbd>U</kbd>{' '}
        the black keys, <kbd>Z</kbd>/<kbd>X</kbd> change the octave,{' '}
        <kbd>Esc</kbd> lets go of the keyboard.
      </p>
    </div>
  );
}
