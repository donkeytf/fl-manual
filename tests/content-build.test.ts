// Build-level check: runs a real `astro build` in a throwaway project that reuses the real
// schema module (src/content/schemas.ts) and the real content.config.ts, with one fixture page.
// Fixtures live in tests/fixtures/content/{bad,good}. The temp dir is created inside the repo
// (.tmp-content-build-run-*, git-ignored, removed in afterAll; it must be in-repo because
// the build fails to resolve node_modules through a symlink from os.tmpdir()).
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

function makeProject() {
  const dir = mkdtempSync(join(root, '.tmp-content-build-run-'));
  writeFileSync(join(dir, 'package.json'), '{"name":"t","type":"module"}');
  writeFileSync(
    join(dir, 'astro.config.mjs'),
    `import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
export default defineConfig({ integrations: [starlight({ title: 'T' })] });`,
  );
  mkdirSync(join(dir, 'src/content/docs'), { recursive: true });
  cpSync(
    join(root, 'src/content.config.ts'),
    join(dir, 'src/content.config.ts'),
  );
  cpSync(
    join(root, 'src/content/schemas.ts'),
    join(dir, 'src/content/schemas.ts'),
  );
  mkdirSync(join(dir, 'src/content/glossary'), { recursive: true });
  cpSync(
    join(root, 'src/content/glossary/terms.json'),
    join(dir, 'src/content/glossary/terms.json'),
  );
  return dir;
}

/** One throwaway project is reused; each fixture replaces the single docs page and rebuilds. */
function buildWith(dir: string, fixture: string) {
  const page = join(dir, 'src/content/docs/page.md');
  rmSync(page, { force: true });
  cpSync(join(root, 'tests/fixtures/content', fixture), page);
  rmSync(join(dir, 'dist'), { recursive: true, force: true });
  const astroBin = join(root, 'node_modules/astro/bin/astro.mjs');
  return spawnSync(process.execPath, [astroBin, 'build'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', CI: '1' },
  });
}

const BAD_FIXTURES: [file: string, mentions: string][] = [
  ['bad/tool-guide-missing-pluginVersion.md', 'pluginVersion'],
  ['bad/tool-guide-missing-sources.md', 'sources'],
  ['bad/tool-guide-empty-sources.md', 'sources'],
  ['bad/tool-guide-missing-verifiedInFL.md', 'verifiedInFL'],
  ['bad/comparison-missing-sources.md', 'sources'],
];

describe('astro build content validation', () => {
  let dir: string;
  beforeAll(() => {
    dir = makeProject();
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(BAD_FIXTURES)(
    'fails the build for %s',
    (fixture, mentions) => {
      const r = buildWith(dir, fixture);
      expect(r.status).not.toBe(0);
      expect(`${r.stdout}${r.stderr}`).toContain(mentions);
    },
    120_000,
  );

  it('succeeds for a valid tool guide (control)', () => {
    const r = buildWith(dir, 'good/tool-guide.md');
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  }, 120_000);
});
