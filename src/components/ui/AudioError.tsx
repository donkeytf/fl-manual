import type { JSX } from 'preact';
import { messageParts } from './audio-error-dom';

export interface AudioErrorProps {
  /** The error text (an `Error.message`). Nothing is rendered while it is empty. */
  message: string | null | undefined;
  /** Heading above the message. */
  title?: string;
}

/**
 * Shared "audio failed" callout for every demo family, styled like a Starlight caution.
 * Shown instead of (not in addition to) console-only errors, so a reader on an insecure
 * page sees what to do about it. Backtick-quoted text in the message renders as <code>.
 */
export function AudioError(props: AudioErrorProps): JSX.Element | null {
  if (!props.message) return null;
  return (
    <div class="audio-error" role="alert">
      <p class="audio-error-title">{props.title ?? 'Audio problem'}</p>
      <p class="audio-error-body">
        {messageParts(props.message).map((p) =>
          p.code ? <code>{p.text}</code> : p.text,
        )}
      </p>
    </div>
  );
}
