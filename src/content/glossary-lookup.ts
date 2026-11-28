// Pure glossary lookup helpers (no Astro imports so Vitest can test them directly).
import type { GlossaryEntry } from './schemas';

export class GlossaryTermError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GlossaryTermError';
  }
}

/** Find a term by id, or throw a clear error (this is what fails the build). */
export function findTerm(
  entries: readonly GlossaryEntry[],
  id: string,
): GlossaryEntry {
  const hit = entries.find((e) => e.id === id);
  if (!hit) {
    throw new GlossaryTermError(
      `Unknown glossary term "${id}". Add it to src/content/glossary/terms.json or fix the id.`,
    );
  }
  return hit;
}

/** Throw if any id is missing from the glossary; lists all missing ids. */
export function assertGlossaryIds(
  ids: readonly string[],
  entries: readonly GlossaryEntry[],
  context: string,
): void {
  const known = new Set(entries.map((e) => e.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length > 0) {
    throw new GlossaryTermError(
      `${context}: unknown glossary term id(s): ${missing.join(', ')}`,
    );
  }
}

export function sortTerms(entries: readonly GlossaryEntry[]): GlossaryEntry[] {
  return [...entries].sort((a, b) =>
    a.term.localeCompare(b.term, 'en', { sensitivity: 'base' }),
  );
}
