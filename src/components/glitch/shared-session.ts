/**
 * The page-wide glitch session, bound to the real engine and the glitch worklets. ES modules are
 * singletons, so every glitch demo on a page shares one AudioContext, one safety limiter and one
 * master volume, and only one demo plays at a time.
 */

import { createAudioEngine, loadManifest } from '../../audio';
import { createGlitchChain } from '../../audio/glitch';
import {
  growlAwareFetch,
  growlStemInfo,
  renderGrowlLoop,
} from './growl-source';
import {
  type GlitchSession,
  START_DELAY_SEC,
  createGlitchSession,
} from './session';

let instance: GlitchSession | null = null;

function audioBase(): string {
  const b = import.meta.env.BASE_URL;
  return `${b.endsWith('/') ? b : `${b}/`}audio/`;
}

export function getGlitchSession(): GlitchSession {
  instance ??= createGlitchSession({
    createEngine: () =>
      createAudioEngine({
        startDelaySec: START_DELAY_SEC,
        fetch: growlAwareFetch((input, init) => fetch(input, init)),
      }),
    createChain: (ctx, params) => createGlitchChain(ctx, { params }),
    loadManifest: (url) => loadManifest(url),
    audioBase,
    growlStem: () => growlStemInfo(renderGrowlLoop().length),
  });
  return instance;
}
