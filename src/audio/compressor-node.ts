/**
 * Main-thread factory for the teaching compressor worklet. The result fits
 * `engine.setProcessor()`: `{ input, output, latencySeconds, dispose }`.
 *
 * Parameters travel as port messages (`setParams`), not AudioParams: the detector mode and
 * sidechain switch are not numbers, and one mechanism for everything keeps the worklet
 * small. Updates apply at the start of the next 128-sample render quantum. The
 * lookahead is fixed per node because it sets `latencySeconds`, which the engine uses
 * to delay the dry path; create a new node to change it.
 *
 * Browser code should import from `compressor.ts`, which supplies the bundled worklet
 * URL. Tests import this file and inject `moduleUrl`.
 */

import {
  COMPRESSOR_PROCESSOR_NAME,
  type CompressorMeter,
  type CompressorParams,
  DEFAULT_COMPRESSOR_PARAMS,
  LEVEL_FLOOR_DB,
  lookaheadSamples,
  sanitizeParams,
} from './compressor-core';
import type { AudioProcessor } from './engine';
import { ensureWorkletSupport } from './worklet-support';

export interface CompressorNodeOptions extends Partial<CompressorParams> {
  /** URL of the bundled compressor worklet module. */
  moduleUrl: string | URL;
  /** Audio-path lookahead, ms (0..20). Default 0. Also the reported latency. */
  lookaheadMs?: number;
  /** Dependency injection for tests. */
  AudioWorkletNodeCtor?: typeof AudioWorkletNode;
}

export interface CompressorHandle extends AudioProcessor {
  /** The underlying worklet node (input 0 = main, input 1 = sidechain). */
  readonly node: AudioWorkletNode;
  /** Lookahead in seconds (whole samples); the engine delays the dry path by this. */
  readonly latencySeconds: number;
  /** Parameters as last sent to the worklet. */
  readonly params: Readonly<CompressorParams>;
  /** Latest meter message from the worklet (about every 50 ms). */
  readonly meter: Readonly<CompressorMeter>;
  /** Sends a parameter update (port message). Invalid values are clamped by the worklet. */
  setParams(patch: Partial<CompressorParams>): void;
  /** Connects a source to the sidechain input (input 1). Replaces any previous source. */
  connectSidechain(source: AudioNode, outputIndex?: number): void;
  /** Disconnects the sidechain source, so detection falls back to the main input. */
  disconnectSidechain(): void;
  /** Disconnects everything and lets the worklet stop. */
  dispose(): void;
}

const loaded = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

function loadModule(ctx: BaseAudioContext, url: string): Promise<void> {
  let perCtx = loaded.get(ctx);
  if (!perCtx) {
    perCtx = new Map();
    loaded.set(ctx, perCtx);
  }
  let p = perCtx.get(url);
  if (!p) {
    ensureWorkletSupport(ctx); // clear error instead of "undefined.addModule" on insecure pages
    p = ctx.audioWorklet.addModule(url);
    perCtx.set(url, p);
    p.catch(() => perCtx.delete(url)); // allow a retry after a failed load
  }
  return p;
}

/** A real 0 is a valid reading (0 dBFS); only non-finite values fall back. */
function finiteOr(x: unknown, fallback: number): number {
  const v = Number(x);
  return Number.isFinite(v) ? v : fallback;
}

/** Loads the worklet module (once per context) and creates a compressor node. */
export async function createCompressorNode(
  ctx: BaseAudioContext,
  options: CompressorNodeOptions,
): Promise<CompressorHandle> {
  const { moduleUrl, AudioWorkletNodeCtor, lookaheadMs = 0, ...rest } = options;
  await loadModule(ctx, String(moduleUrl));
  const Worklet = AudioWorkletNodeCtor ?? AudioWorkletNode;
  let params = sanitizeParams({ ...DEFAULT_COMPRESSOR_PARAMS }, rest);
  const node = new Worklet(ctx, COMPRESSOR_PROCESSOR_NAME, {
    numberOfInputs: 2,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: { ...params, lookaheadMs },
  });
  const latencySeconds =
    lookaheadSamples(lookaheadMs, ctx.sampleRate) / ctx.sampleRate;
  let meter: CompressorMeter = {
    gainReductionDb: 0,
    inputPeakDb: LEVEL_FLOOR_DB,
    outputPeakDb: LEVEL_FLOOR_DB,
    sidechainActive: false,
  };
  node.port.onmessage = (e: MessageEvent) => {
    const d = e.data as (Partial<CompressorMeter> & { type?: string }) | null;
    if (d?.type !== 'meter') return;
    meter = {
      gainReductionDb: finiteOr(d.gainReductionDb, 0),
      inputPeakDb: finiteOr(d.inputPeakDb, LEVEL_FLOOR_DB),
      outputPeakDb: finiteOr(d.outputPeakDb, LEVEL_FLOOR_DB),
      sidechainActive: d.sidechainActive === true,
    };
  };
  let sidechainSource: AudioNode | null = null;

  const handle: CompressorHandle = {
    node,
    input: node,
    output: node,
    latencySeconds,
    get params() {
      return params;
    },
    get meter() {
      return meter;
    },
    setParams(patch) {
      params = sanitizeParams(params, patch);
      node.port.postMessage({ type: 'params', params: patch });
    },
    connectSidechain(source, outputIndex = 0) {
      handle.disconnectSidechain();
      source.connect(node, outputIndex, 1);
      sidechainSource = source;
    },
    disconnectSidechain() {
      if (!sidechainSource) return;
      try {
        sidechainSource.disconnect(node);
      } catch {
        // already disconnected
      }
      sidechainSource = null;
    },
    dispose() {
      handle.disconnectSidechain();
      node.port.postMessage({ type: 'dispose' });
      node.port.onmessage = null;
      node.disconnect();
    },
  };
  return handle;
}
