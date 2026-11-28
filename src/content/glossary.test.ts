import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { glossaryEntrySchema } from './schemas';
import {
  assertGlossaryIds,
  findTerm,
  GlossaryTermError,
  sortTerms,
} from './glossary-lookup';
import terms from './glossary/terms.json';

const entries = (terms as unknown[]).map((e) => glossaryEntrySchema.parse(e));

describe('glossary data', () => {
  it('every entry matches the schema and ids are unique', () => {
    const ids = entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('seeds the core compression terms', () => {
    const ids = entries.map((e) => e.id);
    for (const id of [
      'dynamic-range',
      'dbfs',
      'threshold',
      'ratio',
      'knee',
      'attack',
      'release',
      'makeup-gain',
      'gain-reduction',
      'transfer-curve',
      'rms',
      'peak',
      'lookahead',
      'sidechain',
      'limiter',
      'loudness-matching',
      'transient',
    ]) {
      expect(ids).toContain(id);
    }
  });

  it('seeAlso ids all exist', () => {
    const ids = new Set(entries.map((e) => e.id));
    for (const e of entries)
      for (const s of e.seeAlso)
        expect(ids.has(s), `${e.id} -> ${s}`).toBe(true);
  });

  it('rejects bad entries', () => {
    expect(() =>
      glossaryEntrySchema.parse({ id: 'Bad Id', term: 'x', short: 'y' }),
    ).toThrow();
    expect(() =>
      glossaryEntrySchema.parse({ id: 'ok', term: 'x', short: '' }),
    ).toThrow();
  });
});

describe('lookup', () => {
  it('finds a term by id', () => {
    expect(findTerm(entries, 'ratio').term.toLowerCase()).toContain('ratio');
  });

  it('throws a clear error for a missing id', () => {
    expect(() => findTerm(entries, 'no-such-term')).toThrow(GlossaryTermError);
    expect(() => findTerm(entries, 'no-such-term')).toThrow(
      /Unknown glossary term "no-such-term"/,
    );
  });

  it('assertGlossaryIds lists every missing id with context', () => {
    expect(() =>
      assertGlossaryIds(['ratio', 'nope', 'nada'], entries, 'page.md'),
    ).toThrow(/page\.md.*nope.*nada/s);
    expect(() =>
      assertGlossaryIds(['ratio'], entries, 'page.md'),
    ).not.toThrow();
  });

  it('sortTerms orders alphabetically, case-insensitively', () => {
    const sorted = sortTerms([
      { ...entries[0], term: 'b' },
      { ...entries[0], term: 'A' },
    ]);
    expect(sorted.map((e) => e.term)).toEqual(['A', 'b']);
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('docs frontmatter glossary references', () => {
  it('every `glossary:` id in docs frontmatter exists', () => {
    const docs = walk(resolve(__dirname, 'docs')).filter((f) =>
      /\.mdx?$/.test(f),
    );
    for (const f of docs) {
      const fm =
        /^---\n([\s\S]*?)\n---/.exec(readFileSync(f, 'utf8'))?.[1] ?? '';
      const m = /^glossary:\s*(?:\[([^\]]*)\]|\n((?:\s+-\s*.+\n?)+))/m.exec(fm);
      if (!m) continue;
      const ids = (m[1] ?? m[2] ?? '')
        .split(/[,\n]/)
        .map((s) =>
          s
            .replace(/^\s*-?\s*/, '')
            .replace(/['"]/g, '')
            .trim(),
        )
        .filter(Boolean);
      expect(() => assertGlossaryIds(ids, entries, f)).not.toThrow();
    }
  });
});
