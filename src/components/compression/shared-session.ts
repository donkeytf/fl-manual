/**
 * The page-wide compression session, bound to the real engine and compressor worklet.
 * ES modules are singletons, so every island on the page shares this one instance (and
 * therefore one AudioContext, one safety limiter and one master volume).
 */

import { createAudioEngine, loadManifest } from '../../audio';
import { createCompressorNode } from '../../audio/compressor';
import {
  type CompressionSession,
  START_DELAY_SEC,
  createCompressionSession,
} from './session';

let instance: CompressionSession | null = null;

function audioBase(): string {
  const b = import.meta.env.BASE_URL;
  return `${b.endsWith('/') ? b : `${b}/`}audio/`;
}

export function getCompressionSession(): CompressionSession {
  instance ??= createCompressionSession({
    createEngine: () => createAudioEngine({ startDelaySec: START_DELAY_SEC }),
    createCompressor: (ctx, options) => createCompressorNode(ctx, options),
    loadManifest: (url) => loadManifest(url),
    audioBase,
    async decodeFile(ctx, url) {
      const res = await fetch(url);
      if (!res.ok)
        throw new Error(`Could not fetch ${url}: HTTP ${res.status}`);
      return ctx.decodeAudioData(await res.arrayBuffer());
    },
  });
  return instance;
}
