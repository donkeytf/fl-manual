import type { JSX } from 'preact';
import './ui.css';

export interface StableTextProps {
  /** The text shown now. */
  text: string;
  /**
   * Every other text this slot can show (for numbers, the widest value, e.g.
   * "Matched: B −24.0 dB"). The slot is always as wide as the widest of these, so a
   * status change never resizes it or moves its neighbours.
   */
  sizers: readonly string[];
}

/**
 * Text that keeps a constant width while it changes: the current text and invisible copies
 * of all the alternatives share one grid cell. The copies are `visibility: hidden` and
 * `aria-hidden`, so they take space but are neither seen nor read out. Use it inside status
 * badges and buttons whose label changes (Play / Stop / Loading…).
 */
export function StableText(props: StableTextProps): JSX.Element {
  return (
    <span class="fl-stable">
      <span class="fl-stable-text">{props.text}</span>
      {props.sizers.map((s) => (
        <span key={s} class="fl-stable-sizer" aria-hidden="true">
          {s}
        </span>
      ))}
    </span>
  );
}
