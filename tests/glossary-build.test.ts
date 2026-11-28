// Build-level check for the <Term> component: a page using an unknown term id must fail
// `astro build`; a page using a known id must build. Same throwaway-project approach as
// tests/content-build.test.ts (temp dir inside the repo so node_modules resolves, git-ignored, removed in finally).
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

function buildWith(fixture: string) {
  const dir = mkdtempSync(join(root, '.tmp-content-build-glossary-'));
  try {
    return run(dir, fixture);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(dir: string, fixture: string) {
  writeFileSync(join(dir, 'package.json'), '{"name":"t","type":"module"}');
  writeFileSync(
    join(dir, 'astro.config.mjs'),
    `import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import mdx from '@astrojs/mdx';
export default defineConfig({ integrations: [starlight({ title: 'T' }), mdx()] });`,
  );
  mkdirSync(join(dir, 'src/content/docs'), { recursive: true });
  mkdirSync(join(dir, 'src/content/glossary'), { recursive: true });
  mkdirSync(join(dir, 'src/components'), { recursive: true });
  mkdirSync(join(dir, 'src/dev'), { recursive: true });
  for (const f of [
    'src/content.config.ts',
    'src/content/schemas.ts',
    'src/content/glossary-lookup.ts',
    'src/content/glossary/terms.json',
    'src/components/Term.astro',
    'src/components/term-card.ts',
    'src/dev/base-url.ts',
  ]) {
    cpSync(join(root, f), join(dir, f));
  }
  // Fixtures import '../../components/Term.astro' relative to src/content/docs/.
  writeFileSync(
    join(dir, 'src/content/docs/page.mdx'),
    readFileSync(join(root, 'tests/fixtures/glossary', fixture), 'utf8'),
  );
  const astroBin = join(root, 'node_modules/astro/bin/astro.mjs');
  return spawnSync(process.execPath, [astroBin, 'build'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', CI: '1' },
  });
}

describe('astro build glossary validation', () => {
  it('fails when <Term> uses an unknown id', () => {
    const r = buildWith('missing-term.mdx');
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain(
      'Unknown glossary term "definitely-not-a-term"',
    );
  }, 120_000);

  it('succeeds for a known id (control)', () => {
    const r = buildWith('good-term.mdx');
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  }, 120_000);
});
