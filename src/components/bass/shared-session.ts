/**
 * The page-wide growl session, bound to the real engine and the bundled bass worklet. ES modules
 * are singletons, so every island on the page shares this one instance (one AudioContext, one
 * safety limiter, one master volume). Synchronous on purpose: an await before engine.start()
 * would break the gesture rule.
 */

import { createAudioEngine } from '../../audio';
import { createBassChain } from '../../audio/bass';
import { type GrowlSession, createGrowlSession } from './session';

let instance: GrowlSession | null = null;

export function getGrowlSession(): GrowlSession {
  instance ??= createGrowlSession({
    createEngine: () => createAudioEngine(),
    createChain: (ctx, params) => createBassChain(ctx, { params }),
  });
  return instance;
}
