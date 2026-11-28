import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { InsecureContextError } from '../../audio/worklet-support';

const ORIGIN = 'http://10.0.110.180:4321';

vi.mock('../eq/page-engine', () => ({
  audioBase: '/audio/',
  getManifest: async () => ({ stems: [] }),
  session: {
    owner: null,
    engine: () => {
      throw new Error('engine must not be reached when claim fails');
    },
    claim: async () => {
      throw new InsecureContextError(ORIGIN);
    },
    loadStems: async () => {},
    release: () => {},
    subscribe: () => () => {},
  },
}));

const { default: BandGame } = await import('./BandGame');

afterEach(cleanup);

describe('ear-training game, start fails on an insecure page', () => {
  it('shows the InsecureContextError message on the page, not only in the console', async () => {
    render(<BandGame seed={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    const alert = await screen.findByRole('alert');
    expect(alert.classList.contains('audio-error')).toBe(true);
    expect(alert.textContent).toContain('secure page (https:// or localhost)');
    expect(alert.textContent).toContain(`You opened ${ORIGIN}.`);
    expect(alert.textContent).toContain('npm run dev:lan');
    // the game is still startable again afterwards
    expect(
      (screen.getByRole('button', { name: 'Start game' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});
