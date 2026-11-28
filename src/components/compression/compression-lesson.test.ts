// Structure check for the compression flagship lesson (Plans.md 3.1 DoD): the 14 sections
// are present in order, and each has a live demo, a "Try this" prompt and a glossary link;
// every deep-dive <details> box is collapsed by default.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_CONFIGS, isDemoId } from './demos';

const root = resolve(__dirname, '../../..');
const mdx = readFileSync(
  resolve(root, 'src/content/docs/concepts/compression.mdx'),
  'utf8',
);
const terms = JSON.parse(
  readFileSync(resolve(root, 'src/content/glossary/terms.json'), 'utf8'),
) as { id: string }[];
const termIds = new Set(terms.map((t) => t.id));

const EXPECTED = [
  /dynamic range/i,
  /threshold/i,
  /ratio/i,
  /transfer curve/i,
  /attack and release/i,
  /knee/i,
  /makeup gain and the loudness trap/i,
  /detection: peak or rms/i,
  /lookahead/i,
  /sidechain and ducking/i,
  /parallel compression/i,
  /limiting/i,
  /compressor types: vca, fet, opto and vari-mu/i,
  /playground/i,
];

const [, frontmatter = '', body = ''] =
  mdx.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];

/** `## ` sections of the body: heading text plus everything up to the next `## `. */
function sections(): { title: string; text: string }[] {
  const parts = body.split(/^## /m).slice(1);
  return parts.map((p) => {
    const nl = p.indexOf('\n');
    return { title: p.slice(0, nl).trim(), text: p.slice(nl + 1) };
  });
}

/** Island tags: a capitalised component with client:visible (props may span lines). */
function demoTags(text: string): string[] {
  return [
    ...text.matchAll(/<([A-Z]\w*)\b[^>]*?\bclient:visible\b[^>]*?\/>/g),
  ].map((m) => m[0]);
}

function frontmatterList(key: string): string[] {
  const m = frontmatter.match(new RegExp(`^${key}:\\n((?:  - .*\\n?)+)`, 'm'));
  return m ? [...m[1].matchAll(/ {2}- (.+)/g)].map((x) => x[1].trim()) : [];
}

describe('compression lesson structure', () => {
  const secs = sections();

  it('is a concept lesson', () => {
    expect(frontmatter).toMatch(/^type: concept$/m);
    expect(frontmatter).toMatch(/^whyItMatters: \S/m);
  });

  it('has the 14 sections in order', () => {
    expect(secs).toHaveLength(EXPECTED.length);
    secs.forEach((s, i) => {
      expect(s.title, `section ${i + 1}`).toMatch(EXPECTED[i]);
      expect(s.title.startsWith(`${i + 1}. `), s.title).toBe(true);
    });
  });

  it.each(EXPECTED.map((_, i) => i))(
    'section %i has exactly one live demo, a "Try this" and a <Term>',
    (i) => {
      const s = secs[i];
      const demos = demoTags(s.text);
      expect(demos, s.title).toHaveLength(1);
      expect(s.text, s.title).toMatch(/Try this/);
      expect(s.text, s.title).toMatch(/<Term id="[a-z0-9-]+">/);
      expect(s.text, s.title).toMatch(/\*\*Why this matters:\*\*/);
    },
  );

  it('every demo id exists, is used once, and matches the frontmatter list', () => {
    const ids = demoTags(body).map(
      (t) => t.match(/\bdemo="([^"]+)"/)?.[1] ?? '',
    );
    for (const id of ids) expect(isDemoId(id), id).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(frontmatterList('demos')).toEqual(ids);
    expect(Object.keys(DEMO_CONFIGS).sort()).toEqual([...ids].sort());
  });

  it('every <Term> id exists in the glossary and is listed in the frontmatter', () => {
    const used = new Set(
      [...body.matchAll(/<Term id="([^"]+)">/g)].map((m) => m[1]),
    );
    const listed = new Set(frontmatterList('glossary'));
    for (const id of used) {
      expect(termIds.has(id), id).toBe(true);
      expect(listed.has(id), `${id} missing from frontmatter glossary`).toBe(
        true,
      );
    }
  });

  it('has deep-dive boxes, and none of them is open by default', () => {
    const tags = [...body.matchAll(/<details\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(10);
    for (const t of tags) expect(t).not.toMatch(/\bopen\b/);
    expect(body.match(/<\/details>/g)?.length).toBe(tags.length);
  });

  it('cites only eq. (4) of the paper (the detector equation numbers are unverified)', () => {
    const eqs = [...body.matchAll(/eq(?:uation)?\.?\s*\(?(\d+)\)?/gi)].map(
      (m) => m[1],
    );
    expect(eqs.length).toBeGreaterThan(0);
    for (const n of eqs) expect(n).toBe('4');
  });
});
