// Content schemas for the handbook (spec.md section 3 and 8).
//
// Every docs page declares `type` in frontmatter. This module is plain TS so Vitest can test it
// directly; src/content.config.ts plugs it into Starlight's docsSchema({ extend }).
//
// Frontmatter vs body split:
// - Frontmatter holds anything that must be validated or machine-read: version, sources,
//   verification state, category, plugin lists, concept/glossary links, `whyItMatters`.
// - The body holds prose. Trick cards use the fixed `## ` section headings in
//   TRICK_CARD_SECTIONS (checked for the sample by tests/content-samples.test.ts).
// - Section index pages and the home page use `type: index` (no required extra fields).
import { z } from 'astro/zod';

/** Required `## ` headings of a trick card body, in order (spec section 3). */
export const TRICK_CARD_SECTIONS = [
  'Problem',
  'Concept',
  'Signal flow',
  'Steps in FL',
  'Starting values',
  'How to hear it',
  'Variations and mistakes',
] as const;

const whyItMatters = z.string().trim().min(1, 'whyItMatters must not be empty');

const conceptLesson = z.object({
  type: z.literal('concept'),
  whyItMatters,
  /** Ids of interactive demos used on the page. */
  demos: z.array(z.string()).default([]),
  /** Glossary term ids the page links to. */
  glossary: z.array(z.string()).default([]),
});

const toolGuide = z.object({
  type: z.literal('tool-guide'),
  whyItMatters,
  pluginName: z.string().min(1),
  pluginVersion: z.string().min(1),
  /** Official manual / vendor documentation links backing third-party claims. */
  sources: z.array(z.object({ title: z.string().min(1), url: z.url() })).min(1),
  /** Owner sign-off. The page is a draft (banner shown) until true. */
  verifiedInFL: z.boolean(),
  /** Concept lesson slugs this guide links to instead of re-explaining. */
  concepts: z.array(z.string()).default([]),
  glossary: z.array(z.string()).default([]),
});

const comparison = z.object({
  type: z.literal('comparison'),
  whyItMatters,
  category: z.string().min(1),
  /** The owner's plugins placed on the category map. */
  plugins: z.array(z.string().min(1)).min(1),
  glossary: z.array(z.string()).default([]),
});

const trickCard = z.object({
  type: z.literal('trick-card'),
  whyItMatters,
  /** Concept lesson slugs the trick builds on. */
  concepts: z.array(z.string()).default([]),
  /** Plugins used by the trick. */
  plugins: z.array(z.string()).default([]),
  glossary: z.array(z.string()).default([]),
});

const reference = z.object({
  type: z.literal('reference'),
  whyItMatters,
  kind: z.enum(['glossary', 'shortcuts']),
});

/** Section index pages and the home page. */
const indexPage = z.object({ type: z.literal('index') });

export const contentTypeSchema = z.discriminatedUnion('type', [
  conceptLesson,
  toolGuide,
  comparison,
  trickCard,
  reference,
  indexPage,
]);

export type ContentFrontmatter = z.infer<typeof contentTypeSchema>;

/**
 * One glossary entry (the `glossary` data collection, src/content/glossary/terms.json).
 * `short` is the 1-2 sentence plain-language definition shown in hover cards; `long` is an
 * optional fuller explanation shown only on the glossary page.
 */
export const glossaryEntrySchema = z.object({
  /** Slug used by `<Term id="...">` and `glossary:` frontmatter arrays. */
  id: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'id must be a lowercase slug'),
  term: z.string().trim().min(1),
  short: z.string().trim().min(1, 'short definition must not be empty'),
  long: z.string().trim().min(1).optional(),
  seeAlso: z.array(z.string()).default([]),
  /** Link to the lesson that teaches the term, e.g. /concepts/compression/. */
  lesson: z.string().startsWith('/').optional(),
});

export type GlossaryEntry = z.infer<typeof glossaryEntrySchema>;
