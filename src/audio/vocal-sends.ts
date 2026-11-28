/**
 * Parallel vocal sends: a reverb and a tempo-synced delay, each with a ducking compressor
 * on its return that is keyed from the dry vocal.
 *
 * ```text
 *          +-> reverb send -> Convolver (synthetic stereo IR) -> duck (in 0) ---------+
 * input ---+                                                                          +-> output
 *  (dry)   +-> delay send -> sum -> Delay -> HP -> LP -+-> duck (in 0) ---------------+
 *    |                       ^                         |
 *    |                       +------ feedback gain <---+
 *    +-> key ------------------> duck (in 1) of both returns
 * ```
 *
 * - The repeats are filtered inside the loop (HP and LP, Butterworth, Q in dB on the
 *   node), so each repeat is thinner and darker than the one before.
 * - The IR comes from convolution-core's generators (`vocalReverbIr`), with the
 *   ConvolverNode's own normalisation off (the IR is energy-normalised already).
 * - Ducking: `createCompressorNode` with its sidechain (input 1) fed from `key`, which is
 *   the dry vocal (`input`) unless another node is given. Off = ratio 1.
 * - The returns do not report latency: a send is a parallel effect, and its delay is
 *   musical, not a processing artefact to compensate.
 */

import { toWebAudioBiquad } from './bands-core';
import type { CompressorMeter } from './compressor-core';
import { type CompressorHandle, createCompressorNode } from './compressor-node';
import { dbToGain } from './db';
import { safeDisconnect, smoothTo } from './vocal-graph-util';
import {
  DEFAULT_DELAY_NOTE,
  DEFAULT_DUCK,
  DEFAULT_REVERB_IR,
  type DuckParams,
  MAX_DELAY_SECONDS,
  type NoteValue,
  type ReverbIrOptions,
  SONG_B_BPM,
  beatSeconds,
  clampFeedback,
  delaySecondsFor,
  duckCompressorParams,
  vocalReverbIr,
} from './vocal-sends-core';

export type SendId = 'reverb' | 'delay';

export interface VocalSendsOptions {
  moduleUrl: string | URL;
  AudioWorkletNodeCtor?: typeof AudioWorkletNode;
  /** Sidechain key for both ducks. Default: the dry input. */
  key?: AudioNode;
  /** Default 150 (Song B). */
  bpm?: number;
  /** Default 1/8 dotted. */
  delayNote?: NoteValue;
  /** Default 0.35. */
  feedback?: number;
  /** In-loop high-pass, Hz. Default 300. */
  loopHighpassHz?: number;
  /** In-loop low-pass, Hz. Default 5000. */
  loopLowpassHz?: number;
  reverb?: Partial<Omit<ReverbIrOptions, 'sampleRate'>>;
  /** Send levels, dB. Defaults −12 (reverb) and −14 (delay). */
  reverbLevelDb?: number;
  delayLevelDb?: number;
  duck?: Partial<Record<SendId, Partial<DuckParams>>>;
}

export interface VocalSendsHandle {
  /** The dry vocal in (feeds both sends; also the default key). */
  readonly input: GainNode;
  /** Sum of the two returns. */
  readonly output: GainNode;
  readonly key: AudioNode;
  readonly reverb: {
    readonly send: GainNode;
    readonly convolver: ConvolverNode;
    readonly duck: CompressorHandle;
  };
  readonly delay: {
    readonly send: GainNode;
    readonly delay: DelayNode;
    readonly highpass: BiquadFilterNode;
    readonly lowpass: BiquadFilterNode;
    readonly feedback: GainNode;
    readonly duck: CompressorHandle;
  };
  readonly reverbOptions: Readonly<Omit<ReverbIrOptions, 'sampleRate'>>;
  readonly bpm: number;
  readonly note: Readonly<NoteValue>;
  readonly delaySeconds: number;
  readonly feedback: number;
  readonly duckParams: Readonly<Record<SendId, Readonly<DuckParams>>>;
  readonly duckMeters: Readonly<Record<SendId, Readonly<CompressorMeter>>>;
  setTempo(bpm: number): void;
  setDelayNote(note: NoteValue): void;
  setFeedback(feedback: number): void;
  setLoopFilter(patch: { highpassHz?: number; lowpassHz?: number }): void;
  setSendLevelDb(send: SendId, db: number): void;
  setDuck(send: SendId, patch: Partial<DuckParams>): void;
  dispose(): void;
}

function butterworth(
  ctx: BaseAudioContext,
  type: 'highpass' | 'lowpass',
  hz: number,
): BiquadFilterNode {
  const wa = toWebAudioBiquad({
    type,
    frequency: hz,
    q: Math.SQRT1_2,
    crossover: 0,
  });
  const bq = ctx.createBiquadFilter();
  bq.type = wa.type;
  bq.frequency.value = wa.frequency;
  bq.Q.value = wa.Q;
  return bq;
}

export async function createVocalSends(
  ctx: BaseAudioContext,
  options: VocalSendsOptions,
): Promise<VocalSendsHandle> {
  const { moduleUrl, AudioWorkletNodeCtor } = options;
  let bpm = options.bpm ?? SONG_B_BPM;
  beatSeconds(bpm); // validates
  let note: NoteValue = { ...(options.delayNote ?? DEFAULT_DELAY_NOTE) };
  let feedback = clampFeedback(options.feedback ?? 0.35);
  const duckParams: Record<SendId, DuckParams> = {
    reverb: { ...DEFAULT_DUCK, ...options.duck?.reverb },
    delay: { ...DEFAULT_DUCK, ...options.duck?.delay },
  };
  const reverbOptions = { ...DEFAULT_REVERB_IR, ...options.reverb };

  const makeDuck = (id: SendId) =>
    createCompressorNode(ctx, {
      moduleUrl,
      AudioWorkletNodeCtor,
      lookaheadMs: 0,
      ...duckCompressorParams(duckParams[id]),
    });
  const reverbDuck = await makeDuck('reverb');
  const delayDuck = await makeDuck('delay');

  const created: AudioNode[] = [];
  const gain = (value: number) => {
    const g = ctx.createGain();
    g.gain.value = value;
    created.push(g);
    return g;
  };
  const input = gain(1);
  const output = gain(1);
  const key = options.key ?? input;

  // reverb
  const reverbSend = gain(dbToGain(options.reverbLevelDb ?? -12));
  const convolver = ctx.createConvolver();
  created.push(convolver);
  convolver.normalize = false; // must be set before the buffer
  const [irL, irR] = vocalReverbIr({
    sampleRate: ctx.sampleRate,
    ...reverbOptions,
  });
  const ir = ctx.createBuffer(2, irL.length, ctx.sampleRate);
  ir.getChannelData(0).set(irL);
  ir.getChannelData(1).set(irR);
  convolver.buffer = ir;
  input.connect(reverbSend);
  reverbSend.connect(convolver);
  convolver.connect(reverbDuck.input);
  reverbDuck.output.connect(output);

  // delay with a filtered feedback loop
  const delaySend = gain(dbToGain(options.delayLevelDb ?? -14));
  const loopIn = gain(1);
  const delay = ctx.createDelay(MAX_DELAY_SECONDS);
  created.push(delay);
  delay.delayTime.value = delaySecondsFor(bpm, note);
  const highpass = butterworth(ctx, 'highpass', options.loopHighpassHz ?? 300);
  const lowpass = butterworth(ctx, 'lowpass', options.loopLowpassHz ?? 5000);
  created.push(highpass, lowpass);
  const fb = gain(feedback);
  input.connect(delaySend);
  delaySend.connect(loopIn);
  loopIn.connect(delay);
  delay.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(fb);
  fb.connect(loopIn);
  lowpass.connect(delayDuck.input);
  delayDuck.output.connect(output);

  // ducking: the dry vocal keys both returns
  reverbDuck.connectSidechain(key);
  delayDuck.connectSidechain(key);

  const ducks: Record<SendId, CompressorHandle> = {
    reverb: reverbDuck,
    delay: delayDuck,
  };
  const sends: Record<SendId, GainNode> = {
    reverb: reverbSend,
    delay: delaySend,
  };
  const retime = () =>
    smoothTo(delay.delayTime, delaySecondsFor(bpm, note), ctx.currentTime);

  return {
    input,
    output,
    key,
    reverb: { send: reverbSend, convolver, duck: reverbDuck },
    delay: {
      send: delaySend,
      delay,
      highpass,
      lowpass,
      feedback: fb,
      duck: delayDuck,
    },
    reverbOptions,
    get bpm() {
      return bpm;
    },
    get note() {
      return note;
    },
    get delaySeconds() {
      return delaySecondsFor(bpm, note);
    },
    get feedback() {
      return feedback;
    },
    get duckParams() {
      return duckParams;
    },
    get duckMeters() {
      return { reverb: reverbDuck.meter, delay: delayDuck.meter };
    },
    setTempo(next) {
      beatSeconds(next);
      bpm = next;
      retime();
    },
    setDelayNote(next) {
      note = { ...next };
      retime();
    },
    setFeedback(next) {
      feedback = clampFeedback(next);
      smoothTo(fb.gain, feedback, ctx.currentTime);
    },
    setLoopFilter({ highpassHz, lowpassHz }) {
      const now = ctx.currentTime;
      if (highpassHz !== undefined && highpassHz > 0)
        smoothTo(highpass.frequency, highpassHz, now);
      if (lowpassHz !== undefined && lowpassHz > 0)
        smoothTo(lowpass.frequency, lowpassHz, now);
    },
    setSendLevelDb(send, db) {
      smoothTo(sends[send].gain, dbToGain(db), ctx.currentTime);
    },
    setDuck(send, patch) {
      duckParams[send] = { ...duckParams[send], ...patch };
      ducks[send].setParams(duckCompressorParams(duckParams[send]));
    },
    dispose() {
      reverbDuck.dispose();
      delayDuck.dispose();
      for (const n of created) safeDisconnect(n);
    },
  };
}
