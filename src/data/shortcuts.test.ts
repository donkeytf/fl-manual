import { describe, expect, it } from 'vitest';
import data from './shortcuts.json';
import { shortcutsFileSchema, shortcutEntrySchema } from './shortcuts.schema';

const SRC =
  'https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/basics_shortcuts.htm';
const good = {
  id: 'x',
  keys: ['Ctrl', 'S'],
  action: 'Save',
  window: 'Global',
  task: 'file',
  source: SRC,
};

describe('shortcuts data', () => {
  it('validates against the schema', () => {
    expect(() => shortcutsFileSchema.parse(data)).not.toThrow();
  });
  it('has the sourced entries, all citing the manual shortcuts page', () => {
    const { entries } = shortcutsFileSchema.parse(data);
    expect(entries.length).toBe(272);
    expect(new Set(entries.map((x) => x.source))).toEqual(new Set([SRC]));
  });
  it('has unique ids', () => {
    const ids = shortcutsFileSchema.parse(data).entries.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('shortcut schema', () => {
  it('accepts keyboard entries and mouse-only entries', () => {
    expect(shortcutEntrySchema.safeParse(good).success).toBe(true);
    expect(
      shortcutEntrySchema.safeParse({ ...good, keys: [], mouse: 'Alt + drag' })
        .success,
    ).toBe(true);
  });
  it('rejects entries with neither keys nor mouse', () => {
    expect(shortcutEntrySchema.safeParse({ ...good, keys: [] }).success).toBe(
      false,
    );
  });
  it('rejects non-manual sources, unknown windows and tasks', () => {
    expect(
      shortcutEntrySchema.safeParse({
        ...good,
        source: 'https://example.com/x',
      }).success,
    ).toBe(false);
    expect(
      shortcutEntrySchema.safeParse({ ...good, window: 'Nope' }).success,
    ).toBe(false);
    expect(
      shortcutEntrySchema.safeParse({ ...good, task: 'nope' }).success,
    ).toBe(false);
  });
  it('rejects duplicate ids in a file', () => {
    expect(
      shortcutsFileSchema.safeParse({ entries: [good, good] }).success,
    ).toBe(false);
  });
});
