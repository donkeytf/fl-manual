/**
 * Native Web Audio EQ: a chain of BiquadFilterNodes built from eq-core bands, plugged into
 * the engine's processor slot. The plotted curve comes from the same nodes
 * (getFrequencyResponse), so what you see is what you hear. eq-graph.test.ts checks that
 * this equals eq-core's combinedResponseDb.
 *
 *   input ─┬─> [band 1 stages] -> [band 2 stages] -> ... -> output ─> post analyser
 *          └─> pre analyser
 *
 * Dynamic band (peaking only): the signal arriving at the band also feeds a band-pass at the
 * band frequency, then a detector (AudioWorklet, eq-dynamic.worklet.ts) whose output, in dB,
 * is connected to the peaking node's `gain` AudioParam. The param's own value is the static
 * gain; the detector adds its (negative) cut on top, at audio rate, off the main thread.
 *
 * Solo: input -> band-pass at the soloed band's frequency and Q -> output, to hear the region
 * the band works on.
 *
 * Uses only nodes created from the context it is given (the engine's); never creates a context.
 */

import type { AudioProcessor } from './engine';
import { type EqBand, bandStages, toWebAudioParams } from './eq-core';
import type { DynamicBandParams } from './eq-dynamic-core';

export interface GraphBand extends EqBand {
  id: string;
  /** Peaking bands only: makes the band's gain follow its own level. */
  dynamic?: DynamicBandParams | null;
}

/** A running detector: `node` outputs the band gain change in dB. */
export interface DetectorHandle {
  node: AudioNode;
  /** Latest gain change reported by the detector, dB (<= 0). */
  readonly gainDb: number;
  setParams(patch: Partial<DynamicBandParams>): void;
  dispose(): void;
}

export interface EqGraphOptions {
  /** Creates a detector for a dynamic band. Without it, dynamic bands play as static bells. */
  createDetector?: (
    ctx: BaseAudioContext,
    params: DynamicBandParams,
  ) => DetectorHandle | null;
  /** Analyser FFT size. Default 4096. */
  analyserFftSize?: number;
}

export interface ResponseOptions {
  /** Add each dynamic band's current cut to its curve. */
  includeDynamic?: boolean;
}

export interface EqGraph {
  readonly input: AudioNode;
  readonly output: AudioNode;
  /** Spectrum before the EQ. */
  readonly preAnalyser: AnalyserNode;
  /** Spectrum after the EQ. */
  readonly postAnalyser: AnalyserNode;
  setBands(bands: readonly GraphBand[]): void;
  /** Band id to listen to through a band-pass, or null for the normal EQ. */
  setSolo(id: string | null): void;
  readonly soloId: string | null;
  /** Combined magnitude response in dB at each frequency, from the native nodes. */
  responseDb(freqs: Float32Array, opts?: ResponseOptions): Float32Array;
  /** One band's response in dB (zeros for unknown or disabled bands). */
  bandResponseDb(
    id: string,
    freqs: Float32Array,
    opts?: ResponseOptions,
  ): Float32Array;
  dynamicGainDb(id: string): number;
  asProcessor(): AudioProcessor;
  dispose(): void;
}

interface BuiltBand {
  band: GraphBand;
  key: string;
  stages: BiquadFilterNode[];
  side?: BiquadFilterNode;
  detector?: DetectorHandle;
  mirror?: BiquadFilterNode;
}

const FLOOR_DB = -400;

function isDynamic(b: GraphBand): b is GraphBand & {
  dynamic: DynamicBandParams;
} {
  return b.type === 'peaking' && !!b.dynamic;
}

export function createEqGraph(
  ctx: BaseAudioContext,
  options: EqGraphOptions = {},
): EqGraph {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const fft = options.analyserFftSize ?? 4096;
  const analyser = () => {
    const a = ctx.createAnalyser();
    a.fftSize = fft;
    a.smoothingTimeConstant = 0.85;
    return a;
  };
  const preAnalyser = analyser();
  const postAnalyser = analyser();
  input.connect(preAnalyser);
  output.connect(postAnalyser);

  let built: BuiltBand[] = [];
  let soloId: string | null = null;
  let soloNode: BiquadFilterNode | null = null;
  let disposed = false;

  const keyOf = (b: GraphBand) =>
    b.enabled === false
      ? 'off'
      : `${b.type}:${bandStages(b).length}:${isDynamic(b) && options.createDetector ? 'dyn' : 'static'}`;

  function applyBand(bb: BuiltBand, b: GraphBand) {
    bb.band = b;
    bandStages(b).forEach((s, i) => {
      const node = bb.stages[i];
      const wa = toWebAudioParams(s);
      node.type = wa.type;
      node.frequency.value = wa.frequency;
      node.Q.value = wa.Q;
      node.gain.value = wa.gain;
    });
    if (bb.side) {
      bb.side.frequency.value = b.frequency;
      bb.side.Q.value = b.q;
    }
    if (bb.detector && b.dynamic) bb.detector.setParams(b.dynamic);
  }

  function buildBand(b: GraphBand): BuiltBand {
    const bb: BuiltBand = { band: b, key: keyOf(b), stages: [] };
    if (b.enabled === false) return bb;
    bb.stages = bandStages(b).map(() => ctx.createBiquadFilter());
    if (isDynamic(b) && options.createDetector) {
      const detector = options.createDetector(ctx, b.dynamic);
      if (detector) {
        bb.detector = detector;
        bb.side = ctx.createBiquadFilter();
        bb.side.type = 'bandpass';
      }
    }
    applyBand(bb, b);
    return bb;
  }

  function disconnectBand(bb: BuiltBand) {
    for (const n of bb.stages) n.disconnect();
    bb.side?.disconnect();
    bb.detector?.node.disconnect();
  }

  function destroyBand(bb: BuiltBand) {
    disconnectBand(bb);
    bb.detector?.dispose();
    bb.mirror?.disconnect();
  }

  function wire() {
    input.disconnect();
    input.connect(preAnalyser);
    soloNode?.disconnect();
    for (const bb of built) disconnectBand(bb);
    if (disposed) return;

    const solo = soloId ? built.find((bb) => bb.band.id === soloId) : null;
    if (solo) {
      if (!soloNode) {
        soloNode = ctx.createBiquadFilter();
        soloNode.type = 'bandpass';
      }
      soloNode.frequency.value = solo.band.frequency;
      soloNode.Q.value = solo.band.q;
      input.connect(soloNode);
      soloNode.connect(output);
      return;
    }

    let prev: AudioNode = input;
    for (const bb of built) {
      if (bb.stages.length === 0) continue;
      if (bb.side && bb.detector) {
        prev.connect(bb.side);
        bb.side.connect(bb.detector.node);
        bb.detector.node.connect(bb.stages[0].gain);
      }
      for (const st of bb.stages) {
        prev.connect(st);
        prev = st;
      }
    }
    prev.connect(output);
  }

  function nodeResponseDb(
    node: BiquadFilterNode,
    freqs: Float32Array,
    acc: Float32Array,
  ) {
    const mag = new Float32Array(freqs.length);
    const phase = new Float32Array(freqs.length);
    node.getFrequencyResponse(
      freqs as Float32Array<ArrayBuffer>,
      mag as Float32Array<ArrayBuffer>,
      phase as Float32Array<ArrayBuffer>,
    );
    for (let i = 0; i < freqs.length; i++) {
      acc[i] +=
        mag[i] > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(mag[i])) : FLOOR_DB;
    }
  }

  function addBandResponse(
    bb: BuiltBand,
    freqs: Float32Array,
    acc: Float32Array,
    opts?: ResponseOptions,
  ) {
    bb.stages.forEach((st, i) => {
      if (i === 0 && opts?.includeDynamic && bb.detector) {
        // an unconnected copy with the live gain, so the real node's param stays untouched
        if (!bb.mirror) bb.mirror = ctx.createBiquadFilter();
        const m = bb.mirror;
        m.type = st.type;
        m.frequency.value = st.frequency.value;
        m.Q.value = st.Q.value;
        m.gain.value = st.gain.value + bb.detector.gainDb;
        nodeResponseDb(m, freqs, acc);
      } else nodeResponseDb(st, freqs, acc);
    });
  }

  return {
    input,
    output,
    preAnalyser,
    postAnalyser,
    get soloId() {
      return soloId;
    },

    setBands(bands) {
      if (disposed) return;
      const sameStructure =
        bands.length === built.length &&
        bands.every(
          (b, i) => built[i].band.id === b.id && built[i].key === keyOf(b),
        );
      if (sameStructure) {
        bands.forEach((b, i) => applyBand(built[i], b));
        if (soloId && soloNode) {
          const s = bands.find((b) => b.id === soloId);
          if (s) {
            soloNode.frequency.value = s.frequency;
            soloNode.Q.value = s.q;
          }
        }
        return;
      }
      for (const bb of built) destroyBand(bb);
      built = bands.map(buildBand);
      if (soloId && !bands.some((b) => b.id === soloId)) soloId = null;
      wire();
    },

    setSolo(id) {
      if (id === soloId) return;
      soloId = id;
      wire();
    },

    responseDb(freqs, opts) {
      const acc = new Float32Array(freqs.length);
      for (const bb of built) addBandResponse(bb, freqs, acc, opts);
      return acc;
    },

    bandResponseDb(id, freqs, opts) {
      const acc = new Float32Array(freqs.length);
      const bb = built.find((b) => b.band.id === id);
      if (bb) addBandResponse(bb, freqs, acc, opts);
      return acc;
    },

    dynamicGainDb(id) {
      return built.find((b) => b.band.id === id)?.detector?.gainDb ?? 0;
    },

    asProcessor() {
      return { input, output, latencySeconds: 0 };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const bb of built) destroyBand(bb);
      built = [];
      soloNode?.disconnect();
      input.disconnect();
      output.disconnect();
      preAnalyser.disconnect();
      postAnalyser.disconnect();
    },
  };
}
