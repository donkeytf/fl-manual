import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentTypeSchema } from '../../content/schemas';
import { PENDING_LOCATION, SYNTH_GUIDE_CONCEPTS } from './guide-concepts';

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

/** Minimal YAML subset reader for this repo's frontmatter: scalars, scalar lists, lists of maps. */
function frontmatter(src: string): Record<string, unknown> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (!m) throw new Error('no frontmatter');
  const out: Record<string, unknown> = {};
  const scalar = (v: string): unknown => {
    const s = v.trim();
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
    if (/^".*"$/.test(s)) return JSON.parse(s);
    return s;
  };
  let key = '';
  for (const line of m[1].split('\n')) {
    const top = /^([A-Za-z]+):\s?(.*)$/.exec(line);
    if (top) {
      key = top[1];
      out[key] = top[2] === '' ? [] : scalar(top[2]);
      continue;
    }
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item) {
      const kv = /^([A-Za-z]+):\s(.*)$/.exec(item[1]);
      (out[key] as unknown[]).push(
        kv ? { [kv[1]]: scalar(kv[2]) } : scalar(item[1]),
      );
      continue;
    }
    const cont = /^\s+([A-Za-z]+):\s(.*)$/.exec(line);
    if (cont) {
      const list = out[key] as Record<string, unknown>[];
      list[list.length - 1][cont[1]] = scalar(cont[2]);
    }
  }
  return out;
}

/** Rows of the table under "## Concept map": cells, trimmed. */
function conceptRows(src: string): string[][] {
  const start = src.indexOf('## Concept map');
  expect(start).toBeGreaterThan(0);
  const rest = src.slice(start).split('\n').slice(1);
  const rows: string[][] = [];
  for (const line of rest) {
    if (line.startsWith('## ')) break;
    if (!line.startsWith('|')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (/^-+$/.test(cells[0]) || cells[0] === 'Concept') continue;
    rows.push(cells);
  }
  return rows;
}

const GUIDES = [
  {
    file: 'src/content/docs/tool-guides/vital.mdx',
    pluginName: 'Vital',
    pluginVersion: 'Vital: unknown',
  },
  {
    file: 'src/content/docs/tool-guides/serum-2.mdx',
    pluginName: 'Serum 2',
    pluginVersion: 'Serum 2 (current)',
  },
];

describe.each(GUIDES)('$pluginName tool guide', (g) => {
  const src = read(g.file);
  const fm = frontmatter(src);

  it('satisfies the tool-guide schema, as a draft', () => {
    const r = contentTypeSchema.safeParse(fm);
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    expect(fm).toMatchObject({
      type: 'tool-guide',
      pluginName: g.pluginName,
      pluginVersion: g.pluginVersion,
      verifiedInFL: false,
      concepts: ['synthesis'],
    });
  });

  it('has one concept-map row per synthesis concept, in order, linked to the lesson', () => {
    const rows = conceptRows(src);
    expect(rows.map((r) => r[0])).toEqual(
      SYNTH_GUIDE_CONCEPTS.map((c) => c.name),
    );
    rows.forEach((r, i) => {
      expect(r[1]).toContain(
        `../../concepts/synthesis/#${SYNTH_GUIDE_CONCEPTS[i].anchor}`,
      );
    });
  });

  it('every location is either pending or backed by an official source in the same row', () => {
    const sourceUrls = (fm.sources as { url: string }[]).map((s) => s.url);
    for (const r of conceptRows(src)) {
      const [, , location, , source] = r;
      expect(location.length).toBeGreaterThan(0);
      if (location === PENDING_LOCATION) continue;
      const links = [...source.matchAll(/\]\((https?:\/\/[^)]+)\)/g)].map(
        (m) => m[1],
      );
      expect(
        links.length,
        `${r[0]}: a filled location needs a source link`,
      ).toBeGreaterThan(0);
      for (const l of links) expect(sourceUrls).toContain(l);
    }
  });
});

describe('lesson anchors', () => {
  it('every anchor the guides use matches a lesson heading', () => {
    const lesson = read('src/content/docs/concepts/synthesis.mdx');
    const slugs = [...lesson.matchAll(/^## (.+)$/gm)].map((m) =>
      m[1]
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .replace(/\s/g, '-'),
    );
    for (const c of SYNTH_GUIDE_CONCEPTS) expect(slugs).toContain(c.anchor);
  });
});

describe('Vital guide', () => {
  it('fills no location: there is no official manual to source them from', () => {
    for (const r of conceptRows(
      read('src/content/docs/tool-guides/vital.mdx'),
    )) {
      expect(r[2]).toBe(PENDING_LOCATION);
    }
  });
});
