import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpsDev } from './https-dev';

afterEach(() => vi.unstubAllEnvs());

type SetupHook = (opts: { updateConfig: (c: unknown) => void }) => void;

function run(): unknown[] {
  const calls: unknown[] = [];
  const hook = httpsDev().hooks['astro:config:setup'] as unknown as SetupHook;
  hook({ updateConfig: (c) => void calls.push(c) });
  return calls;
}

describe('httpsDev integration', () => {
  it('does nothing unless HTTPS_DEV is set, so normal dev and build are unchanged', () => {
    vi.stubEnv('HTTPS_DEV', '');
    expect(run()).toEqual([]);
  });

  it('adds the self-signed certificate plugin to Vite when HTTPS_DEV=1', () => {
    vi.stubEnv('HTTPS_DEV', '1');
    const calls = run() as Array<{
      vite: { plugins: Array<{ name: string }> };
    }>;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.vite.plugins.map((p) => p.name)).toContain(
      'vite:basic-ssl',
    );
  });

  it('treats 0 and false as off', () => {
    for (const v of ['0', 'false']) {
      vi.stubEnv('HTTPS_DEV', v);
      expect(run()).toEqual([]);
    }
  });
});
