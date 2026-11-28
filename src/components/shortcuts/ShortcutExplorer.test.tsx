import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import fixture from '../../../tests/fixtures/shortcuts-test-fixture.json';
import { shortcutsFileSchema } from '../../data/shortcuts.schema';
import ShortcutExplorer from './ShortcutExplorer';

const { entries } = shortcutsFileSchema.parse(fixture);
afterEach(cleanup);

describe('ShortcutExplorer', () => {
  it('shows an empty state with no entries', () => {
    render(<ShortcutExplorer entries={[]} />);
    expect(screen.getByRole('status').textContent).toMatch(/No shortcuts/);
  });
  it('filters by search and shows a no-match message', () => {
    render(<ShortcutExplorer entries={entries} />);
    const box = screen.getByLabelText('Search shortcuts');
    fireEvent.input(box, { target: { value: 'two' } });
    expect(screen.getAllByText(/Fixture action two/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/Fixture action one/).length).toBe(1); // print card only
    fireEvent.input(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No shortcuts match.')).toBeTruthy();
  });
  it('clicking a key filters to entries using it', () => {
    render(<ShortcutExplorer entries={entries} />);
    fireEvent.click(screen.getByRole('button', { name: 'Q' }));
    expect(screen.getByText(/Showing shortcuts that use/)).toBeTruthy();
  });
  it('works when localStorage throws', () => {
    const orig = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      render(<ShortcutExplorer entries={entries} />);
      fireEvent.click(screen.getByLabelText('Learn mode'));
      fireEvent.click(screen.getByLabelText('Learned: Fixture action one'));
      expect(screen.getByText('1 / 2 learned')).toBeTruthy();
    } finally {
      if (orig) Object.defineProperty(window, 'localStorage', orig);
    }
  });
});
