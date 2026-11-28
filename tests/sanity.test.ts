import { describe, expect, it } from 'vitest';

describe('test baseline', () => {
  it('runs vitest with a DOM environment', () => {
    const el = document.createElement('div');
    el.textContent = 'ok';
    expect(el.textContent).toBe('ok');
  });
});
