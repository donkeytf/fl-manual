/**
 * Browser entry point for the bass sound-design blocks: wires in the bundled worklet URL.
 * Vite bundles bass.worklet.ts and the cores it imports into one self-contained file in
 * `npm run build`. Tests import bass-graph.ts directly.
 */

import bassWorkletUrl from './bass.worklet.ts?worker&url';
import {
  type BassChain,
  type BassChainOptions,
  createBassChain as createWithUrl,
} from './bass-graph';

export {
  type BassChain,
  type BassChainStages,
  type FilterStageHandle,
  type BassEffectStageId,
  type FmSourceHandle,
  type MatchedBypassControls,
  type WorkletStageHandle,
  attachBassChainToEngine,
} from './bass-graph';
export {
  BASS_STAGE_ORDER,
  type BassChainParams,
  type BassChainPatch,
  type BassStageId,
  DEFAULT_BASS_CHAIN,
} from './bass-chain-core';
export {
  BASS_PRESETS,
  BASS_PRESET_IDS,
  type BassPreset,
  type BassPresetId,
  bassPreset,
} from './bass-presets';
export type { StageMatchInfo } from './bass-match-core';
export { bassWorkletUrl };

/** Creates the bass chain with the bundled worklet. Call after `engine.start()`. */
export function createBassChain(
  ctx: BaseAudioContext,
  options: Partial<BassChainOptions> = {},
): Promise<BassChain> {
  return createWithUrl(ctx, { moduleUrl: bassWorkletUrl, ...options });
}
