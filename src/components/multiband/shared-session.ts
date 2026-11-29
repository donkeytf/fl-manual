/**
 * The page-wide multiband session, bound to the real engine and compressor worklet.
 * ES modules are singletons, so every island on the page shares this one instance (one
 * AudioContext, one safety limiter, one master volume).
 */

import { createAudioEngine, loadManifest } from '../../audio';
import { createCompressorNode } from '../../audio/compressor';
import {
  type MultibandSession,
  START_DELAY_SEC,
  createMultibandSession,
} from './session';

let instance: MultibandSession | null = null;

function audioBase(): string {
  const b = import.meta.env.BASE_URL;
  return `${b.endsWith('/') ? b : `${b}/`}audio/`;
}

export function getMultibandSession(): MultibandSession {
  instance ??= createMultibandSession({
    createEngine: () => createAudioEngine({ startDelaySec: START_DELAY_SEC }),
    createCompressor: (ctx, options) => createCompressorNode(ctx, options),
    loadManifest: (url) => loadManifest(url),
    audioBase,
  });
  return instance;
}
