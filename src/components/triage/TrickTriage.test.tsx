import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/preact';
import TrickTriage from './TrickTriage';

const RAW = [
  '# T',
  '',
  '## Vocals',
  '',
  '- [ ] known [ ] new [ ] skip | **Alpha**: first thing. Source: [Doc](https://example.com/a)',
  '- [ ] known [ ] new [ ] skip | **Beta**: second thing. Source: `TODO-source`',
  '',
  '## Drums',
  '',
  '- [x] known [ ] new [ ] skip | **Gamma**: third thing. Source: [Doc](https://example.com/c)',
  '',
].join('\n');

const noLoad = () => Promise.reject(new Error('no dev server'));

beforeEach(() => {
  try {
    window.localStorage.clear();
  } catch {
    /* ignore */
  }
});
afterEach(cleanup);

const key = (k: string) => fireEvent.keyDown(window, { key: k });

describe('TrickTriage', () => {
  it('shows the first card, the progress count and flags TODO-source', async () => {
    render(<TrickTriage raw={RAW} save={vi.fn()} load={noLoad} />);
    expect(
      screen.getByRole('heading', { name: 'Alpha', level: 3 }),
    ).toBeTruthy();
    expect(screen.getByText('1 / 3 triaged')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: /Doc/ }).getAttribute('target'),
    ).toBe('_blank');
    key('ArrowRight');
    expect(await screen.findByText(/No source yet/)).toBeTruthy();
  });

  it('marks with 1/2/3 and K/N/S calling save with {id, status}', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<TrickTriage raw={RAW} save={save} load={noLoad} />);
    key('1');
    await waitFor(() => expect(save).toHaveBeenCalledWith('alpha', 'known'));
    expect(
      await screen.findByText('Saved to docs/tricks-candidates.md'),
    ).toBeTruthy();
    // advanced to Beta
    key('n');
    await waitFor(() => expect(save).toHaveBeenCalledWith('beta', 'new'));
    expect(screen.getByText('3 / 3 triaged')).toBeTruthy();
    key('ArrowLeft'); // back to Beta (marking advanced to Gamma)
    key('s');
    await waitFor(() => expect(save).toHaveBeenCalledWith('beta', 'skip'));
    key('3'); // Gamma
    await waitFor(() => expect(save).toHaveBeenCalledWith('gamma', 'skip'));
    key('2');
    expect(save).toHaveBeenCalledTimes(5);
  });

  it('U clears the status', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<TrickTriage raw={RAW} save={save} load={noLoad} />);
    key('ArrowRight');
    key('ArrowRight'); // Gamma, already known
    key('u');
    await waitFor(() => expect(save).toHaveBeenCalledWith('gamma', null));
    expect(screen.getByText('0 / 3 triaged')).toBeTruthy();
  });

  it('big buttons also mark and expose pressed state', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<TrickTriage raw={RAW} save={save} load={noLoad} />);
    fireEvent.click(screen.getByRole('button', { name: /^New/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('alpha', 'new'));
  });

  it('ignores shortcuts while typing in a field', () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<TrickTriage raw={RAW} save={save} load={noLoad} />);
    const sel = screen.getByLabelText('Category');
    fireEvent.keyDown(sel, { key: '1' });
    expect(save).not.toHaveBeenCalled();
  });

  it('falls back to localStorage and offers copy/download when save rejects', async () => {
    const save = vi.fn().mockRejectedValue(new Error('offline'));
    render(<TrickTriage raw={RAW} save={save} load={noLoad} />);
    key('2');
    expect(
      await screen.findByText('Not saved to file — dev server only'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Copy markdown/ })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Download tricks-candidates.md/ }),
    ).toBeTruthy();
    expect(window.localStorage.getItem('fl-tricks-triage-v1')).toContain(
      '"alpha":"new"',
    );
    // survives a remount (still offline)
    cleanup();
    render(<TrickTriage raw={RAW} save={save} load={noLoad} />);
    await act(async () => {});
    expect(screen.getByText('2 / 3 triaged')).toBeTruthy();
  });

  it('copies the updated markdown with only that line changed', async () => {
    const save = vi.fn().mockRejectedValue(new Error('offline'));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(<TrickTriage raw={RAW} save={save} load={noLoad} />);
    key('3');
    fireEvent.click(
      await screen.findByRole('button', { name: /Copy markdown/ }),
    );
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toBe(
      RAW.replace(
        '[ ] known [ ] new [ ] skip | **Alpha',
        '[ ] known [ ] new [x] skip | **Alpha',
      ),
    );
  });

  it('still works when localStorage throws', async () => {
    const orig = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      const save = vi.fn().mockRejectedValue(new Error('offline'));
      render(<TrickTriage raw={RAW} save={save} load={noLoad} />);
      key('1');
      expect(
        await screen.findByText('Not saved to file — dev server only'),
      ).toBeTruthy();
    } finally {
      if (orig) Object.defineProperty(window, 'localStorage', orig);
    }
  });

  it('uses the dev server file when load succeeds', async () => {
    const live = RAW.replace(
      '- [ ] known [ ] new [ ] skip | **Alpha',
      '- [ ] known [x] new [ ] skip | **Alpha',
    );
    render(
      <TrickTriage
        raw={RAW}
        save={vi.fn()}
        load={() => Promise.resolve(live)}
      />,
    );
    await waitFor(() => expect(screen.getByText('2 / 3 triaged')).toBeTruthy());
  });

  it('filters by category and by untriaged', () => {
    render(<TrickTriage raw={RAW} save={vi.fn()} load={noLoad} />);
    fireEvent.change(screen.getByLabelText('Category'), {
      target: { value: 'Drums' },
    });
    expect(
      screen.getByRole('heading', { name: 'Gamma', level: 3 }),
    ).toBeTruthy();
    expect(screen.getByText('Card 1 of 1')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show only untriaged'));
    expect(screen.getByText(/Nothing to show/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Category'), {
      target: { value: '' },
    });
    expect(screen.getByText('Card 1 of 2')).toBeTruthy();
  });

  it('list view shows all items with status pills and jumps to a card', () => {
    render(<TrickTriage raw={RAW} save={vi.fn()} load={noLoad} />);
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getAllByRole('row')).toHaveLength(4); // header + 3
    expect(screen.getByText('known', { selector: '.tt-pill' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Gamma' }));
    expect(
      screen.getByRole('heading', { name: 'Gamma', level: 3 }),
    ).toBeTruthy();
  });

  it('shows per-status counts', () => {
    render(<TrickTriage raw={RAW} save={vi.fn()} load={noLoad} />);
    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('1');
    expect(bar.getAttribute('aria-valuemax')).toBe('3');
    expect(screen.getByText('Known 1')).toBeTruthy();
    expect(screen.getByText('New 0')).toBeTruthy();
    expect(screen.getByText('Skip 0')).toBeTruthy();
  });
});
