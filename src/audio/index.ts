/**
 * Public entry point of the audio engine. Browser code should import from here;
 * it wires in the bundled limiter worklet URL. Tests import engine.ts directly.
 */

import limiterWorkletUrl from './limiter.worklet.ts?worker&url';
import {
  type AudioEngine,
  type EngineOptions,
  createAudioEngine as createEngineWithUrl,
} from './engine';

export type {
  AudioEngine,
  AudioProcessor,
  EngineOptions,
  EngineState,
  Levels,
  MatchInfo,
  StemControlState,
} from './engine';
export {
  GestureRequiredError,
  InsecureContextError,
  LIMITER_PROCESSOR_NAME,
} from './engine';
export { ensureWorkletSupport } from './worklet-support';
export {
  type Manifest,
  type Song,
  type StemInfo,
  type StemSetInfo,
  loadManifest,
  parseManifest,
  stemsForSong,
  validateStemSet,
} from './manifest';
export { dbToGain, gainToDb } from './db';
export { SAFETY_CEILING_DB } from './limiter-core';
export { limiterWorkletUrl };

/** Creates an engine with the bundled limiter worklet. Nothing touches Web Audio until start(). */
export function createAudioEngine(
  options: Partial<EngineOptions> = {},
): AudioEngine {
  return createEngineWithUrl({
    limiterModuleUrl: limiterWorkletUrl,
    ...options,
  });
}
