import { describe, expect, it } from 'vitest';
import { handleTricksRequest, TRICKS_ROUTE } from './tricks-handler';

const MD = [
  '## A',
  '',
  '- [ ] known [ ] new [ ] skip | **One**: d. Source: [x](https://e.com)',
  '',
].join('\n');

describe('handleTricksRequest', () => {
  it('uses the hard-coded route', () => {
    expect(TRICKS_ROUTE).toBe('/__triage/tricks');
  });

  it('GET returns the file contents and writes nothing', () => {
    const r = handleTricksRequest('GET', '', MD);
    expect(r.status).toBe(200);
    expect(r.body).toBe(MD);
    expect(r.write).toBeUndefined();
  });

  it('POST valid {id,status} returns the new content to write', () => {
    const r = handleTricksRequest(
      'POST',
      JSON.stringify({ id: 'one', status: 'new' }),
      MD,
    );
    expect(r.status).toBe(200);
    expect(r.write).toContain('[x] new');
    expect(r.write?.split('\n')[2]).toBe(
      '- [ ] known [x] new [ ] skip | **One**: d. Source: [x](https://e.com)',
    );
  });

  it('POST null clears', () => {
    const marked = handleTricksRequest(
      'POST',
      JSON.stringify({ id: 'one', status: 'skip' }),
      MD,
    ).write as string;
    const r = handleTricksRequest(
      'POST',
      JSON.stringify({ id: 'one', status: null }),
      marked,
    );
    expect(r.write).toBe(MD);
  });

  it.each([
    ['unknown id', JSON.stringify({ id: 'zzz', status: 'new' }), 404],
    ['bad status', JSON.stringify({ id: 'one', status: 'maybe' }), 400],
    ['missing id', JSON.stringify({ status: 'new' }), 400],
    ['not json', '{nope', 400],
    ['array body', '[]', 400],
  ])('rejects %s without writing', (_n, body, status) => {
    const r = handleTricksRequest('POST', body, MD);
    expect(r.status).toBe(status);
    expect(r.write).toBeUndefined();
  });

  it('rejects other methods with 405', () => {
    expect(handleTricksRequest('DELETE', '', MD).status).toBe(405);
  });
});

describe('dev-only plugin', () => {
  it('applies only to the dev server (serve), never to build', async () => {
    const { triagePlugin } = await import('./triage-plugin');
    expect(triagePlugin().apply).toBe('serve');
  });
});
