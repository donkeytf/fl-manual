/**
 * Vocal EQ stage: high-pass -> presence bell -> air shelf, three native BiquadFilterNodes
 * set from `vocalEqNodeSettings` (vocal-eq-core.ts). The high-pass Q goes on the node in
 * dB (Web Audio lowpass/highpass semantics); the bell's Q is linear; the shelf has none.
 * Latency 0. Fits `engine.setProcessor()` and the vocal chain's stage slots.
 */

import type { AudioProcessor } from './engine';
import {
  DEFAULT_VOCAL_EQ,
  type NativeBiquadSettings,
  type VocalEqParams,
  sanitizeVocalEq,
  vocalEqNodeSettings,
} from './vocal-eq-core';
import { safeDisconnect, smoothTo } from './vocal-graph-util';

export interface VocalEqHandle extends AudioProcessor {
  readonly input: BiquadFilterNode;
  readonly output: BiquadFilterNode;
  readonly latencySeconds: 0;
  /** [high-pass, presence bell, air shelf]. */
  readonly filters: readonly BiquadFilterNode[];
  readonly params: Readonly<VocalEqParams>;
  setParams(patch: Partial<VocalEqParams>): void;
  dispose(): void;
}

function apply(
  node: BiquadFilterNode,
  s: NativeBiquadSettings,
  now: number | null,
): void {
  const set = (p: AudioParam, v: number) => {
    if (now === null) p.value = v;
    else smoothTo(p, v, now);
  };
  set(node.frequency, s.frequency);
  set(node.gain, s.gain);
  if (s.Q !== undefined) set(node.Q, s.Q);
}

export function createVocalEq(
  ctx: BaseAudioContext,
  initial: Partial<VocalEqParams> = {},
): VocalEqHandle {
  let params = sanitizeVocalEq(DEFAULT_VOCAL_EQ, initial, ctx.sampleRate);
  const settings = vocalEqNodeSettings(params);
  const filters = settings.map((s) => {
    const f = ctx.createBiquadFilter();
    f.type = s.type;
    apply(f, s, null);
    return f;
  });
  filters[0].connect(filters[1]);
  filters[1].connect(filters[2]);

  return {
    input: filters[0],
    output: filters[2],
    latencySeconds: 0,
    filters,
    get params() {
      return params;
    },
    setParams(patch) {
      params = sanitizeVocalEq(params, patch, ctx.sampleRate);
      const now = ctx.currentTime;
      vocalEqNodeSettings(params).forEach((s, i) => apply(filters[i], s, now));
    },
    dispose() {
      for (const f of filters) safeDisconnect(f);
    },
  };
}
