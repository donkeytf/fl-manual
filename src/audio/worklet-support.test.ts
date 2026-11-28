import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  InsecureContextError,
  ensureSecurePage,
  ensureWorkletSupport,
  insecureContextMessage,
} from './worklet-support';

afterEach(() => vi.unstubAllGlobals());

const withWorklet = { audioWorklet: { addModule: async () => {} } };

describe('ensureWorkletSupport', () => {
  it('passes for a secure page whose context has an audioWorklet', () => {
    vi.stubGlobal('isSecureContext', true);
    expect(() => ensureWorkletSupport(withWorklet)).not.toThrow();
  });

  it('passes when the environment does not report isSecureContext (node, test mocks)', () => {
    vi.stubGlobal('isSecureContext', undefined);
    expect(() => ensureWorkletSupport(withWorklet)).not.toThrow();
  });

  it('throws InsecureContextError on an insecure page, naming the origin', () => {
    vi.stubGlobal('isSecureContext', false);
    vi.stubGlobal('location', { origin: 'http://10.0.110.180:4321' });
    let caught: unknown;
    try {
      ensureWorkletSupport(withWorklet);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(InsecureContextError);
    const err = caught as InsecureContextError;
    expect(err.name).toBe('InsecureContextError');
    expect(err.origin).toBe('http://10.0.110.180:4321');
    expect(err.message).toBe(
      'Audio demos need a secure page (https:// or localhost). You opened http://10.0.110.180:4321. Use `npm run dev:lan` and open the https:// address, or open http://localhost:4321 on this machine.',
    );
  });

  it('throws when the context has no audioWorklet (what a non-secure page gives you)', () => {
    vi.stubGlobal('isSecureContext', true);
    expect(() => ensureWorkletSupport({})).toThrow(InsecureContextError);
  });

  it('treats an undefined audioWorklet property like a missing one', () => {
    vi.stubGlobal('isSecureContext', undefined);
    expect(() => ensureWorkletSupport({ audioWorklet: undefined })).toThrow(
      InsecureContextError,
    );
  });

  it('still produces an actionable message when the origin is unknown', () => {
    expect(insecureContextMessage(undefined)).toMatch(
      /secure page.*You opened this page\..*npm run dev:lan/,
    );
  });
});

describe('ensureSecurePage', () => {
  it('throws only when the page is known to be insecure', () => {
    vi.stubGlobal('isSecureContext', false);
    expect(() => ensureSecurePage()).toThrow(InsecureContextError);
    vi.stubGlobal('isSecureContext', true);
    expect(() => ensureSecurePage()).not.toThrow();
    vi.stubGlobal('isSecureContext', undefined);
    expect(() => ensureSecurePage()).not.toThrow();
  });
});
