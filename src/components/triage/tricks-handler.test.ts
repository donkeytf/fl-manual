import { describe, expect, it } from 'vitest';
import {
  checkRequest,
  handleTricksRequest,
  MAX_BODY_BYTES,
  TRICKS_ROUTE,
} from './tricks-handler';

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

describe('checkRequest', () => {
  const ok = {
    'content-type': 'application/json',
    host: 'localhost:4321',
    origin: 'http://localhost:4321',
  };

  it('allows a same-origin JSON POST', () => {
    expect(checkRequest('POST', ok)).toBeNull();
  });

  it('allows a JSON POST with charset and no Origin header', () => {
    expect(
      checkRequest('POST', {
        host: 'localhost:4321',
        'content-type': 'application/json; charset=utf-8',
      }),
    ).toBeNull();
  });

  it('rejects non-JSON content types with 415', () => {
    for (const ct of ['text/plain', 'application/x-www-form-urlencoded', '']) {
      expect(checkRequest('POST', { ...ok, 'content-type': ct })?.status).toBe(
        415,
      );
    }
    const { 'content-type': _ct, ...none } = ok;
    expect(checkRequest('POST', none)?.status).toBe(415);
  });

  it('rejects Sec-Fetch-Site: cross-site with 403', () => {
    expect(
      checkRequest('POST', { ...ok, 'sec-fetch-site': 'cross-site' })?.status,
    ).toBe(403);
  });

  it('allows Sec-Fetch-Site: same-origin and none', () => {
    for (const v of ['same-origin', 'none']) {
      expect(checkRequest('POST', { ...ok, 'sec-fetch-site': v })).toBeNull();
    }
  });

  it('rejects an Origin whose host differs from Host with 403', () => {
    expect(
      checkRequest('POST', { ...ok, origin: 'https://evil.example' })?.status,
    ).toBe(403);
    expect(checkRequest('POST', { ...ok, origin: 'null' })?.status).toBe(403);
    expect(
      checkRequest('POST', { ...ok, origin: 'http://localhost:9999' })?.status,
    ).toBe(403);
  });

  it('applies the origin checks to GET too, but not the content type', () => {
    expect(checkRequest('GET', { host: 'a:1' })).toBeNull();
    expect(
      checkRequest('GET', { host: 'a:1', origin: 'https://evil.example' })
        ?.status,
    ).toBe(403);
  });

  it('exposes a body cap', () => {
    expect(MAX_BODY_BYTES).toBeGreaterThan(0);
  });
});
