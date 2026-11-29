import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  SOUND_RECIPE_SECTIONS,
  TRICK_CARD_SECTIONS,
} from '../src/content/schemas';

const TRICKS_DIR = 'src/content/docs/tricks';
const headingsOf = (body: string) =>
  [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());

describe('sample trick card', () => {
  it('contains every required section heading in order', () => {
    const body = readFileSync(`${TRICKS_DIR}/sample-trick-card.md`, 'utf8');
    expect(headingsOf(body)).toEqual([...TRICK_CARD_SECTIONS]);
  });
});

describe('trick cards', () => {
  const cards = readdirSync(TRICKS_DIR)
    .filter((f) => /\.mdx?$/.test(f))
    .map((f) => ({ f, body: readFileSync(`${TRICKS_DIR}/${f}`, 'utf8') }))
    .filter(({ body }) => /^type: trick-card$/m.test(body));

  it('finds the sample and at least one real card', () => {
    expect(cards.length).toBeGreaterThan(1);
  });

  it.each(cards.map((c) => [c.f, c.body]))(
    '%s has every required section heading in order',
    (_f, body) => {
      expect(headingsOf(body)).toEqual([...TRICK_CARD_SECTIONS]);
    },
  );
});

const RECIPES_DIR = 'src/content/docs/recipes';

describe('sample sound recipe', () => {
  it('contains every required section heading in order', () => {
    const body = readFileSync(`${RECIPES_DIR}/sample-recipe.md`, 'utf8');
    expect(headingsOf(body)).toEqual([...SOUND_RECIPE_SECTIONS]);
  });
});

describe('sound recipes', () => {
  const recipes = readdirSync(RECIPES_DIR)
    .filter((f) => /\.mdx?$/.test(f))
    .map((f) => ({ f, body: readFileSync(`${RECIPES_DIR}/${f}`, 'utf8') }))
    .filter(({ body }) => /^type: sound-recipe$/m.test(body));

  it('finds the sample and at least one real recipe', () => {
    expect(recipes.length).toBeGreaterThan(1);
  });

  it.each(recipes.map((r) => [r.f, r.body]))(
    '%s has every required section heading in order',
    (_f, body) => {
      expect(headingsOf(body)).toEqual([...SOUND_RECIPE_SECTIONS]);
    },
  );
});
