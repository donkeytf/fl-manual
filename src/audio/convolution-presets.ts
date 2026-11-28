/**
 * Named synthetic impulse responses for the convolution lesson demos. Pure functions on top of
 * convolution-core.ts: the same parameters always give the same IR, so what you see is what you hear.
 *
 * Every IR is normalised to unit energy so that switching IRs does not change the level much.
 */

import {
  drawnTapsToIr,
  earlyReflectionsIr,
  echoIr,
  impulseIr,
  irEnergy,
  normalizeEnergy,
  reverseIr,
  rt60TailIr,
  sumIrs,
  truncateIr,
} from './convolution-core';

export type IrKind =
  'identity' | 'echo' | 'room' | 'tail' | 'reverse' | 'comb' | 'drawn';

export interface IrParams {
  kind: IrKind;
  /** echo: time between repeats. */
  delayMs: number;
  /** echo: number of repeats. */
  repeats: number;
  /** echo and comb: level of each repeat relative to the last (0..0.95). */
  feedback: number;
  /** room, tail: seconds for the tail to fall by 60 dB. */
  rt60: number;
  /** room, tail: silence before the sound arrives. */
  preDelayMs: number;
  /** room, tail, reverse: 0..0.99, higher = darker tail. */
  damping: number;
  /** room: stretches the early-reflection times (1 = base pattern). */
  roomSize: number;
  /** All kinds: the IR is cut to this length with a short fade (the "IR length" control). */
  maxLengthS: number;
  /** comb: the pitch the comb rings at. */
  combHz: number;
  /** drawn: tap heights, each -1..1, spread over `drawnSpanS`. */
  taps: number[];
}

export const DRAWN_SPAN_S = 0.4;
export const DRAWN_TAP_COUNT = 40;

export const DEFAULT_IR_PARAMS: IrParams = {
  kind: 'room',
  delayMs: 250,
  repeats: 4,
  feedback: 0.5,
  rt60: 1.2,
  preDelayMs: 0,
  damping: 0.4,
  roomSize: 1,
  maxLengthS: 4,
  combHz: 220,
  taps: [],
};

export const IR_KIND_LABELS: Record<IrKind, string> = {
  identity: 'Single impulse (no change)',
  echo: 'Echo (delayed copies)',
  room: 'Small room (early reflections + tail)',
  tail: 'Reverb tail only',
  reverse: 'Reversed tail',
  comb: 'Tuned comb (rings at a pitch)',
  drawn: 'Draw your own',
};

const TAIL_TO_EARLY_ENERGY = 1.5;

function build(params: IrParams, sampleRate: number): Float32Array {
  const pre = Math.max(0, params.preDelayMs) / 1000;
  const damping = params.damping;
  switch (params.kind) {
    case 'identity':
      return impulseIr();
    case 'echo':
      return echoIr({
        delaySamples: Math.max(
          1,
          Math.round((params.delayMs / 1000) * sampleRate),
        ),
        repeats: Math.max(0, Math.round(params.repeats)),
        feedback: params.feedback,
      });
    case 'room': {
      const early = earlyReflectionsIr({
        sampleRate,
        preDelaySeconds: pre,
        roomSize: params.roomSize,
      });
      const tail = rt60TailIr({
        sampleRate,
        rt60Seconds: params.rt60,
        preDelaySeconds: pre + 0.02 * params.roomSize,
        damping,
        seed: 7,
      });
      return sumIrs(early, normalizeEnergy(tail, TAIL_TO_EARLY_ENERGY));
    }
    case 'tail':
      return rt60TailIr({
        sampleRate,
        rt60Seconds: params.rt60,
        preDelaySeconds: pre,
        damping,
        seed: 7,
      });
    case 'reverse':
      return reverseIr(
        rt60TailIr({
          sampleRate,
          rt60Seconds: params.rt60,
          damping,
          seed: 7,
        }),
      );
    case 'comb': {
      const fb = Math.min(0.95, Math.max(0.05, params.feedback));
      return echoIr({
        delaySamples: Math.max(1, Math.round(sampleRate / params.combHz)),
        repeats: Math.min(400, Math.ceil(Math.log(0.001) / Math.log(fb))),
        feedback: fb,
      });
    }
    case 'drawn':
      return drawnTapsToIr(params.taps, DRAWN_SPAN_S, sampleRate);
  }
}

/** Builds the IR for `params` at `sampleRate`, cut to `maxLengthS` and normalised to unit energy. */
export function buildIr(params: IrParams, sampleRate: number): Float32Array {
  const raw = build(params, sampleRate);
  const cut = truncateIr(
    raw,
    Math.max(1, Math.round(params.maxLengthS * sampleRate)),
    Math.round(0.02 * sampleRate),
  );
  return irEnergy(cut) > 0 ? normalizeEnergy(cut, 1) : impulseIr();
}
