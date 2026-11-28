/**
 * Convolution processor for the audio engine's processor slot (engine.setProcessor).
 *
 * A native ConvolverNode (the browser does the FFT work) fed with a synthetic IR from convolution-core,
 * plus an internal wet/dry mix:
 *
 *   input -+-> dry gain (1 - mix) ---------------------------+-> output
 *          +-> ConvolverNode -> IR fader -> wet gain (mix) ---+
 *
 * The IR is used exactly as given (`normalize = false`), so level is controlled by our own normalisation.
 * Changing the IR builds a new ConvolverNode and crossfades, so there is no click (callers should debounce
 * rapid changes: each one builds a node). No latency is reported:
 * these IRs start at sample 0 and the native node adds no delay we need to compensate.
 */

import type { AudioProcessor } from './engine';

/** The subset of BaseAudioContext used here (lets tests pass a small fake). */
export type ConvolutionContext = Pick<
  BaseAudioContext,
  | 'createGain'
  | 'createConvolver'
  | 'createBuffer'
  | 'currentTime'
  | 'sampleRate'
>;

export interface ConvolutionProcessor extends AudioProcessor {
  /** Swap the impulse response (crossfaded over about 30 ms). */
  setIr(ir: Float32Array): void;
  /** 0 = dry only, 1 = wet only. Clamped. */
  setMix(mix: number): void;
  readonly mix: number;
}

export interface ConvolutionProcessorOptions {
  ir: Float32Array;
  mix: number;
}

const CROSSFADE_S = 0.03;
const SMOOTH_TC = 0.01;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

interface Voice {
  convolver: ConvolverNode;
  fader: GainNode;
}

export function createConvolutionProcessor(
  ctx: ConvolutionContext,
  options: ConvolutionProcessorOptions,
): ConvolutionProcessor {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  let mix = clamp01(options.mix);
  dry.gain.value = 1 - mix;
  wet.gain.value = mix;
  input.connect(dry);
  dry.connect(output);
  wet.connect(output);

  let current: Voice | null = null;
  let disposed = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const retired: Voice[] = [];

  function makeVoice(ir: Float32Array): Voice {
    const convolver = ctx.createConvolver();
    convolver.normalize = false;
    const buffer = ctx.createBuffer(1, Math.max(1, ir.length), ctx.sampleRate);
    buffer.getChannelData(0).set(ir);
    convolver.buffer = buffer;
    const fader = ctx.createGain();
    input.connect(convolver);
    convolver.connect(fader);
    fader.connect(wet);
    return { convolver, fader };
  }

  function release(v: Voice) {
    v.convolver.disconnect();
    v.fader.disconnect();
  }

  function setIr(ir: Float32Array) {
    if (disposed) return;
    const next = makeVoice(ir);
    const now = ctx.currentTime;
    if (current) {
      const old = current;
      next.fader.gain.setValueAtTime(0, now);
      next.fader.gain.linearRampToValueAtTime(1, now + CROSSFADE_S);
      // Start from where the outgoing path actually is, so a call mid-fade does not snap.
      const level = old.fader.gain.value;
      old.fader.gain.cancelScheduledValues(now);
      old.fader.gain.setValueAtTime(level, now);
      old.fader.gain.linearRampToValueAtTime(0, now + CROSSFADE_S);
      retired.push(old);
      const t = setTimeout(
        () => {
          timers.delete(t);
          const i = retired.indexOf(old);
          if (i >= 0) retired.splice(i, 1);
          input.disconnect(old.convolver);
          release(old);
        },
        CROSSFADE_S * 1000 + 100,
      );
      timers.add(t);
    }
    current = next;
  }

  setIr(options.ir);

  return {
    input,
    output,
    setIr,
    setMix(v: number) {
      mix = clamp01(v);
      if (disposed) return;
      const now = ctx.currentTime;
      dry.gain.setTargetAtTime(1 - mix, now, SMOOTH_TC);
      wet.gain.setTargetAtTime(mix, now, SMOOTH_TC);
    },
    get mix() {
      return mix;
    },
    dispose() {
      disposed = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      for (const v of retired) release(v);
      retired.length = 0;
      if (current) release(current);
      current = null;
      input.disconnect();
      dry.disconnect();
      wet.disconnect();
      output.disconnect();
    },
  };
}
