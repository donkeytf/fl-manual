// Build-level check: runs a real `astro build` in a throwaway project that reuses the real
// schema module (src/content/schemas.ts) and the real content.config.ts, with one fixture page.
// Fixtures live in tests/fixtures/content/{bad,good}. The temp dir is created inside the repo
// (.tmp-content-build/, git-ignored, removed afterwards) so node_modules resolves normally.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

function buildWith(fixture: string) {
  const base = join(root, '.tmp-content-build');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'run-'));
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
  cpSync(
    join(root, 'tests/fixtures/content', fixture),
    join(dir, 'src/content/docs/page.md'),
  );
  const astroBin = join(root, 'node_modules/astro/bin/astro.mjs');
  try {
    return spawnSync(process.execPath, [astroBin, 'build'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', CI: '1' },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('astro build content validation', () => {
  it('fails when a tool guide is missing pluginVersion', () => {
    const r = buildWith('bad/tool-guide-missing-pluginVersion.md');
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain('pluginVersion');
  }, 120_000);

  it('succeeds for a valid tool guide (control)', () => {
    const r = buildWith('good/tool-guide.md');
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  }, 120_000);
});
