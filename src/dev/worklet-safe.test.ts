import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PREACT_EXCLUDE } from './worklet-safe';

const root = resolve(__dirname, '../..');
const audioDir = join(root, 'src/audio');

/** Relative imports of a TS file, resolved to existing files. */
function localImports(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(
    /from\s+['"](\.[^'"]+)['"]|import\s+['"](\.[^'"]+)['"]/g,
  )) {
    const spec = (m[1] ?? m[2])!.replace(/\?.*$/, '');
    const base = resolve(dirname(file), spec);
    const hit = [base, `${base}.ts`, `${base}.tsx`].find(
      (p) => existsSync(p) && /\.tsx?$/.test(p),
    );
    if (hit) out.push(hit);
  }
  return out;
}

function closure(entry: string): string[] {
  const seen = new Set<string>();
  const todo = [entry];
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    todo.push(...localImports(f));
  }
  return [...seen];
}

const excluded = (file: string) => PREACT_EXCLUDE.some((re) => re.test(file));

describe('worklet modules stay free of the Preact/Vite HMR preamble', () => {
  // In `astro dev`, @prefresh/vite prepends an HMR runtime (it touches window/self/WebSocket)
  // to every module except `?worker` entries. Inside an AudioWorkletGlobalScope that throws
  // while the module evaluates, registerProcessor() never runs, and addModule() still
  // resolves: the processor is then "not defined" when the node is created.
  const worklets = readdirSync(audioDir)
    .filter((f) => f.endsWith('.worklet.ts'))
    .map((f) => join(audioDir, f));

  it('finds the five worklet entries', () => {
    expect(worklets.map((f) => relative(audioDir, f)).sort()).toEqual([
      'bass.worklet.ts',
      'compressor.worklet.ts',
      'eq-dynamic.worklet.ts',
      'glitch.worklet.ts',
      'limiter.worklet.ts',
    ]);
  });

  for (const w of worklets) {
    it(`${relative(root, w)} and everything it imports is excluded from the transform`, () => {
      const files = closure(w);
      expect(files.length).toBeGreaterThan(1);
      const leaking = files
        .filter((f) => !excluded(f))
        .map((f) => relative(root, f));
      expect(leaking).toEqual([]);
    });
  }

  it('node_modules stays excluded and components are not', () => {
    expect(excluded('/x/node_modules/preact/index.js')).toBe(true);
    expect(excluded('/x/src/components/ear/EarGame.tsx')).toBe(false);
  });
});
