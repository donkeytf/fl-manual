import { describe, expect, it } from 'vitest';
import { audioBaseUrl, remarkBaseLinks, withBase } from './base-url';

describe('withBase', () => {
  it('prefixes root-relative and bare paths', () => {
    expect(withBase('/audio/a.flac', '/fl-manual')).toBe(
      '/fl-manual/audio/a.flac',
    );
    expect(withBase('audio/a.flac', '/fl-manual/')).toBe(
      '/fl-manual/audio/a.flac',
    );
  });
  it('handles the root base and the base itself', () => {
    expect(withBase('/audio/a.flac', '/')).toBe('/audio/a.flac');
    expect(withBase('/', '/fl-manual')).toBe('/fl-manual/');
  });
  it('leaves external urls, fragments and queries alone', () => {
    expect(withBase('https://x.test/a', '/b')).toBe('https://x.test/a');
    expect(withBase('//x.test/a', '/b')).toBe('//x.test/a');
    expect(withBase('#top', '/b')).toBe('#top');
  });
  it('audioBaseUrl ends with a slash', () => {
    expect(audioBaseUrl('/fl-manual')).toBe('/fl-manual/audio/');
    expect(audioBaseUrl('/')).toBe('/audio/');
  });
});

describe('remarkBaseLinks', () => {
  const run = (url: string, base = '/fl-manual/') => {
    const node = { type: 'link', url };
    remarkBaseLinks({ base })({ type: 'root', children: [node] });
    return node.url;
  };
  it('prefixes root-relative links once', () => {
    expect(run('/concepts/eq/')).toBe('/fl-manual/concepts/eq/');
    expect(run('/fl-manual/concepts/eq/')).toBe('/fl-manual/concepts/eq/');
  });
  it('skips relative, external and protocol-relative links', () => {
    expect(run('eq/')).toBe('eq/');
    expect(run('https://a.test/')).toBe('https://a.test/');
    expect(run('//a.test/')).toBe('//a.test/');
  });
});
