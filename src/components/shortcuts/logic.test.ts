import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createLearnedStore,
  entriesForKey,
  filterShortcuts,
  formatKeys,
  groupBy,
  normalizeKey,
  usedKeys,
} from './logic';
import type { ShortcutEntry } from '../../data/shortcuts.schema';

const SRC =
  'https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/x.htm';
const e = (p: Partial<ShortcutEntry> & { id: string }): ShortcutEntry => ({
  keys: [],
  action: 'Action',
  window: 'Global',
  task: 'editing',
  source: SRC,
  ...p,
});
const sample: ShortcutEntry[] = [
  e({ id: 'a', keys: ['Ctrl', 'S'], action: 'Save project', task: 'file' }),
  e({
    id: 'b',
    keys: ['Ctrl', 'Shift', 'S'],
    action: 'Save new version',
    task: 'file',
  }),
  e({
    id: 'c',
    keys: ['Alt'],
    mouse: 'Alt + drag',
    action: 'Slice notes',
    window: 'Piano roll',
  }),
  e({
    id: 'd',
    keys: ['F6'],
    action: 'Show Mixer',
    window: 'Global',
    task: 'view',
    note: 'toggle',
  }),
];
const ids = (xs: ShortcutEntry[]) => xs.map((x) => x.id);

describe('filterShortcuts', () => {
  it('returns all with empty filter', () => {
    expect(filterShortcuts(sample, {})).toHaveLength(4);
  });
  it('searches action, keys, mouse and note case-insensitively', () => {
    expect(ids(filterShortcuts(sample, { query: 'SAVE' }))).toEqual(['a', 'b']);
    expect(ids(filterShortcuts(sample, { query: 'ctrl+shift' }))).toEqual([
      'b',
    ]);
    expect(ids(filterShortcuts(sample, { query: 'drag' }))).toEqual(['c']);
    expect(ids(filterShortcuts(sample, { query: 'toggle' }))).toEqual(['d']);
  });
  it('filters by window and task and combines', () => {
    expect(ids(filterShortcuts(sample, { window: 'Piano roll' }))).toEqual([
      'c',
    ]);
    expect(filterShortcuts(sample, { task: 'file' })).toHaveLength(2);
    expect(
      ids(filterShortcuts(sample, { task: 'file', query: 'version' })),
    ).toEqual(['b']);
    expect(filterShortcuts(sample, { window: 'Mixer' })).toEqual([]);
  });
});

describe('grouping and key lookup', () => {
  it('groups by window and task preserving order', () => {
    expect([...groupBy(sample, 'window').keys()]).toEqual([
      'Global',
      'Piano roll',
    ]);
    expect(groupBy(sample, 'task').get('file')).toHaveLength(2);
  });
  it('normalizes key names', () => {
    expect(normalizeKey(' ctrl ')).toBe('Ctrl');
    expect(normalizeKey('s')).toBe('S');
    expect(normalizeKey('f6')).toBe('F6');
    expect(normalizeKey('control')).toBe('Ctrl');
  });
  it('finds entries by key and lists used keys', () => {
    expect(ids(entriesForKey(sample, 'shift'))).toEqual(['b']);
    expect(ids(entriesForKey(sample, 'S'))).toEqual(['a', 'b']);
    expect(usedKeys(sample).has('F6')).toBe(true);
  });
  it('formats keys', () => {
    expect(formatKeys(sample[1])).toBe('Ctrl + Shift + S');
    expect(formatKeys(sample[2])).toBe('Alt + drag');
  });
});

describe('createLearnedStore', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    };
  };
  it('persists to storage', () => {
    const st = memory();
    const s = createLearnedStore(() => st);
    s.toggle('a');
    expect(s.has('a')).toBe(true);
    expect(createLearnedStore(() => st).has('a')).toBe(true);
    s.toggle('a');
    expect(s.has('a')).toBe(false);
  });
  it('works when storage getter throws', () => {
    const s = createLearnedStore(() => {
      throw new Error('denied');
    });
    s.toggle('a');
    expect(s.has('a')).toBe(true);
    expect(s.count()).toBe(1);
  });
  it('works when getItem/setItem throw', () => {
    const bad = {
      getItem: () => {
        throw new Error('x');
      },
      setItem: () => {
        throw new Error('y');
      },
    };
    const s = createLearnedStore(() => bad);
    s.toggle('z');
    expect(s.has('z')).toBe(true);
  });
  it('ignores corrupt stored data and notifies subscribers', () => {
    const st = { getItem: () => '{not json', setItem: () => {} };
    const s = createLearnedStore(() => st);
    expect(s.count()).toBe(0);
    let n = 0;
    s.subscribe(() => n++);
    s.toggle('q');
    expect(n).toBe(1);
  });
});

describe('print stylesheet', () => {
  const css = readFileSync(
    resolve(process.cwd(), 'src/components/shortcuts/shortcuts.css'),
    'utf8',
  );
  it('puts one window per printed page', () => {
    expect(css).toMatch(/@media print/);
    expect(css).toMatch(/\.print-window\s*\{[^}]*break-after:\s*page/);
    expect(css).toMatch(
      /\.print-window:last-child\s*\{[^}]*break-after:\s*auto/,
    );
    expect(css).toMatch(/break-inside:\s*avoid/);
  });
});
