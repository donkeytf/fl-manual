/**
 * The page-wide vocal chain session, bound to the real engine and the compressor worklet.
 * ES modules are singletons, so every island on the page shares this one instance (one
 * AudioContext, one safety limiter, one master volume).
 */

import { createAudioEngine, loadManifest } from '../../audio';
import { compressorWorkletUrl } from '../../audio/compressor';
import { buildLessonChain } from './graph';
import {
  START_DELAY_SEC,
  type VocalChainSession,
  createVocalChainSession,
} from './session';

let instance: VocalChainSession | null = null;

function audioBase(): string {
  const b = import.meta.env.BASE_URL;
  return `${b.endsWith('/') ? b : `${b}/`}audio/`;
}

export function getVocalChainSession(): VocalChainSession {
  instance ??= createVocalChainSession({
    createEngine: () => createAudioEngine({ startDelaySec: START_DELAY_SEC }),
    buildChain: (ctx, settings, buffers) =>
      buildLessonChain(
        ctx,
        settings,
        { moduleUrl: compressorWorkletUrl },
        buffers,
      ),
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
