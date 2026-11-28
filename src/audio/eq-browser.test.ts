import { describe, expect, it } from 'vitest';
import { createBrowserEqGraph, loadEqDetector } from './eq-browser';
import { InsecureContextError } from './worklet-support';
import { MockAudioContext } from './test-support/mock-audio-context';

function noWorkletCtx(): BaseAudioContext {
  const ctx = new MockAudioContext();
  (ctx as { audioWorklet: unknown }).audioWorklet = undefined;
  return ctx as unknown as BaseAudioContext;
}

describe('loadEqDetector without audioWorklet', () => {
  it('rejects with InsecureContextError instead of throwing a TypeError', async () => {
    await expect(loadEqDetector(noWorkletCtx())).rejects.toBeInstanceOf(
      InsecureContextError,
    );
  });

  it('loads once per context when worklets exist', async () => {
    const ctx = new MockAudioContext();
    await loadEqDetector(ctx as unknown as BaseAudioContext);
    await loadEqDetector(ctx as unknown as BaseAudioContext);
    expect(ctx.addModuleCalls).toHaveLength(1);
  });

  it('createBrowserEqGraph keeps working (static bells) when the detector cannot load', async () => {
    const r = await createBrowserEqGraph(noWorkletCtx());
    expect(r.dynamicAvailable).toBe(false);
  });
});
