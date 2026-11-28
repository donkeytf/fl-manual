import { describe, expect, it } from 'vitest';
import { contentTypeSchema } from '../src/content/schemas';

const base = { whyItMatters: 'Because.' };
const src = [{ title: 'Manual', url: 'https://example.com/manual' }];

describe('sources requirements', () => {
  it('comparison requires non-empty sources', () => {
    const c = { ...base, type: 'comparison', category: 'x', plugins: ['A'] };
    expect(contentTypeSchema.safeParse(c).success).toBe(false);
    expect(contentTypeSchema.safeParse({ ...c, sources: [] }).success).toBe(
      false,
    );
    expect(contentTypeSchema.safeParse({ ...c, sources: src }).success).toBe(
      true,
    );
  });

  it.each(['trick-card', 'concept'])(
    '%s requires sources only when plugins is non-empty',
    (type) => {
      const page = { ...base, type };
      expect(contentTypeSchema.safeParse(page).success).toBe(true);
      expect(
        contentTypeSchema.safeParse({ ...page, plugins: ['A'] }).success,
      ).toBe(false);
      expect(
        contentTypeSchema.safeParse({ ...page, plugins: ['A'], sources: [] })
          .success,
      ).toBe(false);
      expect(
        contentTypeSchema.safeParse({
          ...page,
          plugins: ['A'],
          sources: src,
        }).success,
      ).toBe(true);
    },
  );

  it('rejects a source with an invalid url', () => {
    const page = {
      ...base,
      type: 'trick-card',
      sources: [{ title: 'x', url: 'not a url' }],
    };
    expect(contentTypeSchema.safeParse(page).success).toBe(false);
  });
});
