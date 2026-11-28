// Structure check for the ear-training reference page, plus the schema accepting its `kind`.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentTypeSchema } from '../../content/schemas';

const root = resolve(__dirname, '../../..');
const src = readFileSync(
  join(root, 'src/content/docs/reference/ear-training.mdx'),
  'utf8',
);
const [, fm = '', body = ''] =
  /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(src) ?? [];

describe('ear-training page', () => {
  it('is a reference page the content schema accepts', () => {
    const data: Record<string, string> = {};
    for (const line of fm.split('\n')) {
      const m = /^(\w+): (.*)$/.exec(line);
      if (m) data[m[1]!] = m[2]!;
    }
    expect(data.type).toBe('reference');
    expect(data.kind).toBe('ear-training');
    expect(contentTypeSchema.safeParse(data).success).toBe(true);
  });
  it('links to the EQ and compression lessons', () => {
    expect(body).toContain('](/concepts/eq/)');
    expect(body).toContain('](/concepts/compression/)');
  });
  it('mounts both games, only after the reader scrolls to them', () => {
    expect(body).toMatch(/<BandGame client:visible/);
    expect(body).toMatch(/<CompressionGame client:visible/);
  });
  it('explains the gesture start, matching and the keys', () => {
    expect(body).toMatch(/press \*\*Start game\*\*/);
    expect(body).toMatch(/loudness-matched/);
    expect(body).toMatch(/number keys/);
  });
});
