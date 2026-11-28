/**
 * Browser entry point for the teaching compressor: wires in the bundled worklet URL.
 * Vite bundles compressor.worklet.ts and compressor-core.ts into one self-contained
 * file in `npm run build`. Tests import compressor-node.ts directly.
 */

import compressorWorkletUrl from './compressor.worklet.ts?worker&url';
import {
  type CompressorHandle,
  type CompressorNodeOptions,
  createCompressorNode as createWithUrl,
} from './compressor-node';

export type {
  CompressorHandle,
  CompressorNodeOptions,
} from './compressor-node';
export {
  COMPRESSOR_PROCESSOR_NAME,
  type CompressorMeter,
  type CompressorParams,
  DEFAULT_COMPRESSOR_PARAMS,
  type DetectionMode,
  MAX_LOOKAHEAD_MS,
  gainComputerDb,
} from './compressor-core';
export { compressorWorkletUrl };

/** Creates a compressor node with the bundled worklet. Call after `engine.start()`. */
export function createCompressorNode(
  ctx: BaseAudioContext,
  options: Partial<CompressorNodeOptions> = {},
): Promise<CompressorHandle> {
  return createWithUrl(ctx, { moduleUrl: compressorWorkletUrl, ...options });
}
