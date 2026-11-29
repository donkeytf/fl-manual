// Structure check for the bass sound design lesson (Plans.md 14.2 DoD): nine sections in order,
// each with one live demo, a "Try this", a "Why this matters", a glossary link and an
// "In Serum 2" box citing the User Guide by page; the synthesis and multiband lessons are linked;
// every demo id exists and opens the block its section is about; the FL resampling facts are
// cited to the Image-Line manual; no local manual paths; the song rule holds (synthesised at
// 140 bpm only, no Song B).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_CONFIGS, isDemoId } from './demos';

const root = resolve(__dirname, '../../..');
const mdx = readFileSync(
  resolve(root, 'src/content/docs/concepts/bass-sound-design.mdx'),
  'utf8',
);
const terms = JSON.parse(
  readFileSync(resolve(root, 'src/content/glossary/terms.json'), 'utf8'),
) as { id: string }[];
const termIds = new Set(terms.map((t) => t.id));

const EXPECTED = [
  /subtractive/i,
  /\bFM\b/,
  /distortion and wavefolding/i,
  /formant/i,
  /comb/i,
  /tempo-synced|wobble/i,
  /resampling/i,
  /sub clean/i,
  /playground/i,
];
/** Section index -> the growl-builder block its demo must open. */
const FOCUS: Record<number, string> = {
  0: 'filter',
  1: 'fm',
  2: 'distortion',
  3: 'formant',
  4: 'comb',
  5: 'formant',
  7: 'sub',
};
const CITE = /Serum 2 User Guide v2\.0\.18, p\. \d+/;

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

/** The `:::note[In Serum 2]` box of a section. */
function serumBox(text: string): string | null {
  const m = text.match(/:::note\[In Serum 2\]\n([\s\S]*?)\n:::/);
  return m ? m[1] : null;
}

describe('bass sound design lesson structure', () => {
  const secs = sections();

  it('is a concept lesson with a "why it matters", naming its plugins with sources', () => {
    expect(frontmatter).toMatch(/^type: concept$/m);
    expect(frontmatter).toMatch(/^whyItMatters: \S/m);
    expect(frontmatterList('plugins')).toEqual(['Serum 2', 'Edison']);
    expect(frontmatter).toMatch(
      /^sources:\n {2}- title: Serum 2 User Guide v2\.0\.18/m,
    );
  });

  it('has the nine sections in order', () => {
    expect(secs).toHaveLength(EXPECTED.length);
    secs.forEach((s, i) => {
      expect(s.title, `section ${i + 1}`).toMatch(EXPECTED[i]);
      expect(s.title.startsWith(`${i + 1}. `), s.title).toBe(true);
    });
  });

  it.each(EXPECTED.map((_, i) => i))(
    'section %i has one live demo, a "Try this", a "Why this matters", a <Term> and a cited "In Serum 2" box',
    (i) => {
      const s = secs[i];
      expect(demoTags(s.text), s.title).toHaveLength(1);
      expect(s.text, s.title).toMatch(/:::tip\[Try this\]/);
      expect(s.text, s.title).toMatch(/\*\*Why this matters:\*\*/);
      expect(s.text, s.title).toMatch(/<Term id="[a-z0-9-]+">/);
      const box = serumBox(s.text);
      expect(box, `${s.title}: In Serum 2 box`).not.toBeNull();
      expect(box!, s.title).toMatch(CITE);
      // every bullet of the box cites a page or says the manual does not cover it
      for (const line of box!.split('\n').filter((l) => l.startsWith('- ')))
        expect(line, s.title).toMatch(/p\. \d+|not in manual/);
    },
  );

  it('the In Serum 2 boxes name the controls the lesson promises', () => {
    const boxes = secs.map((s) => serumBox(s.text) ?? '').join('\n');
    for (const name of [
      'WARP',
      'FM (B)',
      'Linear Fold',
      'Sine Fold',
      'Formant-I',
      'Cmb L',
      'MATRIX',
      'RETRIG',
      'TRIP',
      'DISTORTION',
      'HYPER/DIMENSION',
      'SPLITTER L/H',
      'MONO BASS',
      'Resample to',
      'Direct',
      'WT POS',
      'UNISON',
      'DETUNE',
    ])
      expect(boxes, name).toContain(name);
  });

  it('every growl-builder section uses a demo that opens its block', () => {
    for (const [i, block] of Object.entries(FOCUS)) {
      const tag = demoTags(secs[Number(i)].text)[0];
      expect(tag).toMatch(/^<GrowlBuilder\b/);
      const id = tag.match(/demo="([^"]+)"/)![1];
      expect(isDemoId(id), id).toBe(true);
      const cfg = DEMO_CONFIGS[id as keyof typeof DEMO_CONFIGS];
      expect(cfg.focus as readonly string[]).toContain(block);
      expect(cfg.compare).toBe(block);
    }
  });

  it('the resampling section uses the resampling demo and the playground opens every block', () => {
    expect(demoTags(secs[6].text)[0]).toMatch(/^<ResampleDemo\b/);
    expect(demoTags(secs[8].text)[0]).toContain('demo="playground"');
    expect(DEMO_CONFIGS.playground.focus).toHaveLength(6);
  });

  it('the frontmatter demo list matches the demos, in order, each used once', () => {
    const ids = demoTags(body).map((t) =>
      t.startsWith('<ResampleDemo')
        ? 'resample'
        : (t.match(/\bdemo="([^"]+)"/)?.[1] ?? ''),
    );
    expect(frontmatterList('demos')).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(DEMO_CONFIGS).sort()).toEqual(
      ids.filter((x) => x !== 'resample').sort(),
    );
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
      'fm-synthesis',
      'wavefolder',
      'formant',
      'comb-filter',
      'resampling',
      'growl',
      'wobble',
      'sub-bass',
    ])
      expect(used.has(id), id).toBe(true);
  });

  it('links the synthesis and multiband lessons instead of repeating them', () => {
    expect(body).toContain('](/concepts/synthesis/)');
    expect(body).toContain('](/concepts/multiband-compression/)');
  });

  it('cites the FL Studio manual for the resampling tools, in frontmatter and inline', () => {
    for (const page of [
      'plugins/Edison.htm',
      'playlist_audioclip.htm',
      'menu_patterns.htm',
    ]) {
      const url = `https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/${page}`;
      expect(frontmatter).toContain(url);
      expect(secs[6].text).toContain(url);
    }
  });

  it('resampling: a Serum wavetable loses the movement; Sample mode or an FL bounce keeps it; multiband after', () => {
    const box = serumBox(secs[6].text)!;
    expect(box).toMatch(/pitch information is effectively removed/);
    expect(box).toMatch(/Sample mode[^\n]*p\. 291/);
    expect(secs[6].text).toMatch(/MULTIBAND[^\n]*p\. 163/);
    expect(secs[6].text).toContain('](/concepts/multiband-compression/)');
  });

  it('never quotes a local manual path', () => {
    expect(mdx).not.toMatch(/data\/manuals|\.pdf\b/i);
  });

  it('plays only synthesised parts at 140 bpm: no Song B, no stems', () => {
    expect(body).toMatch(/no song stems play on this page/);
    expect(body).not.toMatch(/Song B|150 ?bpm|vocals_|kick_150/i);
  });

  it('deep dives are collapsed by default', () => {
    const tags = [...body.matchAll(/<details\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(7);
    for (const t of tags) expect(t).not.toMatch(/\bopen\b/);
  });
});
