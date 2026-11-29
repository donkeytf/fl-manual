import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  allItems,
  parseSourceLink,
  parseTricks,
  serializeTricks,
  setStatus,
  type Status,
} from './tricks-md';

const real = readFileSync('docs/tricks-candidates.md', 'utf8');

const SAMPLE = [
  '# Title',
  '',
  'Intro text with - [ ] known [ ] new [ ] skip | in prose? no.',
  '',
  '## Vocals',
  '',
  '- [ ] known [ ] new [ ] skip | **Alpha trick**: does a thing. Why: reasons. Source: [Doc](https://example.com/a)',
  '- [ ] known [ ] new [ ] skip | **Beta trick**: other thing. Source: `TODO-source`',
  '',
  '## Drums',
  '',
  '- [ ] known [ ] new [ ] skip | **Alpha trick**: same name again. Source: [Doc](https://example.com/c)',
  '- [ ] known [ ] new skip | **Broken line**: only two boxes. Source: x',
  'trailing prose',
  '',
].join('\n');

const lineOf = (md: string, i: number) => md.split('\n')[i];

describe('tricks-md parse', () => {
  it('parses categories, items, ids and source', () => {
    const p = parseTricks(SAMPLE);
    expect(p.categories.map((c) => c.category)).toEqual(['Vocals', 'Drums']);
    const [a, b] = p.categories[0].items;
    expect(a).toMatchObject({
      id: 'alpha-trick',
      name: 'Alpha trick',
      description: 'does a thing. Why: reasons.',
      status: null,
      lineIndex: 6,
    });
    expect(a.source).toBe('[Doc](https://example.com/a)');
    expect(b.source).toBe('`TODO-source`');
    expect(b.todoSource).toBe(true);
    expect(a.todoSource).toBe(false);
  });

  it('makes duplicate names get unique stable ids', () => {
    const ids = allItems(parseTricks(SAMPLE)).map((i) => i.id);
    expect(ids).toEqual(['alpha-trick', 'beta-trick', 'alpha-trick-2']);
  });

  it('leaves malformed lines out of the item list', () => {
    expect(allItems(parseTricks(SAMPLE))).toHaveLength(3);
  });

  it('parses the real file: 61 items, 7 categories, unique ids, 8 TODO-source', () => {
    const items = allItems(parseTricks(real));
    expect(items).toHaveLength(61);
    expect(new Set(items.map((i) => i.id)).size).toBe(61);
    expect(parseTricks(real).categories).toHaveLength(7);
    expect(items.filter((i) => i.todoSource)).toHaveLength(8);
    for (const i of items) {
      expect(i.name.length).toBeGreaterThan(0);
      expect(i.description.length).toBeGreaterThan(0);
    }
  });

  it('parseSourceLink extracts a markdown link or null', () => {
    expect(parseSourceLink('[Doc](https://example.com/a)')).toEqual({
      text: 'Doc',
      url: 'https://example.com/a',
    });
    expect(parseSourceLink('`TODO-source`')).toBeNull();
  });

  it('keeps items with a "→ card:" suffix parseable and editable', () => {
    const items = allItems(parseTricks(real)).filter((i) =>
      i.source.includes('→ card: /tricks/'),
    );
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) {
      expect(i.status).toBe('new');
      expect(i.todoSource).toBe(false);
      // The suffix must not change how the source link is read.
      expect(parseSourceLink(i.source)).toEqual(
        parseSourceLink(i.source.replace(/ → card: .*$/, '')),
      );
      expect(i.source).toMatch(/ → card: \/tricks\/[a-z0-9-]+\/$/);
    }
    const first = items[0];
    const line = lineOf(real, first.lineIndex);
    const edited = lineOf(setStatus(real, first.id, 'known'), first.lineIndex);
    expect(edited.slice(edited.indexOf(' | '))).toBe(
      line.slice(line.indexOf(' | ')),
    );
  });
});

describe('tricks-md serialize', () => {
  it('round-trips the real file exactly', () => {
    expect(serializeTricks(parseTricks(real))).toBe(real);
  });

  it('round-trips CRLF text exactly and edits only the checkbox part', () => {
    const crlf = SAMPLE.replace(/\n/g, '\r\n');
    expect(serializeTricks(parseTricks(crlf))).toBe(crlf);
    const out = setStatus(crlf, 'alpha-trick', 'new');
    expect(out).toBe(
      crlf.replace(
        '[ ] known [ ] new [ ] skip | **Alpha',
        '[ ] known [x] new [ ] skip | **Alpha',
      ),
    );
  });

  it.each<[Status, string]>([
    ['known', '- [x] known [ ] new [ ] skip'],
    ['new', '- [ ] known [x] new [ ] skip'],
    ['skip', '- [ ] known [ ] new [x] skip'],
  ])('sets %s touching only that line', (status, prefix) => {
    const out = setStatus(SAMPLE, 'beta-trick', status);
    const before = SAMPLE.split('\n');
    const after = out.split('\n');
    expect(after).toHaveLength(before.length);
    after.forEach((l, i) => {
      if (i === 7) {
        expect(l.startsWith(prefix + ' | **Beta trick**')).toBe(true);
        expect(l.slice(prefix.length)).toBe(before[i].slice(prefix.length));
      } else expect(l).toBe(before[i]);
    });
    const item = allItems(parseTricks(out)).find((i) => i.id === 'beta-trick');
    expect(item?.status).toBe(status);
  });

  it('clears a status with null and is idempotent', () => {
    const marked = setStatus(SAMPLE, 'alpha-trick', 'skip');
    expect(setStatus(marked, 'alpha-trick', 'skip')).toBe(marked);
    expect(setStatus(marked, 'alpha-trick', null)).toBe(SAMPLE);
  });

  it('targets the right duplicate-named item', () => {
    const out = setStatus(SAMPLE, 'alpha-trick-2', 'known');
    expect(lineOf(out, 11).startsWith('- [x] known')).toBe(true);
    expect(lineOf(out, 6)).toBe(lineOf(SAMPLE, 6));
  });

  it('leaves malformed lines untouched and unknown ids throw', () => {
    const out = setStatus(SAMPLE, 'alpha-trick', 'new');
    expect(lineOf(out, 12)).toBe(lineOf(SAMPLE, 12));
    expect(lineOf(out, 13)).toBe('trailing prose');
    expect(() => setStatus(SAMPLE, 'nope', 'new')).toThrow(/unknown id/);
  });

  it('normalises a line with two ticks only when its status is changed', () => {
    const two = SAMPLE.replace(
      '- [ ] known [ ] new [ ] skip | **Alpha trick',
      '- [x] known [x] new [ ] skip | **Alpha trick',
    );
    const p = parseTricks(two);
    const a = allItems(p)[0];
    expect(a.status).toBe('known'); // first tick wins
    expect(a.ambiguous).toBe(true);
    expect(serializeTricks(p)).toBe(two); // untouched while unchanged
    const out = setStatus(two, 'alpha-trick', 'new');
    expect(
      lineOf(out, 6).startsWith('- [ ] known [x] new [ ] skip | **Alpha'),
    ).toBe(true);
    expect(allItems(parseTricks(out))[0].ambiguous).toBe(false);
  });

  it('accepts uppercase X as a tick', () => {
    const up = SAMPLE.replace(
      '- [ ] known [ ] new [ ] skip | **Beta',
      '- [ ] known [X] new [ ] skip | **Beta',
    );
    expect(allItems(parseTricks(up))[1].status).toBe('new');
  });
});
