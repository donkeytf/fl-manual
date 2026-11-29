import { describe, expect, it } from 'vitest';
import { contentTypeSchema, TRICK_CARD_SECTIONS } from './schemas';

const why = { whyItMatters: 'Short reason this matters.' };
const source = { title: 'Official manual', url: 'https://example.com/manual' };

const valid: Record<string, Record<string, unknown>> = {
  index: { type: 'index' },
  concept: {
    type: 'concept',
    ...why,
    demos: ['compressor-basics'],
    glossary: ['threshold'],
  },
  'tool-guide': {
    type: 'tool-guide',
    ...why,
    pluginName: 'Placeholder',
    pluginVersion: '0.0.0',
    sources: [source],
    verifiedInFL: false,
  },
  comparison: {
    type: 'comparison',
    ...why,
    category: 'Compressors',
    plugins: ['A', 'B'],
    sources: [{ title: 'Manual', url: 'https://example.com/manual' }],
  },
  'trick-card': { type: 'trick-card', ...why, concepts: ['compression'] },
  'sound-recipe': {
    type: 'sound-recipe',
    ...why,
    concepts: ['bass-sound-design'],
    plugins: ['Serum 2'],
    sources: [source],
    verifiedInFL: false,
  },
  reference: { type: 'reference', ...why, kind: 'glossary' },
};

describe('contentTypeSchema', () => {
  for (const [name, data] of Object.entries(valid)) {
    it(`accepts a valid ${name}`, () => {
      expect(contentTypeSchema.safeParse(data).success).toBe(true);
    });
  }

  it('rejects a missing or unknown type', () => {
    expect(contentTypeSchema.safeParse({ ...why }).success).toBe(false);
    expect(contentTypeSchema.safeParse({ type: 'blog', ...why }).success).toBe(
      false,
    );
  });

  for (const name of [
    'concept',
    'tool-guide',
    'comparison',
    'trick-card',
    'sound-recipe',
    'reference',
  ]) {
    it(`requires whyItMatters on ${name}`, () => {
      const rest = { ...valid[name] };
      delete rest.whyItMatters;
      expect(contentTypeSchema.safeParse(rest).success).toBe(false);
      expect(
        contentTypeSchema.safeParse({ ...rest, whyItMatters: '' }).success,
      ).toBe(false);
    });
  }

  describe('tool-guide', () => {
    for (const field of [
      'pluginName',
      'pluginVersion',
      'sources',
      'verifiedInFL',
    ]) {
      it(`fails when ${field} is missing`, () => {
        const data = { ...valid['tool-guide'] };
        delete data[field];
        expect(contentTypeSchema.safeParse(data).success).toBe(false);
      });
    }
    it('rejects empty sources and malformed source entries', () => {
      const base = valid['tool-guide'];
      expect(
        contentTypeSchema.safeParse({ ...base, sources: [] }).success,
      ).toBe(false);
      expect(
        contentTypeSchema.safeParse({
          ...base,
          sources: [{ title: 'x', url: 'nope' }],
        }).success,
      ).toBe(false);
      expect(
        contentTypeSchema.safeParse({ ...base, sources: [{ url: source.url }] })
          .success,
      ).toBe(false);
    });
    it('rejects a non-boolean verifiedInFL', () => {
      expect(
        contentTypeSchema.safeParse({
          ...valid['tool-guide'],
          verifiedInFL: 'yes',
        }).success,
      ).toBe(false);
    });
  });

  describe('sound-recipe', () => {
    for (const field of ['plugins', 'sources', 'verifiedInFL']) {
      it(`fails when ${field} is missing`, () => {
        const data = { ...valid['sound-recipe'] };
        delete data[field];
        expect(contentTypeSchema.safeParse(data).success).toBe(false);
      });
    }
    it('rejects empty sources and plugins', () => {
      const base = valid['sound-recipe'];
      expect(
        contentTypeSchema.safeParse({ ...base, sources: [] }).success,
      ).toBe(false);
      expect(
        contentTypeSchema.safeParse({ ...base, plugins: [] }).success,
      ).toBe(false);
    });
  });

  it('comparison needs category and at least one plugin', () => {
    const base = { ...valid.comparison };
    expect(contentTypeSchema.safeParse({ ...base, plugins: [] }).success).toBe(
      false,
    );
    delete base.category;
    expect(contentTypeSchema.safeParse(base).success).toBe(false);
  });

  it('reference rejects an unknown kind', () => {
    expect(
      contentTypeSchema.safeParse({ ...valid.reference, kind: 'misc' }).success,
    ).toBe(false);
  });

  it('applies defaults for concept lists', () => {
    const r = contentTypeSchema.parse({ type: 'concept', ...why });
    expect(r).toMatchObject({ demos: [], glossary: [] });
  });

  it('lists the seven trick card sections from spec section 3', () => {
    expect(TRICK_CARD_SECTIONS).toHaveLength(7);
  });
});
