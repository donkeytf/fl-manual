/**
 * One audio engine and one growl rig per page, shared by every growl-builder demo on it (and
 * by the resampling demo's loop player). Only one demo owns the sound at a time.
 *
 * - Audio starts only from a gesture: claim() calls engine.start() before its first await.
 * - The rig (graph.ts) goes into the engine's processor slot, so everything passes through the
 *   −1 dBFS safety limiter and the master volume.
 * - Matched bypass (match.ts) applies to the compared block only (settings.compare); every
 *   other bypass is plain unity. The chain stages and the sub split measure their trims live
 *   (graph.ts, src/audio/bass-graph.ts). A preset resets every trim (applyPreset and
 *   remeasure({ reset: true })), a mode switch resets that stage's, and knob drags re-measure
 *   debounced. The FM source's trim is measured offline here: at once after a large change, and
 *   REMEASURE_DEBOUNCE_MS after the last knob move, holding the previous trim meanwhile.
 *   The engine's own matching stays off: a source has no dry signal to compare with.
 */

import { dbToGain } from '../../audio/db';
import type { AudioEngine } from '../../audio/engine';
import { REMEASURE_DEBOUNCE_MS } from '../../audio/remeasure';
import {
  type CreateChain,
  type GrowlRig,
  type MatchTimers,
  attachRigToEngine,
  createGrowlRig,
} from './graph';
import { type BlockMatchInfo, type OfflineTrim, computeFmTrim } from './match';
import { BLOCK_IDS, type BlockId, type GrowlSettings } from './model';
import { BROWSER_CLOCK, type RiffClock, RiffPlayer } from './riff';
import { rampTo, safeDisconnect } from '../../audio/vocal-graph-util';

export type SessionStatus = 'off' | 'starting' | 'on' | 'error';

export interface SessionSnapshot {
  status: SessionStatus;
  owner: string | null;
  /** The owner's riff is looping. */
  riff: boolean;
  /** The owner's resampling loops are playing. */
  loops: boolean;
  masterDb: number;
  error: string | null;
}

export interface Readouts {
  limiterDb: number;
  /** Every block's matched-bypass state, for its badge. */
  blocks: Record<BlockId, BlockMatchInfo>;
}

export interface LoopRequest {
  a: Float32Array;
  b: Float32Array;
  /** Gain on loop B (pass 2) that matches it to A, dB. */
  gainBDb: number;
  hearB: boolean;
}

export interface UpdateOptions {
  /** A large change: re-measure the match at once. */
  reset?: boolean;
}

export interface GrowlSessionDeps {
  createEngine(): AudioEngine;
  createChain: CreateChain;
  computeFmTrim?: (s: GrowlSettings) => OfflineTrim;
  clock?: RiffClock;
  /** Timers of the sub split's live match (tests). */
  matchTimers?: MatchTimers;
}

export interface GrowlSession {
  subscribe(fn: () => void): () => void;
  getSnapshot(): SessionSnapshot;
  /** Call from a gesture. Makes `owner` the active demo with these settings. */
  claim(owner: string, settings: GrowlSettings): Promise<boolean>;
  update(owner: string, settings: GrowlSettings, opts?: UpdateOptions): void;
  noteOn(owner: string, settings: GrowlSettings, hz: number): Promise<void>;
  noteOff(owner: string): void;
  toggleRiff(owner: string, settings: GrowlSettings): Promise<void>;
  stopRiff(owner: string): void;
  /** Resampling demo: plays loop A or B (looping, in sync). Call from a gesture. */
  playLoops(owner: string, req: LoopRequest): Promise<boolean>;
  setHearB(owner: string, hearB: boolean): void;
  stopLoops(owner: string): void;
  setMasterDb(db: number): void;
  readouts(owner: string): Readouts | null;
}

const idleBlocks = (): Record<BlockId, BlockMatchInfo> =>
  Object.fromEntries(
    BLOCK_IDS.map((id) => [
      id,
      { enabled: false, matched: false, measuring: false, trimDb: 0 },
    ]),
  ) as Record<BlockId, BlockMatchInfo>;

interface LoopPlayer {
  input: AudioNode;
  output: GainNode;
  gainA: GainNode;
  gainB: GainNode;
  matchB: number;
  stop(): void;
}

export function createGrowlSession(deps: GrowlSessionDeps): GrowlSession {
  const measure = deps.computeFmTrim ?? computeFmTrim;
  const clock = deps.clock ?? BROWSER_CLOCK;
  let engine: AudioEngine | null = null;
  let rig: GrowlRig | null = null;
  let rigPending: Promise<GrowlRig> | null = null;
  let detach: (() => void) | null = null;
  let loops: LoopPlayer | null = null;
  let mode: 'none' | 'rig' | 'loops' = 'none';
  let settings: GrowlSettings | null = null;
  let fmTrim: OfflineTrim = { trimDb: 0, limited: false };
  let fmMeasuring = false;
  let timer: unknown = null;
  let snapshot: SessionSnapshot = {
    status: 'off',
    owner: null,
    riff: false,
    loops: false,
    masterDb: -12,
    error: null,
  };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<SessionSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const l of listeners) l();
  };
  const player = new RiffPlayer(
    {
      noteOn: (hz) => rig?.noteOn(hz),
      noteOff: () => rig?.noteOff(),
    },
    clock,
  );

  const getEngine = () => {
    if (!engine) {
      engine = deps.createEngine();
      snapshot = { ...snapshot, masterDb: engine.masterVolumeDb };
    }
    return engine;
  };

  const cancelMeasure = () => {
    if (timer !== null) clock.clearTimer(timer);
    timer = null;
  };

  /** Measures the FM trim for `s` and applies it. */
  const runMeasure = (s: GrowlSettings) => {
    timer = null;
    if (!rig || settings !== s) return;
    fmTrim = measure(s);
    fmMeasuring = false;
    rig.setFmTrimDb(fmTrim.trimDb);
    set({});
  };

  const scheduleMatch = (s: GrowlSettings, reset: boolean) => {
    cancelMeasure();
    // only the compared block is matched; every other bypass is plain unity
    rig?.setMatchTarget(s.compare, s.matching);
    const fmCompared = s.matching && s.compare === 'fm';
    // the held trim follows the FM's bypass state at once; the new one replaces it after measuring
    rig?.setFmTrimDb(fmCompared ? fmTrim.trimDb : 0);
    if (!fmCompared) {
      fmMeasuring = false;
      fmTrim = { trimDb: 0, limited: false };
      return;
    }
    fmMeasuring = true;
    if (reset) {
      fmTrim = { trimDb: 0, limited: false };
      rig?.setFmTrimDb(0);
    }
    // a timer even for a reset, so the click paints before the offline render runs
    timer = clock.setTimer(
      () => runMeasure(s),
      reset ? 0 : REMEASURE_DEBOUNCE_MS,
    );
  };

  const stopLoopPlayer = () => {
    loops?.stop();
    loops = null;
    if (snapshot.loops) set({ loops: false });
  };

  const useRig = async (eng: AudioEngine, s: GrowlSettings) => {
    if (!rig) {
      rigPending ??= createGrowlRig(
        eng.context!,
        s,
        deps.createChain,
        deps.matchTimers,
      );
      rig = await rigPending;
    }
    if (mode !== 'rig') {
      // detach first: the engine disconnects the old processor's output itself
      detach?.();
      stopLoopPlayer();
      detach = attachRigToEngine(eng, rig);
      mode = 'rig';
    }
    return rig;
  };

  const session: GrowlSession = {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => snapshot,

    async claim(owner, s) {
      const eng = getEngine();
      let started: Promise<void>;
      try {
        started = eng.start(); // synchronous part runs inside the gesture
      } catch (err) {
        started = Promise.reject(err);
      }
      if (snapshot.status !== 'on') set({ status: 'starting', error: null });
      try {
        await started;
        const r = await useRig(eng, s);
        if (snapshot.owner !== owner || settings !== s) {
          if (snapshot.owner !== owner) {
            player.stop();
            r.noteOff();
          }
          r.update(s, true);
          settings = s;
          scheduleMatch(s, true);
        }
        eng.setMasterVolumeDb(snapshot.masterDb);
        set({
          status: 'on',
          owner,
          error: null,
          riff: snapshot.owner === owner ? snapshot.riff : false,
        });
        return true;
      } catch (err) {
        set({
          status: 'error',
          owner,
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },

    update(owner, s, opts = {}) {
      if (!rig || snapshot.owner !== owner || mode !== 'rig' || !settings)
        return;
      const prev = settings;
      const reset =
        Boolean(opts.reset) ||
        prev.matching !== s.matching ||
        prev.compare !== s.compare ||
        BLOCK_IDS.some(
          (id) =>
            (id === 'sub' ? prev.sub.bypass : prev.chain.bypass[id]) !==
            (id === 'sub' ? s.sub.bypass : s.chain.bypass[id]),
        ) ||
        prev.chain.distortion.mode !== s.chain.distortion.mode ||
        prev.chain.comb.mode !== s.chain.comb.mode;
      rig.update(s, Boolean(opts.reset));
      settings = s;
      // a mode switch is a large change for that stage: start its match afresh
      if (prev.chain.distortion.mode !== s.chain.distortion.mode)
        rig.chain.stages.distortion.remeasure({ reset: true });
      if (prev.chain.comb.mode !== s.chain.comb.mode)
        rig.chain.stages.comb.remeasure({ reset: true });
      scheduleMatch(s, reset);
      set({});
    },

    async noteOn(owner, s, hz) {
      if (snapshot.owner !== owner || mode !== 'rig')
        if (!(await session.claim(owner, s))) return;
      if (snapshot.riff) session.stopRiff(owner);
      rig?.noteOn(hz);
    },

    noteOff(owner) {
      if (snapshot.owner === owner && mode === 'rig' && !snapshot.riff)
        rig?.noteOff();
    },

    async toggleRiff(owner, s) {
      if (snapshot.owner === owner && snapshot.riff && mode === 'rig') {
        session.stopRiff(owner);
        return;
      }
      if (!(await session.claim(owner, s))) return;
      player.play();
      set({ riff: true });
    },

    stopRiff(owner) {
      if (snapshot.owner !== owner) return;
      player.stop();
      if (snapshot.riff) set({ riff: false });
    },

    async playLoops(owner, req) {
      const eng = getEngine();
      let started: Promise<void>;
      try {
        started = eng.start();
      } catch (err) {
        started = Promise.reject(err);
      }
      if (snapshot.status !== 'on') set({ status: 'starting', error: null });
      try {
        await started;
        const ctx = eng.context!;
        player.stop();
        rig?.noteOff();
        detach?.();
        detach = null;
        stopLoopPlayer();
        const buf = (data: Float32Array) => {
          const b = ctx.createBuffer(1, data.length, ctx.sampleRate);
          b.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
          return b;
        };
        const srcA = ctx.createBufferSource();
        const srcB = ctx.createBufferSource();
        srcA.buffer = buf(req.a);
        srcB.buffer = buf(req.b);
        srcA.loop = srcB.loop = true;
        const gainA = ctx.createGain();
        const gainB = ctx.createGain();
        const out = ctx.createGain();
        const sink = ctx.createGain();
        const matchB = dbToGain(req.gainBDb);
        gainA.gain.value = req.hearB ? 0 : 1;
        gainB.gain.value = req.hearB ? matchB : 0;
        srcA.connect(gainA);
        srcB.connect(gainB);
        gainA.connect(out);
        gainB.connect(out);
        const t = ctx.currentTime + 0.05;
        srcA.start(t);
        srcB.start(t);
        loops = {
          input: sink,
          output: out,
          gainA,
          gainB,
          matchB,
          stop() {
            for (const s of [srcA, srcB])
              try {
                s.stop();
              } catch {
                // already stopped
              }
            for (const n of [srcA, srcB, gainA, gainB, out, sink])
              safeDisconnect(n);
          },
        };
        const prevBypassed = eng.bypassed;
        const prevMatching = eng.getMatchState().enabled;
        eng.setBypass(false);
        eng.setMatchingEnabled(false);
        eng.setProcessor({ input: sink, output: out });
        detach = () => {
          eng.setProcessor(null);
          eng.setBypass(prevBypassed);
          eng.setMatchingEnabled(prevMatching);
        };
        mode = 'loops';
        eng.setMasterVolumeDb(snapshot.masterDb);
        set({ status: 'on', owner, riff: false, loops: true, error: null });
        return true;
      } catch (err) {
        set({
          status: 'error',
          owner,
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },

    setHearB(owner, hearB) {
      if (!loops || snapshot.owner !== owner || !engine?.context) return;
      const now = engine.context.currentTime;
      rampTo(loops.gainA.gain, hearB ? 0 : 1, now, 0.03);
      rampTo(loops.gainB.gain, hearB ? loops.matchB : 0, now, 0.03);
    },

    stopLoops(owner) {
      if (snapshot.owner !== owner || mode !== 'loops') return;
      detach?.();
      detach = null;
      stopLoopPlayer();
      mode = 'none';
    },

    setMasterDb(db) {
      getEngine().setMasterVolumeDb(db);
      set({ masterDb: getEngine().masterVolumeDb });
    },

    readouts(owner) {
      if (!engine || snapshot.owner !== owner || snapshot.status !== 'on')
        return null;
      if (!rig || mode !== 'rig')
        return { limiterDb: engine.limiterReductionDb, blocks: idleBlocks() };
      const stages = rig.chain.getMatchStates();
      const on = (settings?.matching ?? true) && settings?.compare === 'fm';
      return {
        limiterDb: engine.limiterReductionDb,
        blocks: {
          fm: {
            enabled: on,
            matched: on && !fmMeasuring && !fmTrim.limited,
            measuring: on && fmMeasuring,
            trimDb: on ? fmTrim.trimDb : 0,
          },
          distortion: stages.distortion,
          formant: stages.formant,
          comb: stages.comb,
          filter: stages.filter,
          sub: rig.subMatchState(),
        },
      };
    },
  };
  return session;
}
