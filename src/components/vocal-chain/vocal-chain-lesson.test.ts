// Structure check for the vocal chain lesson (Plans.md 6.2 DoD): why a chain, one section
// per stage (each with a demo, a "Try this" and a glossary link), why order matters, common
// mistakes and a playground; links to the compression, EQ and convolution lessons and the
// glossary; every demo id exists; Song A never appears.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STAGE_IDS } from './chain-plan';
import { DEMO_CONFIGS, isDemoId } from './demos';

const root = resolve(__dirname, '../../..');
const mdx = readFileSync(
  resolve(root, 'src/content/docs/concepts/vocal-chain.mdx'),
  'utf8',
);
const terms = JSON.parse(
  readFileSync(resolve(root, 'src/content/glossary/terms.json'), 'utf8'),
) as { id: string }[];
const termIds = new Set(terms.map((t) => t.id));

const EXPECTED = [
  /why a chain/i,
  /clean-up eq/i,
  /compressor/i,
  /de-esser/i,
  /saturation/i,
  /tone eq/i,
  /sends/i,
  /why order matters/i,
  /common mistakes/i,
  /playground/i,
];
/** Section index (0-based) -> the stage it explains. */
const STAGE_SECTIONS: Record<number, (typeof STAGE_IDS)[number]> = {
  1: 'cleanup',
  2: 'compressor',
  3: 'deesser',
  4: 'saturation',
  5: 'tone',
  6: 'sends',
};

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

describe('vocal chain lesson structure', () => {
  const secs = sections();

  it('is a concept lesson with a "why it matters"', () => {
    expect(frontmatter).toMatch(/^type: concept$/m);
    expect(frontmatter).toMatch(/^whyItMatters: \S/m);
  });

  it('has the sections in order: why a chain, the six stages, order, mistakes, playground', () => {
    expect(secs).toHaveLength(EXPECTED.length);
    secs.forEach((s, i) => {
      expect(s.title, `section ${i + 1}`).toMatch(EXPECTED[i]);
      expect(s.title.startsWith(`${i + 1}. `), s.title).toBe(true);
    });
  });

  it.each(EXPECTED.map((_, i) => i))(
    'section %i has one live demo, a "Try this", a "Why this matters" and a <Term>',
    (i) => {
      const s = secs[i];
      expect(demoTags(s.text), s.title).toHaveLength(1);
      expect(s.text, s.title).toMatch(/Try this/);
      expect(s.text, s.title).toMatch(/\*\*Why this matters:\*\*/);
      expect(s.text, s.title).toMatch(/<Term id="[a-z0-9-]+">/);
    },
  );

  it('every stage section uses a demo that opens that stage', () => {
    for (const [i, stage] of Object.entries(STAGE_SECTIONS)) {
      const id = demoTags(secs[Number(i)].text)[0].match(/demo="([^"]+)"/)![1];
      expect(isDemoId(id)).toBe(true);
      expect(DEMO_CONFIGS[id as keyof typeof DEMO_CONFIGS].focus).toContain(
        stage,
      );
    }
  });

  it('the order section uses the reorderable demo with the order presets', () => {
    const id = demoTags(secs[7].text)[0].match(/demo="([^"]+)"/)![1];
    expect(id).toBe('order');
    expect(DEMO_CONFIGS.order.reorder).toBe(true);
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
    for (const id of listed)
      expect(used.has(id), `${id} listed but unused`).toBe(true);
  });

  it('links the compression, EQ and convolution lessons', () => {
    for (const href of [
      '/concepts/compression/',
      '/concepts/eq/',
      '/concepts/convolution/',
    ])
      expect(body).toContain(`](${href})`);
  });

  it('cites the FL Studio manual for the mixer facts, in frontmatter and inline', () => {
    const url =
      'https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/mixer.htm';
    expect(frontmatter).toContain(url);
    expect(body).toContain(url);
  });

  it('never plays or mentions a Song A stem', () => {
    expect(body).not.toMatch(/_140\b|140 ?bpm/i);
    expect(body).toMatch(/Song A never plays/);
  });

  it('deep dives are collapsed by default', () => {
    const tags = [...body.matchAll(/<details\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(8);
    for (const t of tags) expect(t).not.toMatch(/\bopen\b/);
  });
});
