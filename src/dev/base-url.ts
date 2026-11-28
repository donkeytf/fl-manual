/**
 * Base-path helpers. The site is served under a sub-path on GitHub Pages
 * (`base: '/fl-manual'` in astro.config.mjs), so a root-relative URL such as
 * `/audio/x.flac` must be prefixed. Dev and preview serve under the same base.
 */

/** Prefixes a root-relative path with the site base. Absolute and protocol URLs pass through. */
export function withBase(
  path: string,
  base: string = import.meta.env.BASE_URL,
): string {
  if (/^([a-z][a-z0-9+.-]*:|\/\/|#|\?)/i.test(path)) return path;
  const b = base.replace(/\/+$/, '');
  const p = path.replace(/^\/+/, '');
  return p === '' ? `${b}/` : `${b}/${p}`;
}

/** Directory holding the stems and manifest, with a trailing slash. */
export function audioBaseUrl(base: string = import.meta.env.BASE_URL): string {
  return withBase('audio/', base);
}

/**
 * Remark plugin: prefixes root-relative markdown links (`](/concepts/eq/)`) with the base, so
 * lesson content can be written site-root-relative and still work under a sub-path.
 */
export function remarkBaseLinks(options: { base: string }) {
  const base = options.base.replace(/\/+$/, '');
  type Node = { type: string; url?: string; children?: Node[] };
  const walk = (node: Node): void => {
    if (
      (node.type === 'link' || node.type === 'definition') &&
      typeof node.url === 'string' &&
      node.url.startsWith('/') &&
      !node.url.startsWith('//') &&
      base !== '' &&
      node.url !== base &&
      !node.url.startsWith(`${base}/`)
    )
      node.url = `${base}${node.url}`;
    node.children?.forEach(walk);
  };
  return (tree: Node) => walk(tree);
}
