// Structure check for the EQ lesson (task 3.1 lesson DoD applied to src/content/docs/concepts/eq.mdx):
// every section has exactly one live demo, at least one "try this" and glossary links; deep-dive
// boxes are collapsed by default; the frontmatter lists the glossary ids and demos it uses.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import terms from '../../content/glossary/terms.json';

const root = resolve(__dirname, '../../..');
const src = readFileSync(
  join(root, 'src/content/docs/concepts/eq.mdx'),
  'utf8',
);
const [, fm = '', body = ''] =
  /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(src) ?? [];

function list(key: string): string[] {
  const m = new RegExp(`^${key}:\\n((?:\\s+-\\s*.+\\n?)+)`, 'm').exec(fm);
  return (m?.[1] ?? '')
    .split('\n')
    .map((s) => s.replace(/^\s*-\s*/, '').trim())
    .filter(Boolean);
}

const sections = body
  .split(/^## /m)
  .slice(1)
  .map((s) => {
    const title = s.slice(0, s.indexOf('\n')).trim();
    return { title, text: s };
  });
const withoutDeepDives = (s: string) =>
  s.replace(/<details>[\s\S]*?<\/details>/g, '');
const demosIn = (s: string) =>
  [...s.matchAll(/<([A-Z]\w*)\s[^>]*client:\w+/g)].map((m) => m[1]);

describe('EQ lesson structure', () => {
  it('is a concept lesson with a whyItMatters', () => {
    expect(fm).toMatch(/^type: concept$/m);
    expect(fm).toMatch(/^whyItMatters: \S.{40,}/m);
  });

  it('has the planned sections in order, ending with the playground', () => {
    expect(sections.map((s) => s.title)).toEqual([
      '1. Frequency: what lives where',
      '2. Gain: how much',
      '3. Q and bandwidth: how wide',
      '4. Filter types: high-pass, low-pass, shelf, bell, notch',
      '5. Cut versus boost, and the loudness trap',
      '6. Subtractive EQ on a dry lead vocal',
      '7. Masking: kick versus bass',
      '8. Dynamic EQ: a band that moves with the music',
      '9. Playground',
    ]);
    expect(demosIn(sections.at(-1)!.text)).toEqual(['EqPlayground']);
  });

  it.each(sections.map((s) => [s.title, s.text]))(
    '"%s" has one demo, a "try this" and glossary links',
    (_title, text) => {
      expect(demosIn(withoutDeepDives(text))).toHaveLength(1);
      expect(text).toMatch(/^:::tip\[Try this\]$/m);
      expect(text).toMatch(/<Term id="[a-z0-9-]+">/);
    },
  );

  it('deep-dive boxes are collapsed by default, and phase is one of them', () => {
    const boxes = [...body.matchAll(/<details([^>]*)>\s*<summary>([^<]*)</g)];
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    for (const b of boxes) expect(b[1]).not.toMatch(/open/);
    expect(boxes.some((b) => /phase/i.test(b[2]))).toBe(true);
    expect(body).not.toMatch(/<details[^>]*\sopen/);
  });

  it('frontmatter glossary matches the <Term> ids used, and they all exist', () => {
    const used = new Set(
      [...body.matchAll(/<Term id="([^"]+)"/g)].map((m) => m[1]),
    );
    const declared = list('glossary');
    expect(new Set(declared)).toEqual(used);
    const known = new Set((terms as { id: string }[]).map((t) => t.id));
    for (const id of used) expect(known.has(id), id).toBe(true);
  });

  it('every frontmatter demo id exists in a demo component', () => {
    const dir = join(root, 'src/components/eq');
    const code = readdirSync(dir)
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n');
    const demos = list('demos');
    expect(demos.length).toBe(10);
    for (const id of demos) expect(code).toContain(`"${id}"`);
  });

  it('names no third-party plugins (generic lesson)', () => {
    expect(fm).not.toMatch(/^plugins:/m);
    expect(body).not.toMatch(/Pro-Q|FabFilter|Ozone|Maximus|Parametric EQ 2/);
  });
});
