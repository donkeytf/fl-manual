import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import preact from '@astrojs/preact';
import mdx from '@astrojs/mdx';
import { httpsDev } from './src/dev/https-dev.ts';
import { PREACT_EXCLUDE } from './src/dev/worklet-safe.ts';
import { triagePlugin } from './src/components/triage/triage-plugin.ts';

export default defineConfig({
  integrations: [
    // exclude src/audio: the dev HMR preamble must not reach AudioWorklet modules.
    preact({ exclude: PREACT_EXCLUDE }),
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
    // Self-signed HTTPS only when HTTPS_DEV is set (npm run dev:lan / preview:lan).
    httpsDev(),
  ],
  // Dev-only trick triage endpoint (apply: 'serve'); never part of the build.
  vite: { plugins: [triagePlugin()] },
});
