/**
 * DOM version of <AudioError> for the plain-script dev pages (src/pages/dev). Same markup and
 * the same stylesheet, so an insecure-page failure looks identical everywhere.
 */

import './audio-error.css';

export interface MessagePart {
  text: string;
  code: boolean;
}

/** Splits a message on backticks: the quoted parts are commands to render as <code>. */
export function messageParts(message: string): MessagePart[] {
  return message
    .split(/`([^`]+)`/)
    .map((text, i) => ({ text, code: i % 2 === 1 }))
    .filter((p) => p.text !== '');
}

/** Fills `host` with the caution callout. Pass an empty message to clear it. */
export function showAudioError(
  host: HTMLElement,
  message: string,
  title = 'Audio problem',
): void {
  host.replaceChildren();
  if (!message) return;
  const box = document.createElement('div');
  box.className = 'audio-error';
  box.setAttribute('role', 'alert');
  const head = document.createElement('p');
  head.className = 'audio-error-title';
  head.textContent = title;
  const body = document.createElement('p');
  body.className = 'audio-error-body';
  for (const part of messageParts(message)) {
    if (part.code) {
      const code = document.createElement('code');
      code.textContent = part.text;
      body.append(code);
    } else {
      body.append(part.text);
    }
  }
  box.append(head, body);
  host.append(box);
}
