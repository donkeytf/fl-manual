/**
 * Optional self-signed HTTPS for the dev and preview servers, so the audio demos work when the
 * site is opened from another machine by its LAN IP. `AudioContext.audioWorklet` only exists on
 * secure pages (https:// or localhost); plain http://<LAN-IP> has none.
 *
 * Off unless HTTPS_DEV is set (`npm run dev:lan` / `npm run preview:lan`), so normal dev and
 * build behave exactly as before. Written as an Astro integration so astro.config.mjs only
 * needs one extra line and its `vite` key stays free for other plugins.
 */

import basicSsl from '@vitejs/plugin-basic-ssl';
import type { AstroIntegration } from 'astro';

const OFF = new Set(['', '0', 'false', 'off', 'no']);

export function httpsDevEnabled(value = process.env.HTTPS_DEV): boolean {
  return !OFF.has((value ?? '').trim().toLowerCase());
}

export function httpsDev(): AstroIntegration {
  return {
    name: 'https-dev',
    hooks: {
      // The plugin is imported statically: a dynamic import inside this hook fails under
      // Astro's config loader ("Vite module runner has been closed").
      'astro:config:setup': ({ updateConfig }) => {
        if (!httpsDevEnabled()) return;
        updateConfig({ vite: { plugins: [basicSsl()] } });
      },
    },
  };
}
