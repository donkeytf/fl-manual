import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/preact';
import { AudioError } from './AudioError';
import { messageParts, showAudioError } from './audio-error-dom';
import { insecureContextMessage } from '../../audio/worklet-support';

afterEach(cleanup);

describe('AudioError', () => {
  it('renders nothing without a message', () => {
    const { container } = render(<AudioError message={null} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows the message in an alert with a caution style hook', () => {
    render(<AudioError message="Could not load stem x: HTTP 404" />);
    const alert = screen.getByRole('alert');
    expect(alert.classList.contains('audio-error')).toBe(true);
    expect(alert.textContent).toContain('Could not load stem x: HTTP 404');
  });

  it('shows the full insecure-context guidance, with commands as code', () => {
    const msg = insecureContextMessage('http://10.0.110.180:4321');
    render(<AudioError message={msg} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('secure page (https:// or localhost)');
    expect(alert.textContent).toContain('http://10.0.110.180:4321');
    expect(alert.querySelector('code')?.textContent).toBe('npm run dev:lan');
  });
});

describe('showAudioError (dev pages)', () => {
  it('splits backtick commands out of the text', () => {
    expect(messageParts('Run `npm run dev:lan` now')).toEqual([
      { text: 'Run ', code: false },
      { text: 'npm run dev:lan', code: true },
      { text: ' now', code: false },
    ]);
  });

  it('fills the host with the same callout and clears it on an empty message', () => {
    const host = document.createElement('div');
    showAudioError(host, insecureContextMessage('http://10.0.110.180:4321'));
    const box = host.querySelector('.audio-error');
    expect(box?.getAttribute('role')).toBe('alert');
    expect(box?.textContent).toContain('You opened http://10.0.110.180:4321.');
    expect(host.querySelector('code')?.textContent).toBe('npm run dev:lan');
    showAudioError(host, '');
    expect(host.innerHTML).toBe('');
  });
});
