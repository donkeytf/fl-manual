/**
 * The 16-step glitch pattern editor: a brush (which effect a click paints), an optional slice
 * length for stutter and reverse steps, and 16 fixed-width step buttons, one per 1/16 of the bar.
 *
 * Keyboard: Tab reaches the steps as one stop (roving tabindex, role="toolbar"); Left/Right move
 * between steps, Home/End jump to the first/last, Enter or Space paints the brush on the focused
 * step (painting the same effect again clears it), Delete or Backspace clears it. Each step's
 * accessible name says its position and effect ("Step 13, beat 4: stutter, 1/32").
 *
 * Fixed layout: the step buttons have a fixed size and show one letter, and the playhead is an
 * outline (no text change), so nothing moves while the loop plays.
 */
import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type {
  GlitchFx,
  GlitchStep,
  NoteDivision,
} from '../../audio/glitch-sequencer-core';
import { STEP_FX, fxLetter, stepName } from './model';

export const BRUSH_DIVISIONS: readonly (NoteDivision | null)[] = [
  null,
  '1/8',
  '1/16',
  '1/32',
  '1/64',
  '1/16T',
  '1/32T',
];

export interface StepGridProps {
  pattern: readonly GlitchStep[];
  /** Step under the playhead (null when stopped). */
  playhead: number | null;
  onPaint(i: number, fx: GlitchFx, division: NoteDivision | null): void;
  /** Accessible group name. */
  label?: string;
}

export function StepGrid(props: StepGridProps): JSX.Element {
  const [brush, setBrush] = useState<GlitchFx>('stutter');
  const [division, setDivision] = useState<NoteDivision | null>(null);
  const [focus, setFocus] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const n = props.pattern.length;

  const move = (i: number) => {
    const k = Math.max(0, Math.min(n - 1, i));
    setFocus(k);
    refs.current[k]?.focus();
  };
  const onKey = (
    e: JSX.TargetedKeyboardEvent<HTMLButtonElement>,
    i: number,
  ) => {
    switch (e.key) {
      case 'ArrowRight':
        move(i + 1);
        break;
      case 'ArrowLeft':
        move(i - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(n - 1);
        break;
      case 'Delete':
      case 'Backspace':
        props.onPaint(i, 'off', null);
        break;
      default:
        return; // Enter and Space click the button
    }
    e.preventDefault();
  };
  const divisionApplies = brush === 'stutter' || brush === 'reverse';

  return (
    <div class="gl-steps">
      <fieldset class="gl-brush">
        <legend>Paint with</legend>
        {STEP_FX.map((f) => (
          <label key={f.fx}>
            <input
              type="radio"
              name={`gl-brush-${props.label ?? 'steps'}`}
              checked={brush === f.fx}
              onChange={() => setBrush(f.fx)}
            />{' '}
            <span class="gl-letter" data-fx={f.fx} aria-hidden="true">
              {f.letter}
            </span>{' '}
            {f.label}
          </label>
        ))}
      </fieldset>
      <label class="gl-select">
        Slice length for stutter and reverse steps{' '}
        <select
          value={division ?? ''}
          disabled={!divisionApplies}
          onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value;
            setDivision(v ? (v as NoteDivision) : null);
          }}
        >
          {BRUSH_DIVISIONS.map((d) => (
            <option key={d ?? 'stage'} value={d ?? ''}>
              {d ?? 'The stage setting'}
            </option>
          ))}
        </select>
      </label>
      <div
        class="gl-grid"
        role="toolbar"
        aria-label={props.label ?? 'Glitch pattern, 16 steps of 1/16'}
        data-testid="step-grid"
      >
        {props.pattern.map((s, i) => (
          <button
            key={i}
            type="button"
            ref={(el) => {
              refs.current[i] = el;
            }}
            class="gl-step"
            tabIndex={i === focus ? 0 : -1}
            data-fx={s.fx}
            data-beat={i % 4 === 0 ? 'true' : 'false'}
            data-playing={props.playhead === i ? 'true' : 'false'}
            aria-pressed={s.fx !== 'off'}
            aria-label={stepName(i, s)}
            onFocus={() => setFocus(i)}
            onKeyDown={(e) => onKey(e, i)}
            onClick={() =>
              props.onPaint(i, brush, divisionApplies ? division : null)
            }
          >
            <span class="gl-step-letter" aria-hidden="true">
              {fxLetter(s.fx)}
            </span>
            <span class="gl-step-div" aria-hidden="true">
              {s.division ? s.division.slice(2) : ' '}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
