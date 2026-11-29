// Structure check for the glitch and granular ear-candy lesson (Plans.md 14.4 DoD): ten sections in
// order, each with one live demo, a "Try this", a "Why this matters", a glossary link and an
// "In Serum 2" box citing the User Guide by page; every demo id exists; the botanica definition is
// attributed to the owner; the resampled-bass section explains audio, not a wavetable; FL tools
// are cited to the Image-Line manual; no local manual paths; the song rule holds.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_CONFIGS, DEMO_IDS, isDemoId } from './demos';

const root = resolve(__dirname, '../../..');
const mdx = readFileSync(
  resolve(root, 'src/content/docs/concepts/glitch-ear-candy.mdx'),
  'utf8',
);
const index = readFileSync(
  resolve(root, 'src/content/docs/concepts/index.md'),
  'utf8',
);
const terms = JSON.parse(
  readFileSync(resolve(root, 'src/content/glossary/terms.json'), 'utf8'),
) as { id: string; lesson?: string }[];
const termIds = new Set(terms.map((t) => t.id));

const EXPECTED = [
  /ear candy/i,
  /stutter/i,
  /reverse and tape stop/i,
  /slice shuffle/i,
  /^5\. granular synthesis$/i,
  /resampled growl/i,
  /bit and sample-rate/i,
  /16-step/i,
  /placing ear candy/i,
  /playground/i,
];
/** Section index -> its demo id. */
const DEMO_OF = [
  'candy',
  'stutter',
  'reverse-tape',
  'shuffle',
  'granular',
  'granular-bass',
  'crush',
  'sequencer',
  'placement',
  'playground',
];
const CITE = /Serum 2 User Guide v2\.0\.18, p\. \d+/;
const GB =
  'https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/plugins/Gross%20Beat.htm';
const IL =
  'https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/';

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
/** Prose with line wrapping undone (prettier may wrap MDX paragraphs). */
const flat = (t: string) => t.replace(/\s+/g, ' ');
const intro = flat(body.split(/^## /m)[0]);

function demoTags(text: string): string[] {
  return [
    ...text.matchAll(/<([A-Z]\w*)\b[^>]*?\bclient:visible\b[^>]*?\/>/g),
  ].map((m) => m[0]);
}

function frontmatterList(key: string): string[] {
  const m = frontmatter.match(new RegExp(`^${key}:\\n((?:  - .*\\n?)+)`, 'm'));
  return m ? [...m[1].matchAll(/ {2}- (.+)/g)].map((x) => x[1].trim()) : [];
}

function serumBox(text: string): string | null {
  const m = text.match(/:::note\[In Serum 2\]\n([\s\S]*?)\n:::/);
  return m ? m[1] : null;
}

describe('glitch and granular ear candy lesson structure', () => {
  const secs = sections();

  it('is a concept lesson with a "why it matters", naming its plugins with sources', () => {
    expect(frontmatter).toMatch(/^type: concept$/m);
    expect(frontmatter).toMatch(/^whyItMatters: \S/m);
    expect(frontmatterList('plugins')).toEqual([
      'Serum 2',
      'Gross Beat',
      'Edison',
    ]);
    expect(frontmatter).toMatch(
      /^sources:\n {2}- title: Serum 2 User Guide v2\.0\.18/m,
    );
    expect(frontmatter).toContain(GB);
  });

  it('has the ten sections in order', () => {
    expect(secs).toHaveLength(EXPECTED.length);
    secs.forEach((s, i) => {
      expect(s.title, `section ${i + 1}`).toMatch(EXPECTED[i]);
      expect(s.title.startsWith(`${i + 1}. `), s.title).toBe(true);
    });
  });

  it.each(EXPECTED.map((_, i) => i))(
    'section %i has one live demo (its own), a "Try this", a "Why this matters", a <Term> and a cited "In Serum 2" box',
    (i) => {
      const s = secs[i];
      const tags = demoTags(s.text);
      expect(tags, s.title).toHaveLength(1);
      expect(tags[0]).toMatch(/^<GlitchDemo\b/);
      const id = tags[0].match(/\bdemo="([^"]+)"/)![1];
      expect(id).toBe(DEMO_OF[i]);
      expect(isDemoId(id)).toBe(true);
      expect(s.text, s.title).toMatch(/:::tip\[Try this\]/);
      expect(s.text, s.title).toMatch(/\*\*Why this matters:\*\*/);
      expect(s.text, s.title).toMatch(/<Term id="[a-z0-9-]+">/);
      const box = serumBox(s.text);
      expect(box, `${s.title}: In Serum 2 box`).not.toBeNull();
      expect(box!, s.title).toMatch(CITE);
      // every bullet (with its wrapped continuation lines) cites a page or says "not in manual"
      const bullets = box!
        .split(/\n(?=- )/)
        .filter((b) => b.startsWith('- '))
        .map(flat);
      expect(bullets.length, s.title).toBeGreaterThan(0);
      for (const b of bullets)
        expect(b, s.title).toMatch(/p\. \d+|not in manual/);
    },
  );

  it('the granular section names the Serum 2 granular controls with their pages', () => {
    const box = flat(serumBox(secs[4].text)!);
    for (const name of [
      'Granular',
      'SCAN',
      'DENS',
      'Jump Start',
      'Max Grains',
      'LENGTH',
      'OFFSET',
      'RAND (PAN)',
      'SHAPE',
      'Hann',
      'Gaussian',
      'Trapezoid',
      'SPAWN PATTERN',
      'Manual',
    ])
      expect(box, name).toContain(name);
    for (const page of ['p. 85', 'p. 99', 'p. 101', 'p. 102', 'p. 91'])
      expect(box, page).toContain(page);
  });

  it('the In Serum 2 boxes cover the LFO, arpeggiator, clip sequencer and FX the lesson promises', () => {
    const boxes = flat(secs.map((s) => serumBox(s.text) ?? '').join('\n'));
    for (const name of [
      'RETRIG',
      'Shift-click',
      'arpeggiator',
      'RETRIGGER',
      'CLIP',
      'Slice Auto',
      'Rand.No Dup',
      'Reverse',
      'CRS',
      'Downsample',
      'Quantize',
      'UTILITY',
      'SPLITTER M/S',
      'MATRIX',
    ])
      expect(boxes, name).toContain(name);
  });

  it('attributes the botanica definition to the owner, verbatim, with no invented source', () => {
    expect(intro).toContain(
      'The handbook owner describes botanica as "a genre that features a lot of very glitchy synths used as \'ear candy\', background elements to add interest and texture. Creating these sounds is often complex, sometimes using granular synthesis on top of more dubstep-style sound design."',
    );
    expect(intro).toMatch(/could not find a published definition/);
    expect(intro).toContain('](/concepts/bass-sound-design/)');
  });

  it('section 6 granulates audio, not a Resample-to wavetable, citing pp. 291, 294 and 299', () => {
    const t = flat(secs[5].text);
    expect(t).toMatch(/It has to be audio, not a wavetable/);
    expect(t).toContain('Resample to');
    for (const page of ['p. 291', 'p. 294', 'p. 299', 'p. 324', 'p. 22'])
      expect(t, page).toContain(page);
    expect(t).toContain(`${IL}plugins/Edison.htm`);
    expect(DEMO_CONFIGS['granular-bass'].source).toBe('growl');
  });

  it('cites the Image-Line manual inline wherever an FL tool appears', () => {
    for (const i of [1, 2, 7]) {
      expect(secs[i].text, secs[i].title).toContain('**In FL Studio**');
      expect(secs[i].text, secs[i].title).toContain(GB);
    }
    for (const url of [
      `${IL}plugins/Edison.htm`,
      `${IL}plugins/Edison_3.htm`,
      `${IL}playlist_audioclip.htm`,
    ])
      expect(frontmatter).toContain(url);
  });

  it('the frontmatter demo list matches the demos, in order, each used once', () => {
    const ids = demoTags(body).map(
      (t) => t.match(/\bdemo="([^"]+)"/)?.[1] ?? '',
    );
    expect(frontmatterList('demos')).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...DEMO_IDS].sort()).toEqual([...ids].sort());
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
    for (const id of [
      'ear-candy',
      'botanica',
      'granular-synthesis',
      'grain',
      'stutter',
      'tape-stop',
      'slice',
      'sample-rate-reduction',
      'step-sequencer',
      'stereo-width',
    ]) {
      expect(used.has(id), id).toBe(true);
      expect(terms.find((t) => t.id === id)?.lesson).toBe(
        '/concepts/glitch-ear-candy/',
      );
    }
  });

  it('is listed in the concepts index', () => {
    expect(index).toContain('](/concepts/glitch-ear-candy/)');
  });

  it('never quotes a local manual path', () => {
    expect(mdx).not.toMatch(/data\/manuals|\.pdf\b/i);
  });

  it('plays only Song A material at 140 bpm: no Song B', () => {
    expect(flat(body)).toMatch(/Song B never plays on this page/);
    expect(
      flat(body).replace('Song B never plays on this page', ''),
    ).not.toMatch(/Song B|150 ?bpm|vocals_|kick_150/i);
  });

  it('deep dives are collapsed by default', () => {
    const tags = [...body.matchAll(/<details\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(8);
    for (const t of tags) expect(t).not.toMatch(/\bopen\b/);
  });
});
