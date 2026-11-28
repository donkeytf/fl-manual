import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  integrations: [
    starlight({
      title: 'FL Production and Audio Engineering for Dummy (Me)',
      components: { PageTitle: './src/components/PageTitle.astro' },
      sidebar: [
        { label: 'Concepts', slug: 'concepts' },
        { label: 'Tool guides', slug: 'tool-guides' },
        { label: 'Comparisons', slug: 'comparisons' },
        { label: 'Tricks', slug: 'tricks' },
        { label: 'Reference', slug: 'reference' },
      ],
    }),
  ],
});
