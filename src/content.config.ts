import { defineCollection } from 'astro:content';
import { file } from 'astro/loaders';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { contentTypeSchema, glossaryEntrySchema } from './content/schemas';

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema({ extend: contentTypeSchema }),
  }),
  glossary: defineCollection({
    loader: file('src/content/glossary/terms.json'),
    schema: glossaryEntrySchema,
  }),
};
