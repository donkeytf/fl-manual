/**
 * Split-band de-esser from native nodes plus the teaching compressor worklet. The graph
 * is the topology in vocal-deesser-core.ts (which runs it offline for the tests):
 *
 * ```text
 *                     +-> band 0 (LP4 low) -------------------> mask 0 -+
 * input -> splitter --+                                                 +-> mainGain -+
 *        (LR4 @ low)  +-> band 1 (HP4 low) -+-> compressor (in 0) -> mask 1 -+          +-> output
 *                                           +-> LP4(high) = detector -> compressor (in 1)  |
 *                                                          +-> listenGain ----------------+
 * ```
 *
 * - The band splitter (bands-node.ts) supplies the LR4 split and its flat-sum guarantee;
 *   the compressor is its band-1 insert. The compressor has no lookahead, so the two
 *   bands stay aligned and the de-esser's latency is 0.
 * - **Listen** (`setListen`): `'detector'` plays only what the sidechain hears (the
 *   sibilance band) so you can tune the band edges; `'band'` solos the processed high
 *   band so you can hear the reduction itself; `'off'` is the normal output.
 *
 * Browser code passes `compressorWorkletUrl` (from compressor.ts) as `moduleUrl`.
 */

import { toWebAudioBiquad } from './bands-core';
import { type BandSplitterHandle, createBandSplitter } from './bands-node';
import type { CompressorMeter } from './compressor-core';
import { type CompressorHandle, createCompressorNode } from './compressor-node';
import type { AudioProcessor } from './engine';
import {
  DEFAULT_DEESSER,
  type DeEsserParams,
  deesserCompressorParams,
  deesserCrossovers,
  deesserDetectorExtraStages,
  sanitizeDeesser,
} from './vocal-deesser-core';
import { safeDisconnect, smoothTo } from './vocal-graph-util';

export type DeEsserListen = 'off' | 'detector' | 'band';

export interface DeEsserNodeOptions extends Partial<DeEsserParams> {
  /** URL of the compressor worklet module. */
  moduleUrl: string | URL;
  /** Dependency injection for tests. */
  AudioWorkletNodeCtor?: typeof AudioWorkletNode;
}

export interface DeEsserHandle extends AudioProcessor {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly latencySeconds: 0;
  readonly splitter: BandSplitterHandle;
  readonly compressor: CompressorHandle;
  /** End of the detector filter (what the sidechain hears). */
  readonly detector: AudioNode;
  /** The LP4 pair after the splitter's high band. */
  readonly detectorFilters: readonly BiquadFilterNode[];
  /** Normal output level (0 while listening to the detector). */
  readonly mainGain: GainNode;
  /** Detector monitor level (1 while listening to the detector). */
  readonly listenGain: GainNode;
  readonly params: Readonly<DeEsserParams>;
  readonly listen: DeEsserListen;
  /** Compressor meter: gain reduction of the high band, etc. */
  readonly meter: Readonly<CompressorMeter>;
  setParams(patch: Partial<DeEsserParams>): void;
  setListen(mode: DeEsserListen): void;
  dispose(): void;
}

export async function createDeEsser(
  ctx: BaseAudioContext,
  options: DeEsserNodeOptions,
): Promise<DeEsserHandle> {
  const { moduleUrl, AudioWorkletNodeCtor, ...rest } = options;
  let params = sanitizeDeesser(DEFAULT_DEESSER, rest, ctx.sampleRate);
  const compressor = await createCompressorNode(ctx, {
    moduleUrl,
    AudioWorkletNodeCtor,
    lookaheadMs: 0,
    ...deesserCompressorParams(params),
  });
  const splitter = createBandSplitter(ctx, {
    crossovers: deesserCrossovers(params),
  });
  splitter.setInsert(1, compressor);

  const detectorFilters = deesserDetectorExtraStages(params).map((st) => {
    const wa = toWebAudioBiquad(st);
    const bq = ctx.createBiquadFilter();
    bq.type = wa.type;
    bq.frequency.value = wa.frequency;
    bq.Q.value = wa.Q;
    return bq;
  });
  splitter.bandOutputs[1].connect(detectorFilters[0]);
  detectorFilters[0].connect(detectorFilters[1]);
  const detector = detectorFilters[1];
  compressor.connectSidechain(detector);

  const input = ctx.createGain();
  const output = ctx.createGain();
  const mainGain = ctx.createGain();
  const listenGain = ctx.createGain();
  mainGain.gain.value = 1;
  listenGain.gain.value = 0;
  input.connect(splitter.input);
  splitter.output.connect(mainGain);
  mainGain.connect(output);
  detector.connect(listenGain);
  listenGain.connect(output);
  let listen: DeEsserListen = 'off';

  const handle: DeEsserHandle = {
    input,
    output,
    latencySeconds: 0,
    splitter,
    compressor,
    detector,
    detectorFilters,
    mainGain,
    listenGain,
    get params() {
      return params;
    },
    get listen() {
      return listen;
    },
    get meter() {
      return compressor.meter;
    },
    setParams(patch) {
      const prev = params;
      params = sanitizeDeesser(params, patch, ctx.sampleRate);
      compressor.setParams(deesserCompressorParams(params));
      if (params.bandLowHz !== prev.bandLowHz)
        params.bandLowHz = splitter.setCrossover(0, params.bandLowHz);
      if (params.bandHighHz !== prev.bandHighHz) {
        const now = ctx.currentTime;
        for (const f of detectorFilters)
          smoothTo(f.frequency, params.bandHighHz, now);
      }
    },
    setListen(mode) {
      listen = mode;
      const now = ctx.currentTime;
      smoothTo(mainGain.gain, mode === 'detector' ? 0 : 1, now);
      smoothTo(listenGain.gain, mode === 'detector' ? 1 : 0, now);
      splitter.setSolo(1, mode === 'band');
    },
    dispose() {
      compressor.dispose();
      splitter.dispose();
      for (const n of [input, output, mainGain, listenGain, ...detectorFilters])
        safeDisconnect(n);
    },
  };
  return handle;
}
