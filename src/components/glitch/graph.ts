/**
 * The lesson's processor: the 14.3 glitch chain plus the placement stage, built from native
 * nodes (no new DSP). It goes into the engine's processor slot, so B always ends in the safety
 * limiter and the master volume, and A is the dry source on the engine's bus.
 *
 *   input -+-> glitch chain -+-> hpWet -> highpass -+-> width (2×2 gains) -> layer level -+-> output
 *          |                 +-> hpDry -------------+                                     |
 *          +-> dry through (1 in layer mode, 0 in insert mode) ---------------------------+
 *
 * In insert mode the layer level is 0 dB, the high-pass is off and the width is 1, so the output
 * is exactly the chain's. Every glitch stage has zero latency, so the dry path needs no delay.
 */

import { dbToGain } from '../../audio/db';
import type { GlitchChain } from '../../audio/glitch-graph';
import { rampTo, safeDisconnect } from '../../audio/vocal-graph-util';
import { type Placement, widthGains } from './model';

/** Butterworth Q on a native high-pass node (Q is in dB for lowpass/highpass). */
export const HP_Q_DB = 20 * Math.log10(Math.SQRT1_2);
/** Glide for placement changes, s. */
export const PLACEMENT_RAMP_SECONDS = 0.03;

export interface GlitchRig {
  input: AudioNode;
  output: AudioNode;
  latencySeconds: number;
  chain: GlitchChain;
  readonly placement: Placement;
  setPlacement(p: Placement): void;
  dispose(): void;
}

export function createGlitchRig(
  ctx: BaseAudioContext,
  chain: GlitchChain,
  placement: Placement,
): GlitchRig {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const through = ctx.createGain();
  const hp = ctx.createBiquadFilter();
  const hpWet = ctx.createGain();
  const hpDry = ctx.createGain();
  const hpSum = ctx.createGain();
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(2);
  const ll = ctx.createGain();
  const lr = ctx.createGain();
  const rl = ctx.createGain();
  const rr = ctx.createGain();
  const level = ctx.createGain();
  hp.type = 'highpass';
  hp.Q.value = HP_Q_DB;
  // the chain output is stereo; force two channels so a mono source still splits L/R
  hpSum.channelCount = 2;
  hpSum.channelCountMode = 'explicit';
  hpSum.channelInterpretation = 'speakers';

  input.connect(chain.input);
  input.connect(through);
  through.connect(output);
  chain.output.connect(hpWet);
  chain.output.connect(hpDry);
  hpWet.connect(hp);
  hp.connect(hpSum);
  hpDry.connect(hpSum);
  hpSum.connect(split);
  split.connect(ll, 0);
  split.connect(lr, 0);
  split.connect(rl, 1);
  split.connect(rr, 1);
  ll.connect(merge, 0, 0);
  rl.connect(merge, 0, 0);
  lr.connect(merge, 0, 1);
  rr.connect(merge, 0, 1);
  merge.connect(level);
  level.connect(output);

  let cur = placement;
  const targets = (p: Placement) => {
    const w = widthGains(p.layer ? p.width : 1);
    const hpOn = p.layer && p.hpHz > 0;
    return {
      through: p.layer ? 1 : 0,
      level: p.layer ? dbToGain(p.layerDb) : 1,
      hpWet: hpOn ? 1 : 0,
      hpDry: hpOn ? 0 : 1,
      same: w.same,
      cross: w.cross,
      hpHz: hpOn ? p.hpHz : 20,
    };
  };
  const apply = (p: Placement, immediate: boolean) => {
    const t = targets(p);
    const set = (param: AudioParam, v: number) => {
      if (immediate) param.value = v;
      else rampTo(param, v, ctx.currentTime, PLACEMENT_RAMP_SECONDS);
    };
    set(through.gain, t.through);
    set(level.gain, t.level);
    set(hpWet.gain, t.hpWet);
    set(hpDry.gain, t.hpDry);
    set(ll.gain, t.same);
    set(rr.gain, t.same);
    set(lr.gain, t.cross);
    set(rl.gain, t.cross);
    if (immediate) hp.frequency.value = t.hpHz;
    else hp.frequency.setTargetAtTime(t.hpHz, ctx.currentTime, 0.01);
  };
  apply(cur, true);

  const nodes: AudioNode[] = [
    input,
    through,
    hp,
    hpWet,
    hpDry,
    hpSum,
    split,
    merge,
    ll,
    lr,
    rl,
    rr,
    level,
  ];
  return {
    input,
    output,
    latencySeconds: chain.latencySeconds,
    chain,
    get placement() {
      return cur;
    },
    setPlacement(p) {
      cur = p;
      apply(p, false);
    },
    dispose() {
      chain.dispose();
      safeDisconnect(chain.output);
      for (const n of nodes) safeDisconnect(n);
      // output stays connected to the engine slot (the engine disconnects it)
    },
  };
}
