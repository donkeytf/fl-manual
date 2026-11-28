// Pure logic for the shortcut cheat sheet. No DOM access except via an injected storage getter.
import type { ShortcutEntry } from '../../data/shortcuts.schema';

export interface Filter {
  query?: string;
  window?: string;
  task?: string;
}

const ALIASES: Record<string, string> = {
  control: 'Ctrl',
  ctrl: 'Ctrl',
  shift: 'Shift',
  alt: 'Alt',
  esc: 'Esc',
  escape: 'Esc',
  del: 'Delete',
  delete: 'Delete',
  space: 'Space',
  spacebar: 'Space',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
};

/** Canonical key token: "ctrl" -> "Ctrl", "s" -> "S", "f6" -> "F6". */
export function normalizeKey(key: string): string {
  const k = key.trim();
  const alias = ALIASES[k.toLowerCase()];
  if (alias) return alias;
  return k.length === 1 || /^f\d{1,2}$/i.test(k) ? k.toUpperCase() : k;
}

export function formatKeys(e: ShortcutEntry): string {
  if (e.mouse) return e.mouse;
  return e.keys.join(' + ');
}

const squash = (s: string) => s.toLowerCase().replace(/\s*\+\s*/g, '+');

export function filterShortcuts(
  entries: ShortcutEntry[],
  f: Filter,
): ShortcutEntry[] {
  const q = squash((f.query ?? '').trim());
  return entries.filter((e) => {
    if (f.window && e.window !== f.window) return false;
    if (f.task && e.task !== f.task) return false;
    if (!q) return true;
    const hay = [
      e.action,
      e.keys.join('+'),
      e.mouse ?? '',
      e.note ?? '',
      e.window,
      e.task,
    ].map(squash);
    return hay.some((h) => h.includes(q));
  });
}

export function groupBy(
  entries: ShortcutEntry[],
  by: 'window' | 'task',
): Map<string, ShortcutEntry[]> {
  const out = new Map<string, ShortcutEntry[]>();
  for (const e of entries) {
    const list = out.get(e[by]);
    if (list) list.push(e);
    else out.set(e[by], [e]);
  }
  return out;
}

export function entriesForKey(
  entries: ShortcutEntry[],
  key: string,
): ShortcutEntry[] {
  const k = normalizeKey(key);
  return entries.filter((e) => e.keys.some((x) => normalizeKey(x) === k));
}

export function usedKeys(entries: ShortcutEntry[]): Set<string> {
  return new Set(entries.flatMap((e) => e.keys.map(normalizeKey)));
}

// ---- learned-state store -------------------------------------------------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const LEARNED_KEY = 'fl-handbook:shortcuts-learned';

export interface LearnedStore {
  has(id: string): boolean;
  toggle(id: string): void;
  count(): number;
  ids(): string[];
  subscribe(fn: () => void): () => void;
}

/** Learned-state store. Falls back to memory when storage is missing, throws, or holds junk. */
export function createLearnedStore(
  getStorage: () => StorageLike | null | undefined,
): LearnedStore {
  const safeStorage = (): StorageLike | null => {
    try {
      return getStorage() ?? null;
    } catch {
      return null;
    }
  };
  const learned = new Set<string>();
  try {
    const raw = safeStorage()?.getItem(LEARNED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed))
      for (const x of parsed) if (typeof x === 'string') learned.add(x);
  } catch {
    /* corrupt or unavailable: start empty */
  }
  const listeners = new Set<() => void>();
  return {
    has: (id) => learned.has(id),
    count: () => learned.size,
    ids: () => [...learned],
    toggle(id) {
      if (!learned.delete(id)) learned.add(id);
      try {
        safeStorage()?.setItem(LEARNED_KEY, JSON.stringify([...learned]));
      } catch {
        /* keep in memory only */
      }
      listeners.forEach((fn) => fn());
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}
