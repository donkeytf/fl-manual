/**
 * One audio engine and one synth per page, shared by every synth demo on it.
 *
 * - Nothing touches Web Audio until a demo calls claim() or noteOn() from a click, tap or key
 *   press: engine.start() runs synchronously before the first await (gesture rule, see
 *   src/audio/README.md).
 * - The synth goes into the engine's processor slot (attachSynthToEngine), so every note passes
 *   through the −1 dBFS safety limiter and the master volume.
 * - Only one demo owns the synth at a time. Claiming it releases the previous demo's notes and
 *   loads the new demo's settings.
 */

import { createAudioEngine } from '../../audio';
import type { AudioEngine } from '../../audio/engine';
import {
  attachSynthToEngine,
  createSynth,
  type Synth,
} from '../../audio/synth-graph';
import type { SynthParams } from '../../audio/synth-params';

export type SessionStatus = 'off' | 'starting' | 'on' | 'error';

export interface SessionSnapshot {
  status: SessionStatus;
  owner: string | null;
  masterDb: number;
  error: string | null;
}

export interface SynthSession {
  readonly snapshot: SessionSnapshot;
  readonly engine: AudioEngine;
  readonly synth: Synth | null;
  subscribe(fn: () => void): () => void;
  /** Call from a user gesture. Resolves to the synth, or null if audio could not start. */
  claim(owner: string, params: Partial<SynthParams>): Promise<Synth | null>;
  /** Pushes new settings to the synth if `owner` holds it. */
  update(owner: string, params: Partial<SynthParams>): void;
  /** Call from a user gesture. Starts audio first if needed. */
  noteOn(
    owner: string,
    params: Partial<SynthParams>,
    note: number,
  ): Promise<void>;
  noteOff(owner: string, note: number): void;
  allNotesOff(): void;
  setMasterDb(db: number): void;
  getLevels(): { peakDb: number; rmsDb: number };
  close(): Promise<void>;
}

export function createSynthSession(factory: () => AudioEngine): SynthSession {
  let engine: AudioEngine | null = null;
  let synth: Synth | null = null;
  let snapshot: SessionSnapshot = {
    status: 'off',
    owner: null,
    masterDb: -12,
    error: null,
  };
  const listeners = new Set<() => void>();
  /** Notes whose keys are down, per owner (a key can be released before audio is ready). */
  const held = new Set<string>();
  const heldKey = (owner: string, note: number) => `${owner}:${note}`;

  const getEngine = () => {
    if (!engine) {
      engine = factory();
      snapshot = { ...snapshot, masterDb: engine.masterVolumeDb };
    }
    return engine;
  };
  const set = (patch: Partial<SessionSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const l of listeners) l();
  };

  const session: SynthSession = {
    get snapshot() {
      return snapshot;
    },
    get engine() {
      return getEngine();
    },
    get synth() {
      return synth;
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async claim(owner, params) {
      const e = getEngine();
      let started: Promise<void>;
      try {
        started = e.start(); // synchronous part runs inside the gesture
      } catch (err) {
        started = Promise.reject(err);
      }
      if (snapshot.status !== 'on') set({ status: 'starting', error: null });
      try {
        await started;
      } catch (err) {
        set({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
      if (!synth) {
        synth = createSynth(e.context!, params);
        attachSynthToEngine(e, synth);
      }
      if (snapshot.owner !== owner) synth.allNotesOff();
      synth.setParams(params);
      if (snapshot.owner !== owner || snapshot.status !== 'on')
        set({ status: 'on', owner, error: null });
      return synth;
    },

    update(owner, params) {
      if (synth && snapshot.owner === owner) synth.setParams(params);
    },

    async noteOn(owner, params, note) {
      held.add(heldKey(owner, note));
      const s =
        synth && snapshot.owner === owner && snapshot.status === 'on'
          ? synth
          : await session.claim(owner, params);
      if (s && snapshot.owner === owner && held.has(heldKey(owner, note)))
        s.noteOn(note, 0.9);
    },

    noteOff(owner, note) {
      held.delete(heldKey(owner, note));
      if (synth && snapshot.owner === owner) synth.noteOff(note);
    },

    allNotesOff() {
      held.clear();
      synth?.allNotesOff();
    },

    setMasterDb(db) {
      getEngine().setMasterVolumeDb(db);
      set({ masterDb: getEngine().masterVolumeDb });
    },

    getLevels() {
      if (!engine || engine.state !== 'running')
        return { peakDb: -100, rmsDb: -100 };
      return engine.getLevels('post');
    },

    async close() {
      synth?.dispose();
      synth = null;
      if (engine) await engine.close();
      engine = null;
      set({ status: 'off', owner: null });
    },
  };
  return session;
}

let pageSession: SynthSession | null = null;

/**
 * The page-wide session, using the bundled limiter worklet. Synchronous on purpose: an await
 * before engine.start() would break the gesture rule.
 */
export function getPageSession(): SynthSession {
  return (pageSession ??= createSynthSession(() => createAudioEngine()));
}
