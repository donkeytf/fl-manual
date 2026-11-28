import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TRICK_CARD_SECTIONS } from '../src/content/schemas';

describe('sample trick card', () => {
  it('contains every required section heading in order', () => {
    const body = readFileSync(
      'src/content/docs/tricks/sample-trick-card.md',
      'utf8',
    );
    const headings = [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
    expect(headings).toEqual([...TRICK_CARD_SECTIONS]);
  });
});
