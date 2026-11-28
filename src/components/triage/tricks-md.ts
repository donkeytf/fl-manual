// Pure parser/serializer for docs/tricks-candidates.md (the source of truth for trick triage).
//
// Item line format:
//   - [ ] known [ ] new [ ] skip | **Name**: description. Source: <link or `TODO-source`>
//
// Rules:
// - Only the checkbox prefix of an item line is ever rewritten; every other byte (intro text,
//   headings, spacing, links, CRLF) is preserved, because the text is kept as raw lines.
// - Lines that do not match the item format are never touched.
// - A line with more than one tick is "ambiguous": its status is the first tick in the order
//   known, new, skip. It stays byte-identical until its status is changed, at which point the
//   prefix is normalised to exactly one tick (or none for null).

export const STATUSES = ['known', 'new', 'skip'] as const;
export type Status = (typeof STATUSES)[number];

export interface TrickItem {
  /** Stable id: slug of the name; duplicate names get -2, -3, ... in file order. */
  id: string;
  name: string;
  description: string;
  /** Raw text after "Source: " (a markdown link, or `TODO-source`). */
  source: string;
  todoSource: boolean;
  status: Status | null;
  /** True when the line carried more than one tick (first tick wins). */
  ambiguous: boolean;
  /** Zero-based index into the file's '\n'-split lines. */
  lineIndex: number;
}

export interface TrickCategory {
  category: string;
  items: TrickItem[];
}

export interface ParsedTricks {
  categories: TrickCategory[];
  /** Raw lines (split on '\n'; a '\r' stays at the end of its line). */
  lines: string[];
}

const ITEM_RE =
  /^- \[([ xX])\] known \[([ xX])\] new \[([ xX])\] skip \| \*\*(.+?)\*\*: ([^\n]*) Source: ([^\n]*)$/;
const PREFIX_RE = /^- \[[ xX]\] known \[[ xX]\] new \[[ xX]\] skip/;

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'item';

export function prefixFor(status: Status | null): string {
  const t = (s: Status) => (status === s ? 'x' : ' ');
  return `- [${t('known')}] known [${t('new')}] new [${t('skip')}] skip`;
}

export function parseTricks(md: string): ParsedTricks {
  const lines = md.split('\n');
  const categories: TrickCategory[] = [];
  const seen = new Map<string, number>();
  let current: TrickCategory | null = null;
  lines.forEach((raw, lineIndex) => {
    const line = raw.replace(/\r$/, '');
    const heading = /^## (.+)$/.exec(line);
    if (heading) {
      current = { category: heading[1].trim(), items: [] };
      categories.push(current);
      return;
    }
    const m = ITEM_RE.exec(line);
    if (!m) return;
    if (!current) {
      current = { category: '', items: [] };
      categories.push(current);
    }
    const ticks = [m[1], m[2], m[3]].map((c) => c !== ' ');
    const first = ticks.indexOf(true);
    const base = slug(m[4]);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const source = m[6].trim();
    current.items.push({
      id: n === 1 ? base : `${base}-${n}`,
      name: m[4],
      description: m[5].trim(),
      source,
      todoSource: source.includes('TODO-source'),
      status: first === -1 ? null : STATUSES[first],
      ambiguous: ticks.filter(Boolean).length > 1,
      lineIndex,
    });
  });
  // Headings without items (e.g. "How to triage") are not categories.
  return { categories: categories.filter((c) => c.items.length > 0), lines };
}

export function allItems(p: ParsedTricks): TrickItem[] {
  return p.categories.flatMap((c) => c.items);
}

/** Rewrites item lines whose status differs from what the raw line says; all else verbatim. */
export function serializeTricks(p: ParsedTricks): string {
  const out = p.lines.slice();
  for (const item of allItems(p)) {
    const raw = out[item.lineIndex];
    const m = ITEM_RE.exec(raw.replace(/\r$/, ''));
    if (!m) continue;
    const ticks = [m[1], m[2], m[3]].map((c) => c !== ' ');
    const first = ticks.indexOf(true);
    const current: Status | null = first === -1 ? null : STATUSES[first];
    const rawAmbiguous = ticks.filter(Boolean).length > 1;
    // Unchanged items (including ambiguous ones) stay byte-identical.
    if (current === item.status && rawAmbiguous === item.ambiguous) continue;
    out[item.lineIndex] = raw.replace(PREFIX_RE, prefixFor(item.status));
  }
  return out.join('\n');
}

/** Returns md with the one item's status set (null clears it). Throws on an unknown id. */
export function setStatus(
  md: string,
  id: string,
  status: Status | null,
): string {
  const p = parseTricks(md);
  const item = allItems(p).find((i) => i.id === id);
  if (!item) throw new Error(`unknown id: ${id}`);
  if (item.status === status && !item.ambiguous) return md;
  const lines = p.lines.slice();
  lines[item.lineIndex] = lines[item.lineIndex].replace(
    PREFIX_RE,
    prefixFor(status),
  );
  return lines.join('\n');
}

export function parseSourceLink(
  source: string,
): { text: string; url: string } | null {
  const m = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/.exec(source.trim());
  return m ? { text: m[1], url: m[2] } : null;
}
