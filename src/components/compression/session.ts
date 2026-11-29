/**
 * One shared audio engine for every compression demo on a page, with one owner at a time.
 *
 * Pressing Play on a demo makes it the active one: whatever was playing stops, the demo's
 * stems are loaded (Song A and Song B are never mixed: the model and the engine both
 * guard this) and its compressor chain goes into the engine's processor slot. So every
 * demo gets the engine's safety limiter (−1 dBFS), master volume and loudness-matched A/B.
 * `engine.start()` is the first await inside the click handler (gesture rule).
 *
 * The chain (built by buildChain):
 *
 *   main ─┬─> compressor (input 0) ─> wet (mix) ──┬─> mainOut ─┬─> output
 *         ├─> dry delay (= lookahead) ─> dry (1−mix) ┘           └─> after tap
 *         └─> delay (= lookahead) ─> before tap
 *   key ──┬─> compressor sidechain (input 1)                     (sidechain demos only)
 *         └────────────────────────────────────────────────> output (heard, not compressed)
 *
 * Insert and parallel demos use the engine bus as `main`. Sidechain demos need the kick
 * on its own, which the engine bus cannot provide, so the chain plays its own copies of
 * the main and key stems (started on the same audio-clock time, so they are sample-aligned
 * with each other) and ignores the bus. The engine still plays the same stems on its bus,
 * which is what you hear as A (dry). B is the chain. The two paths start within one render
 * quantum (128 samples, about 3 ms) of each other; that offset is only audible during the
 * 30 ms A/B crossfade.
 */

import type { AudioEngine, MatchInfo } from '../../audio/engine';
import type { Manifest, StemInfo } from '../../audio/manifest';
import { createRemeasureScheduler } from '../../audio/remeasure';
import type {
  CompressorHandle,
  CompressorNodeOptions,
} from '../../audio/compressor-node';
import {
  type BlockLevels,
  type DemoSettings,
  type SourceChoice,
  type StemId,
  assertSameSong,
  blockLevels,
  changedParams,
  compressorParams,
} from './model';

export const START_DELAY_SEC = 0.1;
const SCOPE_SIZE = 4096;
const MIX_SMOOTH_SEC = 0.01;
/** Fade-out before the chain's own sources stop (the engine fades its stems over 15 ms). */
const STOP_FADE_SEC = 0.015;

export interface SessionDeps {
  createEngine(): AudioEngine;
  createCompressor(
    ctx: BaseAudioContext,
    options: Partial<CompressorNodeOptions>,
  ): Promise<CompressorHandle>;
  loadManifest(url: string): Promise<Manifest>;
  /** Base URL of the audio folder, ending in "/". */
  audioBase(): string;
  /** Fetches and decodes one stem file (sidechain demos play their own copies). */
  decodeFile(ctx: BaseAudioContext, url: string): Promise<AudioBuffer>;
}

export interface PlayRequest {
  id: string;
  source: SourceChoice;
  settings: DemoSettings;
}

export interface SessionSnapshot {
  /** Demo that owns the engine. */
  activeId: string | null;
  playing: boolean;
  /** Demo whose Play is in progress. */
  loadingId: string | null;
  error: string | null;
  errorId: string | null;
  bypassed: boolean;
  masterDb: number;
}

export interface LiveReadouts {
  /** Deepest gain reduction in the last worklet report, dB (<= 0). */
  grDb: number;
  /** Main-input sample peak in the last worklet report, dBFS. */
  inputPeakDb: number;
  /** Whether the sidechain key is driving detection. */
  sidechainActive: boolean;
  /** Main stem before the compressor (aligned with `after`). */
  before: BlockLevels;
  /** Main stem after the compressor and the dry/wet blend. */
  after: BlockLevels;
  match: MatchInfo;
  limiterDb: number;
}

export interface Chain {
  input: AudioNode;
  output: AudioNode;
  latencySeconds: number;
  comp: CompressorHandle;
  beforeTap: AnalyserNode;
  afterTap: AnalyserNode;
  /** True when the chain plays its own main/key sources (sidechain demos). */
  readonly ownSources: boolean;
  setMix(mix: number): void;
  startSources(when: number, loopEnd: number): void;
  /** Fades the own sources out over ~15 ms (no click), then stops them. */
  stopSources(): void;
  dispose(): void;
}

export interface ChainBuffers {
  main: AudioBuffer;
  key: AudioBuffer;
}

/** Wires a compressor into the chain drawn in the header. */
export function buildChain(
  ctx: BaseAudioContext,
  comp: CompressorHandle,
  mix: number,
  buffers?: ChainBuffers,
): Chain {
  const lat = comp.latencySeconds;
  const input = ctx.createGain();
  const output = ctx.createGain();
  const main = buffers ? ctx.createGain() : input;
  const wet = ctx.createGain();
  const dry = ctx.createGain();
  const dryDelay = ctx.createDelay(1);
  const tapDelay = ctx.createDelay(1);
  const mainOut = ctx.createGain();
  const beforeTap = ctx.createAnalyser();
  const afterTap = ctx.createAnalyser();
  beforeTap.fftSize = SCOPE_SIZE;
  afterTap.fftSize = SCOPE_SIZE;
  wet.gain.value = mix;
  dry.gain.value = 1 - mix;
  dryDelay.delayTime.value = lat;
  tapDelay.delayTime.value = lat;

  main.connect(comp.node, 0, 0);
  comp.node.connect(wet);
  wet.connect(mainOut);
  main.connect(dryDelay);
  dryDelay.connect(dry);
  dry.connect(mainOut);
  mainOut.connect(output);
  mainOut.connect(afterTap);
  main.connect(tapDelay);
  tapDelay.connect(beforeTap);

  let key: GainNode | null = null;
  if (buffers) {
    key = ctx.createGain();
    comp.connectSidechain(key);
    key.connect(output);
  }
  let sources: AudioBufferSourceNode[] = [];
  const nodes: AudioNode[] = [
    input,
    output,
    main,
    wet,
    dry,
    dryDelay,
    tapDelay,
    mainOut,
    beforeTap,
    afterTap,
    ...(key ? [key] : []),
  ];

  const chain: Chain = {
    input,
    output,
    latencySeconds: lat,
    comp,
    beforeTap,
    afterTap,
    ownSources: Boolean(buffers),
    setMix(m) {
      const t = ctx.currentTime;
      wet.gain.setTargetAtTime(m, t, MIX_SMOOTH_SEC);
      dry.gain.setTargetAtTime(1 - m, t, MIX_SMOOTH_SEC);
    },
    startSources(when, loopEnd) {
      if (!buffers || !key) return;
      chain.stopSources();
      main.gain.cancelScheduledValues(ctx.currentTime);
      key.gain.cancelScheduledValues(ctx.currentTime);
      main.gain.setValueAtTime(1, Math.max(when, ctx.currentTime));
      key.gain.setValueAtTime(1, Math.max(when, ctx.currentTime));
      const pairs: [AudioBuffer, AudioNode][] = [
        [buffers.main, main],
        [buffers.key, key],
      ];
      sources = pairs.map(([buf, dest]) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.loopStart = 0;
        src.loopEnd = loopEnd;
        src.connect(dest);
        src.start(when, 0);
        return src;
      });
    },
    stopSources() {
      const old = sources;
      sources = [];
      if (old.length === 0) return;
      const t = ctx.currentTime;
      // ramp the source gains to 0 first, then stop: a hard stop mid-waveform clicks
      for (const g of [main, key]) {
        if (!g || g === input) continue;
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(g.gain.value, t);
        g.gain.linearRampToValueAtTime(0, t + STOP_FADE_SEC);
      }
      for (const s of old) {
        try {
          s.stop(t + STOP_FADE_SEC + 0.005);
        } catch {
          // never started
        }
        s.onended = () => s.disconnect();
      }
    },
    dispose() {
      chain.stopSources();
      comp.dispose();
      for (const n of nodes) n.disconnect();
    },
  };
  return chain;
}

function messageOf(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  return /fetch|404|decode|manifest/i.test(m)
    ? `${m} (the audio loops are generated by scripts/prep-stems.mjs and are not in the repository)`
    : m;
}

export interface CompressionSession {
  subscribe(listener: () => void): () => void;
  getSnapshot(): SessionSnapshot;
  /** Play `req` (stopping any other demo), or stop it if it is already playing. */
  toggle(req: PlayRequest): Promise<void>;
  /** (Re)starts `req` from the top of the loop. Call directly from a click handler. */
  start(req: PlayRequest): Promise<void>;
  stop(id: string): void;
  /**
   * Applies new settings to the demo if it is the active one. Settings sent while that
   * demo's Play is still loading are kept and applied once the chain is installed.
   * `reset` (presets) restarts the loudness match from 0 dB instead of holding the gain.
   */
  update(
    id: string,
    settings: DemoSettings,
    opts?: { reset?: boolean },
  ): Promise<void>;
  setBypass(bypassed: boolean): void;
  setMasterDb(db: number): void;
  readouts(id: string): LiveReadouts | null;
  /** Copies of the before/after taps (main stem only), or null if `id` is not playing. */
  scope(id: string): { before: Float32Array; after: Float32Array } | null;
}

export function createCompressionSession(
  deps: SessionDeps,
): CompressionSession {
  let engine: AudioEngine | null = null;
  let manifest: Manifest | null = null;
  let chain: Chain | null = null;
  let current: PlayRequest | null = null;
  let seq = 0;
  const decoded = new Map<string, Promise<AudioBuffer>>();
  const tapBuf = new Float32Array(SCOPE_SIZE);
  let snapshot: SessionSnapshot = {
    activeId: null,
    playing: false,
    loadingId: null,
    error: null,
    errorId: null,
    bypassed: false,
    masterDb: -12,
  };
  const listeners = new Set<() => void>();
  // A parameter change alters B's loudness: re-measure the static match offset once the
  // control settles (setProcessor already resets it when the chain is rebuilt).
  const remeasure = createRemeasureScheduler(() => engine);
  /** Latest settings sent while their demo was loading (applied after install). */
  let pending: { id: string; settings: DemoSettings; reset: boolean } | null =
    null;
  // a function, so TypeScript does not narrow `pending` to null across the awaits in start()
  const takePending = () => {
    const p = pending;
    pending = null;
    return p;
  };

  function set(patch: Partial<SessionSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const l of listeners) l();
  }

  function halt() {
    engine?.stop();
    chain?.stopSources();
  }

  async function stemInfos(source: SourceChoice): Promise<StemInfo[]> {
    if (source.keyStem) assertSameSong(source.stem, source.keyStem);
    manifest ??= await deps.loadManifest(`${deps.audioBase()}manifest.json`);
    const ids: StemId[] = source.keyStem
      ? [source.stem, source.keyStem]
      : [source.stem];
    return ids.map((id) => {
      const s = manifest!.stems.find((x) => x.id === id);
      if (!s) throw new Error(`Stem "${id}" is not in the audio manifest.`);
      return s;
    });
  }

  async function ensureLoaded(eng: AudioEngine, stems: StemInfo[]) {
    const loaded = eng.loadedStems.map((s) => s.id);
    const same =
      loaded.length === stems.length &&
      stems.every((s, i) => s.id === loaded[i]);
    if (!same) await eng.loadStems(stems, deps.audioBase()); // stops the old set first
  }

  function decode(ctx: BaseAudioContext, stem: StemInfo) {
    let p = decoded.get(stem.id);
    if (!p) {
      p = deps.decodeFile(
        ctx,
        `${deps.audioBase()}${encodeURIComponent(stem.file)}`,
      );
      decoded.set(stem.id, p);
      p.catch(() => decoded.delete(stem.id));
    }
    return p;
  }

  async function makeChain(
    ctx: BaseAudioContext,
    req: PlayRequest,
    stems: StemInfo[],
  ): Promise<Chain> {
    const buffers =
      stems.length === 2
        ? {
            main: await decode(ctx, stems[0]),
            key: await decode(ctx, stems[1]),
          }
        : undefined;
    const comp = await deps.createCompressor(ctx, {
      ...compressorParams(req.settings),
      lookaheadMs: req.settings.lookaheadMs,
    });
    return buildChain(ctx, comp, req.settings.mix, buffers);
  }

  function install(eng: AudioEngine, next: Chain, req: PlayRequest) {
    remeasure.cancel();
    eng.setProcessor(next); // disposes the previous chain
    chain = next;
    current = req;
    eng.setMatchingEnabled(req.settings.matching);
  }

  function play(eng: AudioEngine) {
    eng.play();
    const ctx = eng.context;
    if (chain?.ownSources && ctx && eng.stemSet)
      chain.startSources(
        ctx.currentTime + START_DELAY_SEC,
        eng.stemSet.loopSeconds,
      );
  }

  const session: CompressionSession = {
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: () => snapshot,

    async toggle(req) {
      if (snapshot.playing && snapshot.activeId === req.id) {
        session.stop(req.id);
        return;
      }
      await session.start(req);
    },

    async start(req) {
      const my = ++seq;
      pending = null;
      set({ loadingId: req.id, error: null, errorId: null });
      try {
        const eng = (engine ??= deps.createEngine());
        // First await in the click handler: keeps the user gesture alive.
        if (eng.state !== 'running') await eng.start();
        halt();
        if (snapshot.activeId !== req.id) {
          eng.setBypass(false);
          set({ bypassed: false, activeId: req.id, playing: false });
        }
        const stems = await stemInfos(req.source);
        await ensureLoaded(eng, stems);
        const ctx = eng.context;
        if (!ctx) throw new Error('Audio engine did not start.');
        const next = await makeChain(ctx, req, stems);
        if (my !== seq) {
          next.dispose();
          return;
        }
        install(eng, next, req);
        eng.setBypass(snapshot.bypassed);
        eng.setMasterVolumeDb(snapshot.masterDb);
        play(eng);
        set({ loadingId: null, activeId: req.id, playing: true });
        const late = takePending();
        if (late && late.id === req.id)
          await session.update(req.id, late.settings, { reset: late.reset });
      } catch (err) {
        if (my !== seq) return;
        halt();
        set({
          loadingId: null,
          playing: false,
          error: messageOf(err),
          errorId: req.id,
        });
      }
    },

    stop(id) {
      if (snapshot.activeId !== id) return;
      seq++;
      halt();
      set({ playing: false, loadingId: null });
    },

    async update(id, settings, opts) {
      if (snapshot.loadingId === id) {
        pending = {
          id,
          settings,
          reset: Boolean(opts?.reset || pending?.reset),
        };
        return;
      }
      if (!current || current.id !== id || !chain || !engine) return;
      const prev = current.settings;
      const req = { ...current, settings };
      current = req;
      if (settings.lookaheadMs !== prev.lookaheadMs) {
        // Lookahead is fixed per node (it sets the latency the engine compensates).
        if (chain.ownSources) {
          if (snapshot.playing) await session.start(req);
          return;
        }
        const my = ++seq;
        const ctx = engine.context;
        if (!ctx) return;
        const stems = await stemInfos(req.source);
        const next = await makeChain(ctx, req, stems);
        if (my !== seq || current !== req) {
          next.dispose();
          return;
        }
        install(engine, next, req);
        return;
      }
      const diff = changedParams(prev, settings);
      if (Object.keys(diff).length > 0) chain.comp.setParams(diff);
      if (settings.mix !== prev.mix) chain.setMix(settings.mix);
      if (Object.keys(diff).length > 0 || settings.mix !== prev.mix) {
        // a preset is a large change: holding the old gain would leave B far too loud
        // or too quiet while it re-measures, so start again from 0 dB
        if (opts?.reset && settings.matching) {
          remeasure.cancel();
          engine.remeasure({ reset: true });
        } else remeasure.schedule();
      }
      if (settings.matching !== prev.matching)
        engine.setMatchingEnabled(settings.matching);
    },

    setBypass(b) {
      engine?.setBypass(b);
      set({ bypassed: b });
    },

    setMasterDb(db) {
      engine?.setMasterVolumeDb(db);
      set({ masterDb: db });
    },

    readouts(id) {
      if (!engine || !chain || snapshot.activeId !== id || !snapshot.playing)
        return null;
      chain.beforeTap.getFloatTimeDomainData(tapBuf);
      const before = blockLevels(tapBuf);
      chain.afterTap.getFloatTimeDomainData(tapBuf);
      const after = blockLevels(tapBuf);
      const m = chain.comp.meter;
      return {
        grDb: m.gainReductionDb,
        inputPeakDb: m.inputPeakDb,
        sidechainActive: m.sidechainActive,
        before,
        after,
        match: engine.getMatchState(),
        limiterDb: engine.limiterReductionDb,
      };
    },

    scope(id) {
      if (!chain || snapshot.activeId !== id || !snapshot.playing) return null;
      const before = new Float32Array(SCOPE_SIZE);
      const after = new Float32Array(SCOPE_SIZE);
      chain.beforeTap.getFloatTimeDomainData(before);
      chain.afterTap.getFloatTimeDomainData(after);
      return { before, after };
    },
  };
  return session;
}
