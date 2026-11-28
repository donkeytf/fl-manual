import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import preact from '@astrojs/preact';
import mdx from '@astrojs/mdx';
import { triagePlugin } from './src/components/triage/triage-plugin.ts';

export default defineConfig({
  integrations: [
    preact(),
    starlight({
      title: 'FL Production and Audio Engineering for Dummy (Me)',
      components: { PageTitle: './src/components/PageTitle.astro' },
      sidebar: [
        {
          label: 'Concepts',
          items: [{ autogenerate: { directory: 'concepts' } }],
        },
        {
          label: 'Tool guides',
          items: [{ autogenerate: { directory: 'tool-guides' } }],
        },
        {
          label: 'Comparisons',
          items: [{ autogenerate: { directory: 'comparisons' } }],
        },
        {
          label: 'Tricks',
          items: [{ autogenerate: { directory: 'tricks' } }],
        },
        {
          label: 'Reference',
          items: [{ autogenerate: { directory: 'reference' } }],
        },
      ],
    }),
    // Must come after starlight() (expressive-code needs to run before mdx).
    mdx(),
  ],
  // Dev-only trick triage endpoint (apply: 'serve'); never part of the build.
  vite: { plugins: [triagePlugin()] },
});
