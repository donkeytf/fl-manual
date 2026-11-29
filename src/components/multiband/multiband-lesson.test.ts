// Structure check for the multiband lesson (Plans.md 5.2: the 3.1 lesson DoD): the seven
// sections are present in order, each has exactly one live demo, a "Try this" prompt, a
// "Why this matters" and a glossary link; deep-dive boxes are collapsed; the tool guides
// that don't exist yet are plain "coming soon" text, not links; Song B is never mentioned
// as a source.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_CONFIGS, isDemoId } from './demos';

const root = resolve(__dirname, '../../..');
const mdx = readFileSync(
  resolve(root, 'src/content/docs/concepts/multiband-compression.mdx'),
  'utf8',
);
const terms = JSON.parse(
  readFileSync(resolve(root, 'src/content/glossary/terms.json'), 'utf8'),
) as { id: string }[];
const termIds = new Set(terms.map((t) => t.id));

const EXPECTED = [
  /why multiband/i,
  /crossovers/i,
  /per-band threshold and ratio/i,
  /per-band timing/i,
  /break it: over-compression and crossover artefacts/i,
  /when not to use/i,
  /playground/i,
];

const [, frontmatter = '', body = ''] =
  mdx.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];

function sections(): { title: string; text: string }[] {
  return body
    .split(/^## /m)
    .slice(1)
    .map((p) => {
      const nl = p.indexOf('\n');
      return { title: p.slice(0, nl).trim(), text: p.slice(nl + 1) };
    });
}

function demoTags(text: string): string[] {
  return [
    ...text.matchAll(/<([A-Z]\w*)\b[^>]*?\bclient:visible\b[^>]*?\/>/g),
  ].map((m) => m[0]);
}

function frontmatterList(key: string): string[] {
  const m = frontmatter.match(new RegExp(`^${key}:\\n((?:  - .*\\n?)+)`, 'm'));
  return m ? [...m[1].matchAll(/ {2}- (.+)/g)].map((x) => x[1].trim()) : [];
}

describe('multiband lesson structure', () => {
  const secs = sections();

  it('is a concept lesson with sources for the plugins it names', () => {
    expect(frontmatter).toMatch(/^type: concept$/m);
    expect(frontmatter).toMatch(/^whyItMatters: \S/m);
    expect(frontmatterList('plugins')).toEqual([
      'Fruity Multiband Compressor',
      'Maximus',
    ]);
    expect(frontmatter).toMatch(
      /url: https:\/\/www\.image-line\.com\/.*Fruity%20Multiband%20Compressor\.htm/,
    );
    expect(frontmatter).toMatch(
      /url: https:\/\/www\.image-line\.com\/.*Maximus\.htm/,
    );
  });

  it('has the 7 sections in order', () => {
    expect(secs).toHaveLength(EXPECTED.length);
    secs.forEach((s, i) => {
      expect(s.title, `section ${i + 1}`).toMatch(EXPECTED[i]);
      expect(s.title.startsWith(`${i + 1}. `), s.title).toBe(true);
    });
  });

  it.each(EXPECTED.map((_, i) => i))(
    'section %i has exactly one live demo, a "Try this", a "Why this matters" and a <Term>',
    (i) => {
      const s = secs[i];
      expect(demoTags(s.text), s.title).toHaveLength(1);
      expect(s.text, s.title).toMatch(/:::tip\[Try this\]/);
      expect(s.text, s.title).toMatch(/\*\*Why this matters:\*\*/);
      expect(s.text, s.title).toMatch(/<Term id="[a-z0-9-]+">/);
    },
  );

  it('ends with the playground', () => {
    expect(demoTags(secs.at(-1)!.text)[0]).toMatch(/demo="mb-playground"/);
  });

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
    for (const id of ['crossover', 'multiband-compression'])
      expect(used.has(id), id).toBe(true);
  });

  it('has a deep dive in every section, none open by default', () => {
    const tags = [...body.matchAll(/<details\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBe(EXPECTED.length);
    for (const t of tags) expect(t).not.toMatch(/\bopen\b/);
    expect(body.match(/<\/details>/g)?.length).toBe(tags.length);
  });

  it('links the compression and EQ lessons, and only to pages that exist', () => {
    expect(body).toMatch(/\]\(\/concepts\/compression\/\)/);
    expect(body).toMatch(/\]\(\/concepts\/eq\/\)/);
    const internal = [...body.matchAll(/\]\((\/[^)#]*)\)/g)].map((m) => m[1]);
    for (const href of internal) {
      const slug = href.replace(/^\/|\/$/g, '');
      const ok = ['.md', '.mdx'].some((ext) =>
        existsSync(resolve(root, `src/content/docs/${slug}${ext}`)),
      );
      expect(ok, href).toBe(true);
    }
  });

  it('links the Maximus tool guide and keeps Fruity Multiband Compressor as "coming soon" text', () => {
    expect(body).toMatch(
      /Fruity Multiband Compressor\*\* \(guide coming soon\)/,
    );
    expect(body).toMatch(/\[Maximus\]\(\/tool-guides\/maximus\/\)/);
    expect(body).not.toMatch(/\]\(\/tool-guides\/(?!maximus\/)/);
  });

  it('plays Song A only', () => {
    expect(body).toMatch(/Song B is never used/);
    expect(body).not.toMatch(/vocals?_/);
  });
});
