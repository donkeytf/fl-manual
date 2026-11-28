/**
 * Browser entry for the EQ: wires the bundled dynamic-band detector worklet into
 * createEqGraph. Tests import eq-graph.ts directly (the `?worker&url` import needs Vite).
 */

import detectorWorkletUrl from './eq-dynamic.worklet.ts?worker&url';
import {
  EQ_DETECTOR_PROCESSOR_NAME,
  type DynamicBandParams,
} from './eq-dynamic-core';
import { type DetectorHandle, type EqGraph, createEqGraph } from './eq-graph';
import { ensureWorkletSupport } from './worklet-support';

const modules = new WeakMap<BaseAudioContext, Promise<void>>();

/** Loads the detector worklet module once per context. */
export function loadEqDetector(ctx: BaseAudioContext): Promise<void> {
  let p = modules.get(ctx);
  if (!p) {
    try {
      ensureWorkletSupport(ctx);
      p = ctx.audioWorklet.addModule(detectorWorkletUrl);
    } catch (err) {
      return Promise.reject(err);
    }
    p.catch(() => modules.delete(ctx));
    modules.set(ctx, p);
  }
  return p;
}

function createDetector(
  ctx: BaseAudioContext,
  params: DynamicBandParams,
): DetectorHandle {
  const node = new AudioWorkletNode(ctx, EQ_DETECTOR_PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: params,
  });
  let gainDb = 0;
  node.port.onmessage = (e: MessageEvent) => {
    const v = (e.data as { gainDb?: unknown } | null)?.gainDb;
    if (typeof v === 'number') gainDb = v;
  };
  return {
    node,
    get gainDb() {
      return gainDb;
    },
    setParams(patch) {
      node.port.postMessage({ type: 'params', params: patch });
    },
    dispose() {
      node.port.onmessage = null;
      node.disconnect();
    },
  };
}

/**
 * EQ graph with dynamic-band support. If the worklet cannot load, dynamic bands fall back to
 * static bells (the EQ itself is all native nodes and keeps working).
 */
export async function createBrowserEqGraph(
  ctx: BaseAudioContext,
): Promise<{ graph: EqGraph; dynamicAvailable: boolean }> {
  try {
    await loadEqDetector(ctx);
    return {
      graph: createEqGraph(ctx, { createDetector }),
      dynamicAvailable: true,
    };
  } catch {
    return { graph: createEqGraph(ctx), dynamicAvailable: false };
  }
}
