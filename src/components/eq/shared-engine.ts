/**
 * One audio engine per page, shared by every EQ demo on it. Only one demo owns it at a time:
 * claiming it stops whatever was playing and resets the A/B, loudness matching and processor
 * slot. Because every demo goes through the same engine (whose loadStems() drops the old set
 * first), two songs can never play at once, and every demo gets the safety limiter and the
 * master volume.
 */

import type { AudioEngine } from '../../audio/engine';
import type { StemInfo } from '../../audio/manifest';

export type OwnerListener = (owner: string | null) => void;

export interface EngineSession {
  readonly owner: string | null;
  /** The engine, created on first use (creating it touches no Web Audio API). */
  engine(): AudioEngine;
  /**
   * Starts the engine and hands it to `owner`. Call it as the FIRST await inside a click
   * handler: engine.start() runs synchronously before claim() yields (gesture rule).
   */
  claim(owner: string): Promise<AudioEngine>;
  /** Stops playback if `owner` still holds the engine. */
  release(owner: string): void;
  /** Loads stems, or keeps the loaded set (resetting its mix) if it is the same. */
  loadStems(stems: readonly StemInfo[], baseUrl: string): Promise<void>;
  subscribe(fn: OwnerListener): () => void;
}

export function createEngineSession(factory: () => AudioEngine): EngineSession {
  let eng: AudioEngine | null = null;
  let owner: string | null = null;
  const listeners = new Set<OwnerListener>();
  const get = () => (eng ??= factory());
  const notify = () => listeners.forEach((fn) => fn(owner));

  return {
    get owner() {
      return owner;
    },
    engine: get,

    async claim(next) {
      const e = get();
      const started = e.start(); // synchronous part runs inside the gesture
      await started;
      if (owner !== next) {
        e.stop();
        e.setProcessor(null);
        e.setBypass(false);
        e.setMatchingEnabled(true);
        owner = next;
        notify();
      }
      return e;
    },

    release(who) {
      if (owner !== who || !eng) return;
      eng.stop();
      owner = null;
      notify();
    },

    async loadStems(stems, baseUrl) {
      const e = get();
      const loaded = e.loadedStems.map((s) => s.id);
      const same =
        loaded.length === stems.length &&
        stems.every((s, i) => s.id === loaded[i]);
      if (!same) {
        await e.loadStems(stems, baseUrl);
        return;
      }
      for (const s of stems) {
        e.setStemGainDb(s.id, 0);
        e.setStemMute(s.id, false);
        e.setStemSolo(s.id, false);
      }
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
