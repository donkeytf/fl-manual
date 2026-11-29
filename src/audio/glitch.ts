/**
 * Browser entry point for the glitch and granular blocks: wires in the bundled worklet URLs (the
 * glitch worklet, and the bass worklet for the crusher). Tests import glitch-graph.ts directly.
 */

import { bassWorkletUrl } from './bass';
import glitchWorkletUrl from './glitch.worklet.ts?worker&url';
import {
  type GlitchChain,
  type GlitchChainOptions,
  createGlitchChain as createWithUrl,
} from './glitch-graph';

export {
  type CrushStageHandle,
  type GlitchChain,
  type GlitchChainStages,
  type GlitchWorkletStageHandle,
  attachGlitchChainToEngine,
} from './glitch-graph';
export {
  GLITCH_STAGE_ORDER,
  type GlitchChainParams,
  type GlitchChainPatch,
  type GlitchStageId,
  DEFAULT_GLITCH_CHAIN,
} from './glitch-chain-core';
export {
  GLITCH_PRESETS,
  GLITCH_PRESET_IDS,
  type GlitchPreset,
  type GlitchPresetId,
  glitchPreset,
} from './glitch-presets';
export {
  GLITCH_FX,
  type GlitchFx,
  type GlitchStep,
  formatPattern,
  parsePattern,
} from './glitch-sequencer-core';
export { glitchWorkletUrl };

/** Creates the glitch chain with the bundled worklets. Call after `engine.start()`. */
export function createGlitchChain(
  ctx: BaseAudioContext,
  options: Partial<GlitchChainOptions> = {},
): Promise<GlitchChain> {
  return createWithUrl(ctx, {
    moduleUrl: glitchWorkletUrl,
    bassModuleUrl: bassWorkletUrl,
    ...options,
  });
}
