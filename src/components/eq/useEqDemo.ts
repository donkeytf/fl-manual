/**
 * State and audio wiring shared by every EQ demo: claim the page engine on a click, load the
 * stems (one song only), plug a native EQ graph into the processor slot, play, and expose the
 * A/B, loudness matching, master volume and the curve/spectrum for plotting.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { AudioEngine, MatchInfo } from '../../audio/engine';
import { combinedResponseDb, normalizeForWebAudio } from '../../audio/eq-core';
import type { EqGraph, GraphBand } from '../../audio/eq-graph';
import { createBrowserEqGraph } from '../../audio/eq-browser';
import { createRemeasureScheduler } from '../../audio/remeasure';
import { audioBase, getManifest, session } from './page-engine';
import { type StemSelection, resolveSelection } from './stem-selection';

const PLOT_RATE = 44100; // the engine's context rate, used for the curve before audio starts

export interface SpectrumFrame {
  pre: Float32Array;
  post: Float32Array;
  sampleRate: number;
  fftSize: number;
}

export interface EqDemoState {
  active: boolean;
  busy: boolean;
  playing: boolean;
  error: string | null;
  bypassed: boolean;
  match: MatchInfo | null;
  masterDb: number;
  dynamicAvailable: boolean;
  start(): Promise<void>;
  stop(): void;
  setBypass(b: boolean): void;
  setMatching(on: boolean): void;
  setMasterDb(db: number): void;
  /** Combined response (dB) of the current bands: native nodes once audio runs, eq-core before. */
  response(freqs: Float32Array, includeDynamic?: boolean): Float32Array;
  bandResponse(id: string, freqs: Float32Array): Float32Array;
  dynamicGainDb(id: string): number;
  spectrum(): SpectrumFrame | null;
  engine(): AudioEngine | null;
  levels(): { peakDb: number; rmsDb: number };
}

export function useEqDemo(opts: {
  id: string;
  selection: StemSelection;
  bands: readonly GraphBand[];
  solo?: string | null;
}): EqDemoState {
  const { id } = opts;
  const [active, setActive] = useState(session.owner === id);
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bypassed, setBypassed] = useState(false);
  const [match, setMatch] = useState<MatchInfo | null>(null);
  const [masterDb, setMasterDbState] = useState(-12);
  const [dynamicAvailable, setDynamicAvailable] = useState(true);
  const graph = useRef<EqGraph | null>(null);
  const bands = useRef(opts.bands);
  bands.current = opts.bands;
  const solo = useRef(opts.solo ?? null);
  solo.current = opts.solo ?? null;
  const selKey = `${opts.selection.song}:${opts.selection.ids.join(',')}`;
  const selection = useRef(opts.selection);
  selection.current = opts.selection;
  const buffers = useRef<{ pre: Float32Array; post: Float32Array } | null>(
    null,
  );

  useEffect(
    () =>
      session.subscribe((owner) => {
        const mine = owner === id;
        setActive(mine);
        if (!mine) {
          graph.current = null; // the engine disposed it when the slot was cleared
          setPlaying(false);
          setMatch(null);
        }
      }),
    [id],
  );

  // Band and solo changes go straight to the native nodes. They change B's loudness, so
  // the static loudness-match offset is re-measured once the control settles.
  const remeasure = useRef(
    createRemeasureScheduler(() =>
      session.owner === id && graph.current ? session.engine() : null,
    ),
  );
  useEffect(() => () => remeasure.current.cancel(), []);
  useEffect(() => {
    if (!graph.current) return;
    graph.current.setBands(opts.bands);
    remeasure.current.schedule();
  }, [opts.bands]);
  useEffect(() => {
    if (!graph.current) return;
    graph.current.setSolo(opts.solo ?? null);
    remeasure.current.schedule();
  }, [opts.solo]);

  // stem changes while running: reload (loadStems drops the old set first) and keep playing
  const firstSel = useRef(true);
  useEffect(() => {
    if (firstSel.current) {
      firstSel.current = false;
      return;
    }
    if (!active) return;
    let cancelled = false;
    (async () => {
      try {
        setBusy(true);
        const m = await getManifest();
        const stems = resolveSelection(m, selection.current);
        await session.loadStems(stems, audioBase);
        if (!cancelled && session.owner === id) {
          session.engine().play();
          setPlaying(true);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selKey]);

  // loudness-match indicator
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      if (session.owner === id) setMatch(session.engine().getMatchState());
    }, 200);
    return () => clearInterval(t);
  }, [active, id]);

  async function start() {
    setError(null);
    setBusy(true);
    try {
      const engine = await session.claim(id); // first await: keeps the user gesture
      const m = await getManifest();
      const stems = resolveSelection(m, selection.current);
      await session.loadStems(stems, audioBase);
      if (session.owner !== id || !engine.context) return;
      if (!graph.current) {
        const made = await createBrowserEqGraph(engine.context);
        if (session.owner !== id) {
          made.graph.dispose();
          return;
        }
        setDynamicAvailable(made.dynamicAvailable);
        const g = made.graph;
        g.setBands(bands.current);
        g.setSolo(solo.current);
        graph.current = g;
        engine.setProcessor({ ...g.asProcessor(), dispose: () => g.dispose() });
      }
      engine.setBypass(bypassed);
      setMasterDbState(engine.masterVolumeDb);
      engine.play();
      setPlaying(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return {
    active,
    busy,
    playing,
    error,
    bypassed,
    match,
    masterDb,
    dynamicAvailable,
    start,
    stop() {
      if (session.owner !== id) return;
      session.engine().stop();
      setPlaying(false);
    },
    setBypass(b) {
      setBypassed(b);
      if (session.owner === id) session.engine().setBypass(b);
    },
    setMatching(on) {
      if (session.owner === id) {
        session.engine().setMatchingEnabled(on);
        setMatch(session.engine().getMatchState());
      }
    },
    setMasterDb(db) {
      setMasterDbState(db);
      if (session.owner === id) session.engine().setMasterVolumeDb(db);
    },
    response(freqs, includeDynamic = false) {
      if (graph.current)
        return graph.current.responseDb(freqs, { includeDynamic });
      return Float32Array.from(
        combinedResponseDb(
          bands.current.map(normalizeForWebAudio),
          freqs,
          PLOT_RATE,
        ),
      );
    },
    bandResponse(bandId, freqs) {
      if (graph.current) return graph.current.bandResponseDb(bandId, freqs);
      const b = bands.current.find((x) => x.id === bandId);
      return Float32Array.from(
        combinedResponseDb(
          b ? [normalizeForWebAudio(b)] : [],
          freqs,
          PLOT_RATE,
        ),
      );
    },
    dynamicGainDb(bandId) {
      return graph.current?.dynamicGainDb(bandId) ?? 0;
    },
    spectrum() {
      const g = graph.current;
      if (!g || session.owner !== id) return null;
      const n = g.postAnalyser.frequencyBinCount;
      if (!buffers.current || buffers.current.post.length !== n) {
        buffers.current = {
          pre: new Float32Array(n),
          post: new Float32Array(n),
        };
      }
      const b = buffers.current;
      g.preAnalyser.getFloatFrequencyData(b.pre as Float32Array<ArrayBuffer>);
      g.postAnalyser.getFloatFrequencyData(b.post as Float32Array<ArrayBuffer>);
      return {
        pre: b.pre,
        post: b.post,
        sampleRate: g.postAnalyser.context.sampleRate,
        fftSize: g.postAnalyser.fftSize,
      };
    },
    engine() {
      return session.owner === id ? session.engine() : null;
    },
    levels() {
      if (session.owner !== id) return { peakDb: -Infinity, rmsDb: -Infinity };
      return session.engine().getLevels('post');
    },
  };
}
