/**
 * Framework-agnostic Web Audio engine for the handbook demos. See README.md for the API.
 *
 * Signal graph (built once in start()):
 *
 *   stems -> stemGain[i] -> transport -> bus ─┬─> dryDelay -> dryFader ──────────────┐
 *                                            ├─> procIn -> [processor] -> procOut ─┐ │
 *                                            │        procOut -> matchGain -> wetFader ┤
 *                                            │                                        v
 *                 (K-weighted RMS taps)      │                                      abSum
 *                 bus -> dry analysis        │                       abSum -> pre meter tap
 *                 procOut -> wet analysis    │      abSum -> LIMITER (worklet) -> master -> destination
 *                                                               limiter -> post meter tap
 *
 * The limiter is the only node feeding the master gain, and the master gain is the only
 * node feeding the destination. Master volume is capped at 0 dB, so the -1 dBFS ceiling
 * holds at the output.
 */

import { dbToGain, gainToDb } from './db';
import {
  type MatchOptions,
  type MatchState,
  initialMatchState,
  matchStep,
  meanSquare,
  remeasureState,
} from './loudness';
import { type StemInfo, type StemSetInfo, validateStemSet } from './manifest';
import { effectiveStemGains } from './mix';
import { LIMITER_PROCESSOR_NAME, SAFETY_CEILING_DB } from './limiter-core';
import {
  InsecureContextError,
  ensureSecurePage,
  ensureWorkletSupport,
} from './worklet-support';

export { LIMITER_PROCESSOR_NAME, InsecureContextError };
const LEVEL_FLOOR_DB = -100;

/** Thrown by start() when it is not called from a user gesture (click, key press, tap). */
export class GestureRequiredError extends Error {
  constructor() {
    super(
      'Audio can only start from a user gesture: call engine.start() inside a click or key handler.',
    );
    this.name = 'GestureRequiredError';
  }
}

/** Anything pluggable into the processor slot: native nodes or an AudioWorkletNode chain. */
export interface AudioProcessor {
  input: AudioNode;
  output: AudioNode;
  /** Processing latency; the dry path is delayed by the same amount so A/B stays aligned. */
  latencySeconds?: number;
  /** Called when the processor is replaced or the engine closes. */
  dispose?: () => void;
}

export interface Levels {
  peakDb: number;
  rmsDb: number;
}

export interface RemeasureOptions {
  /** Ramp the match gain to 0 dB first instead of holding it (after large changes). */
  reset?: boolean;
}

export interface MatchInfo {
  enabled: boolean;
  /** True once the static match gain is applied (and not clamped at +/-24 dB). */
  matched: boolean;
  /** True while integrating after a reset or remeasure() (the held gain is not final). */
  measuring: boolean;
  /** Static gain held on the processed path, dB. */
  gainDb: number;
  /** Integrated estimate of the matching gain, or null while measuring. */
  targetDb: number | null;
}

export interface StemControlState {
  id: string;
  gainDb: number;
  muted: boolean;
  solo: boolean;
}

export type EngineState = 'idle' | 'starting' | 'running' | 'closed';

export interface EngineOptions {
  /** URL of the bundled limiter worklet module (index.ts supplies the default). */
  limiterModuleUrl: string | URL;
  /** AudioContext rate. Default 44100, the stems' rate, so decoding does not resample. */
  sampleRate?: number;
  /** Initial master volume, dB (max 0). Default -12. */
  masterVolumeDb?: number;
  /** Distance between "now" and the synced start of all stems, s. Default 0.1. */
  startDelaySec?: number;
  /** A/B crossfade length, s. Default 0.03. */
  crossfadeSec?: number;
  matchOptions?: Partial<MatchOptions>;
  /** Loudness-match controller period, ms. Default 50. */
  matchIntervalMs?: number;
  limiter?: { lookaheadMs?: number; releaseMs?: number };
  // dependency injection (tests, unusual hosts)
  AudioContextCtor?: typeof AudioContext;
  AudioWorkletNodeCtor?: typeof AudioWorkletNode;
  hasUserActivation?: () => boolean;
  fetch?: typeof fetch;
}

interface StemChannel {
  info: StemInfo;
  buffer: AudioBuffer;
  gain: GainNode;
  gainDb: number;
  muted: boolean;
  solo: boolean;
}

interface MeterTap {
  analysers: AnalyserNode[];
  buf: Float32Array<ArrayBuffer>;
}

interface Graph {
  transport: GainNode;
  bus: GainNode;
  dryDelay: DelayNode;
  dryFader: GainNode;
  procIn: GainNode;
  procOut: GainNode;
  matchGain: GainNode;
  wetFader: GainNode;
  limiter: AudioWorkletNode;
  master: GainNode;
  dryAnalysis: MeterTap;
  wetAnalysis: MeterTap;
  pre: MeterTap;
  post: MeterTap;
}

function defaultUserActivation(): boolean {
  const nav = globalThis.navigator as
    (Navigator & { userActivation?: { isActive: boolean } }) | undefined;
  // Browsers without the User Activation API: allow, the autoplay policy still applies.
  return nav?.userActivation ? nav.userActivation.isActive : true;
}

function joinUrl(base: string, file: string): string {
  return (base.endsWith('/') ? base : `${base}/`) + encodeURIComponent(file);
}

export interface AudioEngine {
  readonly state: EngineState;
  readonly context: AudioContext | null;
  readonly isPlaying: boolean;
  /**
   * AudioContext time (s) at which the playing stems started (bar 1, beat 1 of the loop), or null
   * when stopped. Tempo-synced processors (the glitch stages) derive their bar grid from it.
   */
  readonly transportStartTime: number | null;
  /**
   * Calls `listener` with the new transportStartTime whenever it changes: on play(), and with
   * null on stop(), on the natural end of a non-looping loop, and on close(). Returns unsubscribe.
   */
  onTransportChange(listener: (startTime: number | null) => void): () => void;
  readonly loop: boolean;
  readonly bypassed: boolean;
  readonly masterVolumeDb: number;
  readonly loadedStems: readonly StemInfo[];
  readonly stemSet: StemSetInfo | null;
  readonly stemStates: readonly StemControlState[];
  /** Latest limiter gain reduction from the worklet, dB (0 = none). */
  readonly limiterReductionDb: number;
  start(): Promise<void>;
  loadStems(stems: readonly StemInfo[], baseUrl: string): Promise<void>;
  play(): void;
  stop(): void;
  setLoop(loop: boolean): void;
  setStemGainDb(id: string, db: number): void;
  setStemMute(id: string, muted: boolean): void;
  setStemSolo(id: string, solo: boolean): void;
  setProcessor(processor: AudioProcessor | null): void;
  setBypass(bypassed: boolean): void;
  setMatchingEnabled(enabled: boolean): void;
  /**
   * Restarts the loudness measurement. By default the current match gain is held until
   * the new estimate is ready: call it (debounced) after a knob drag, where the loudness
   * changes a little. With `{ reset: true }` the gain is ramped back to 0 dB over the
   * crossfade time (cancelling any glide in flight) before measuring afresh: use it after
   * large changes (a preset, a mode switch, a new source), where the old gain would make
   * B much too loud or too quiet for the 3 s measurement.
   */
  remeasure(options?: RemeasureOptions): void;
  getMatchState(): MatchInfo;
  setMasterVolumeDb(db: number): void;
  getLevels(point: 'pre' | 'post'): Levels;
  close(): Promise<void>;
}

export function createAudioEngine(options: EngineOptions): AudioEngine {
  const opts = {
    sampleRate: 44100,
    masterVolumeDb: -12,
    startDelaySec: 0.1,
    crossfadeSec: 0.03,
    matchIntervalMs: 50,
    hasUserActivation: defaultUserActivation,
    ...options,
  };

  let state: EngineState = 'idle';
  // close() can flip `state` across an await; reading through a function stops TS
  // from keeping the stale narrowed literal type from the preceding assignment.
  const isClosed = (): boolean => state === 'closed';
  let ctx: AudioContext | null = null;
  let graph: Graph | null = null;
  let channels: StemChannel[] = [];
  let stemSet: StemSetInfo | null = null;
  let sources: AudioBufferSourceNode[] = [];
  let playing = false;
  let playStartTime: number | null = null;
  const transportListeners = new Set<(startTime: number | null) => void>();
  function setPlayStart(t: number | null) {
    if (t === playStartTime) return;
    playStartTime = t;
    for (const l of [...transportListeners]) {
      try {
        l(t);
      } catch (err) {
        // a failing listener must not break play/stop/close
        console.error('transport listener failed', err);
      }
    }
  }
  let loop = true;
  let bypassed = false;
  let masterDb = Number.isFinite(opts.masterVolumeDb)
    ? Math.min(0, opts.masterVolumeDb)
    : -12;
  let processor: AudioProcessor | null = null;
  let matchEnabled = true;
  let match: MatchState = initialMatchState();
  let lastTick = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let loadToken = 0;
  let limiterReductionDb = 0;
  let startPromise: Promise<void> | null = null;

  function requireStarted(): { c: AudioContext; g: Graph } {
    if (!ctx || !graph || state !== 'running') {
      throw new Error(
        'Audio engine not started: call engine.start() from a user gesture first.',
      );
    }
    return { c: ctx, g: graph };
  }

  function smooth(
    param: AudioParam,
    value: number,
    c: AudioContext,
    tau = 0.015,
  ) {
    param.setTargetAtTime(value, c.currentTime, tau);
  }

  function rampTo(
    param: AudioParam,
    value: number,
    c: AudioContext,
    seconds: number,
  ) {
    const now = c.currentTime;
    const p = param as AudioParam & {
      cancelAndHoldAtTime?: (t: number) => AudioParam;
    };
    if (typeof p.cancelAndHoldAtTime === 'function') p.cancelAndHoldAtTime(now);
    else {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
    }
    param.linearRampToValueAtTime(value, now + seconds);
  }

  function makeTap(
    c: AudioContext,
    source: AudioNode,
    channelCount: number,
    fftSize: number,
  ): MeterTap {
    const analysers: AnalyserNode[] = [];
    if (channelCount === 1) {
      const a = c.createAnalyser();
      a.fftSize = fftSize;
      source.connect(a);
      analysers.push(a);
    } else {
      const split = c.createChannelSplitter(channelCount);
      source.connect(split);
      for (let ch = 0; ch < channelCount; ch++) {
        const a = c.createAnalyser();
        a.fftSize = fftSize;
        split.connect(a, ch);
        analysers.push(a);
      }
    }
    return { analysers, buf: new Float32Array(fftSize) };
  }

  /** Rough K-weighting (BS.1770 shape, not coefficient-exact): HPF 38 Hz + high shelf +4 dB. */
  function kWeightedTap(c: AudioContext, source: AudioNode): MeterTap {
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 38;
    hp.Q.value = 0.5;
    const shelf = c.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 1681;
    shelf.gain.value = 4;
    source.connect(hp);
    hp.connect(shelf);
    // the analyser down-mixes to mono, which is fine for a relative loudness comparison
    return makeTap(c, shelf, 1, 2048);
  }

  function readTap(tap: MeterTap): { peak: number; ms: number } {
    let peak = 0;
    let ms = 0;
    for (const a of tap.analysers) {
      a.getFloatTimeDomainData(tap.buf);
      for (const v of tap.buf) {
        const abs = Math.abs(v);
        if (abs > peak) peak = abs;
      }
      ms += meanSquare(tap.buf);
    }
    return { peak, ms: ms / tap.analysers.length };
  }

  function buildGraph(c: AudioContext): Graph {
    const gain = (value: number) => {
      const g = c.createGain();
      g.gain.value = value;
      return g;
    };
    const transport = gain(0);
    const bus = gain(1);
    const dryDelay = c.createDelay(1);
    const dryFader = gain(bypassed ? 1 : 0);
    const procIn = gain(1);
    const procOut = gain(1);
    const matchGain = gain(1);
    const wetFader = gain(bypassed ? 0 : 1);
    const abSum = gain(1);
    const Worklet = opts.AudioWorkletNodeCtor ?? AudioWorkletNode;
    const limiter = new Worklet(c, LIMITER_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { ceilingDb: SAFETY_CEILING_DB, ...opts.limiter },
    });
    limiter.port.onmessage = (e: MessageEvent) => {
      const v = (e.data as { gainReductionDb?: unknown } | null)
        ?.gainReductionDb;
      if (typeof v === 'number') limiterReductionDb = v;
    };
    const master = gain(dbToGain(masterDb));

    transport.connect(bus);
    bus.connect(dryDelay);
    dryDelay.connect(dryFader);
    dryFader.connect(abSum);
    bus.connect(procIn);
    procIn.connect(procOut); // empty processor slot = passthrough
    procOut.connect(matchGain);
    matchGain.connect(wetFader);
    wetFader.connect(abSum);
    abSum.connect(limiter);
    limiter.connect(master);
    master.connect(c.destination);

    return {
      transport,
      bus,
      dryDelay,
      dryFader,
      procIn,
      procOut,
      matchGain,
      wetFader,
      limiter,
      master,
      dryAnalysis: kWeightedTap(c, bus),
      wetAnalysis: kWeightedTap(c, procOut),
      pre: makeTap(c, abSum, 2, 2048),
      post: makeTap(c, limiter, 2, 2048),
    };
  }

  function tick() {
    if (!ctx || !graph || state !== 'running') return;
    const now = ctx.currentTime;
    const dt = lastTick > 0 ? now - lastTick : opts.matchIntervalMs / 1000;
    lastTick = now;
    if (!(dt > 0)) return; // audio clock not advancing (suspended)
    const dry = readTap(graph.dryAnalysis).ms;
    const wet = readTap(graph.wetAnalysis).ms;
    match = matchStep(match, dry, wet, dt, matchEnabled, opts.matchOptions);
    // The gain only changes once per (re)measure, plus rare slow drift corrections; the
    // linear ramp is sample-accurate, so there is no zipper noise.
    if (match.rampSec > 0)
      rampTo(graph.matchGain.gain, dbToGain(match.gainDb), ctx, match.rampSec);
  }

  function applyStemGains() {
    if (!ctx) return;
    const gains = effectiveStemGains(channels);
    channels.forEach((ch, i) =>
      smooth(ch.gain.gain, gains[i], ctx as AudioContext),
    );
  }

  function findChannel(id: string): StemChannel {
    const ch = channels.find((c) => c.info.id === id);
    if (!ch) throw new Error(`No loaded stem with id "${id}".`);
    return ch;
  }

  function stopSources(c: AudioContext, g: Graph) {
    const now = c.currentTime;
    rampTo(g.transport.gain, 0, c, 0.015);
    for (const s of sources) {
      s.onended = null;
      s.stop(now + 0.02);
    }
    sources = [];
    playing = false;
    setPlayStart(null);
  }

  const engine: AudioEngine = {
    get state() {
      return state;
    },
    get context() {
      return ctx;
    },
    get isPlaying() {
      return playing;
    },
    get transportStartTime() {
      return playing ? playStartTime : null;
    },
    onTransportChange(listener) {
      transportListeners.add(listener);
      return () => {
        transportListeners.delete(listener);
      };
    },
    get loop() {
      return loop;
    },
    get bypassed() {
      return bypassed;
    },
    get masterVolumeDb() {
      return masterDb;
    },
    get loadedStems() {
      return channels.map((c) => c.info);
    },
    get stemSet() {
      return stemSet;
    },
    get stemStates() {
      return channels.map((c) => ({
        id: c.info.id,
        gainDb: c.gainDb,
        muted: c.muted,
        solo: c.solo,
      }));
    },
    get limiterReductionDb() {
      return limiterReductionDb;
    },

    async start() {
      if (state === 'closed')
        throw new Error('Audio engine is closed; create a new one.');
      if (startPromise) {
        await startPromise;
        if (ctx && ctx.state !== 'running') await ctx.resume();
        return;
      }
      // Everything up to the first await runs synchronously inside the gesture handler.
      if (!opts.hasUserActivation()) throw new GestureRequiredError();
      // An insecure page (http:// on a LAN IP) has no audioWorklet at all: fail with an
      // actionable message before creating a context.
      ensureSecurePage();
      const Ctor = opts.AudioContextCtor ?? AudioContext;
      const c = new Ctor({
        sampleRate: opts.sampleRate,
        latencyHint: 'interactive',
      });
      ctx = c;
      state = 'starting';
      const resumed = c.resume();
      resumed.catch(() => undefined); // surfaced via `await resumed` below; never unhandled
      const attempt = (startPromise = (async () => {
        try {
          ensureWorkletSupport(c); // before any graph node is created
          // The limiter must exist before anything can reach the speakers.
          await c.audioWorklet.addModule(String(opts.limiterModuleUrl));
          await resumed;
          if (isClosed())
            throw new Error('Audio engine was closed while starting.');
          graph = buildGraph(c);
          state = 'running';
          lastTick = 0;
          timer = setInterval(tick, opts.matchIntervalMs);
        } catch (err) {
          if (!isClosed()) {
            state = 'idle';
            ctx = null;
            graph = null;
          }
          await c.close().catch(() => undefined);
          throw err;
        }
      })());
      try {
        await attempt;
      } catch (err) {
        // Cleared here (not inside the async body) so a synchronous throw cannot leave a stale promise.
        if (startPromise === attempt) startPromise = null;
        throw err;
      }
    },

    async loadStems(stems, baseUrl) {
      const { c, g } = requireStarted();
      const info = validateStemSet(stems); // throws before anything is fetched
      const token = ++loadToken;
      // drop the old set first so two songs can never overlap
      if (playing) stopSources(c, g);
      for (const ch of channels) ch.gain.disconnect();
      channels = [];
      stemSet = null;

      const fetchFn = opts.fetch ?? fetch;
      const buffers = await Promise.all(
        stems.map(async (s) => {
          const url = joinUrl(baseUrl, s.file);
          const res = await fetchFn(url);
          if (!res.ok)
            throw new Error(`Could not load stem ${url}: HTTP ${res.status}`);
          const buffer = await c.decodeAudioData(await res.arrayBuffer());
          if (buffer.length < s.lengthSamples) {
            throw new Error(
              `Stem "${s.id}" decoded to ${buffer.length} samples, shorter than its ${s.lengthSamples}-sample loop.`,
            );
          }
          return buffer;
        }),
      );
      if (token !== loadToken || state !== 'running') return; // a newer load (or close) won

      channels = stems.map((s, i) => {
        const gain = c.createGain();
        gain.gain.value = 1;
        gain.connect(g.transport);
        return {
          info: s,
          buffer: buffers[i],
          gain,
          gainDb: 0,
          muted: false,
          solo: false,
        };
      });
      stemSet = info;
      // New material: the processor's loudness change depends on it, so re-measure.
      match = remeasureState(match);
    },

    play() {
      const { c, g } = requireStarted();
      if (!stemSet || channels.length === 0)
        throw new Error('No stems loaded: call loadStems() first.');
      if (playing) return;
      validateStemSet(channels.map((ch) => ch.info)); // belt and braces: never mix songs
      const when = c.currentTime + opts.startDelaySec;
      const loopEnd = stemSet.loopSeconds;
      const started: AudioBufferSourceNode[] = [];
      for (const ch of channels) {
        const src = c.createBufferSource();
        src.buffer = ch.buffer;
        src.loop = loop;
        src.loopStart = 0;
        src.loopEnd = loopEnd;
        src.connect(ch.gain);
        started.push(src);
      }
      let remaining = started.length;
      for (const src of started) {
        src.onended = () => {
          remaining--;
          if (remaining === 0 && sources === started) {
            sources = [];
            playing = false;
            setPlayStart(null);
          }
        };
        src.start(when, 0);
      }
      const t = g.transport.gain;
      t.cancelScheduledValues(c.currentTime);
      t.setValueAtTime(0, c.currentTime);
      t.setValueAtTime(1, when);
      sources = started;
      playing = true;
      setPlayStart(when);
    },

    stop() {
      if (!ctx || !graph || !playing) return;
      stopSources(ctx, graph);
    },

    setLoop(value) {
      loop = value;
      for (const s of sources) s.loop = value;
    },

    setStemGainDb(id, db) {
      findChannel(id).gainDb = Math.max(-60, Math.min(12, db));
      applyStemGains();
    },

    setStemMute(id, muted) {
      findChannel(id).muted = muted;
      applyStemGains();
    },

    setStemSolo(id, solo) {
      findChannel(id).solo = solo;
      applyStemGains();
    },

    setProcessor(next) {
      const { c, g } = requireStarted();
      g.procIn.disconnect();
      if (processor) {
        processor.output.disconnect(g.procOut);
        processor.dispose?.();
      }
      processor = next;
      if (next) {
        g.procIn.connect(next.input);
        next.output.connect(g.procOut);
      } else {
        g.procIn.connect(g.procOut);
      }
      g.dryDelay.delayTime.setValueAtTime(
        Math.min(1, Math.max(0, next?.latencySeconds ?? 0)),
        c.currentTime,
      );
      // The wet path changed: the old processor's gain (up to +24 dB) must not carry over.
      // Reset to 0 dB, ramp over the crossfade time, and restart the measurement window.
      match = initialMatchState();
      rampTo(g.matchGain.gain, 1, c, opts.crossfadeSec);
    },

    setBypass(value) {
      bypassed = value;
      if (!ctx || !graph) return;
      rampTo(graph.dryFader.gain, value ? 1 : 0, ctx, opts.crossfadeSec);
      rampTo(graph.wetFader.gain, value ? 0 : 1, ctx, opts.crossfadeSec);
    },

    setMatchingEnabled(enabled) {
      const wasEnabled = matchEnabled;
      matchEnabled = enabled;
      if (!enabled) {
        match = { ...match, gainDb: 0, matched: false, rampSec: 0 };
        // rampTo cancels any glide or nudge still in flight; a plain setTargetAtTime would
        // let that ramp finish at the old matched gain (up to +/-24 dB) with matching off.
        if (ctx && graph)
          rampTo(graph.matchGain.gain, 1, ctx, opts.crossfadeSec);
      } else if (!wasEnabled) {
        // re-enabled: start from 0 dB with a fresh measurement window
        match = initialMatchState();
        if (ctx && graph)
          rampTo(graph.matchGain.gain, 1, ctx, opts.crossfadeSec);
      }
    },

    remeasure(options) {
      if (!options?.reset) {
        match = remeasureState(match);
        return;
      }
      match = initialMatchState();
      if (ctx && graph) rampTo(graph.matchGain.gain, 1, ctx, opts.crossfadeSec);
    },

    getMatchState() {
      return {
        enabled: matchEnabled,
        matched: matchEnabled && match.matched,
        measuring: matchEnabled && match.phase === 'measuring',
        gainDb: match.gainDb,
        targetDb: match.targetDb,
      };
    },

    setMasterVolumeDb(db) {
      masterDb = Number.isNaN(db) ? masterDb : Math.min(0, db);
      if (ctx && graph) smooth(graph.master.gain, dbToGain(masterDb), ctx);
    },

    getLevels(point) {
      if (!graph) return { peakDb: LEVEL_FLOOR_DB, rmsDb: LEVEL_FLOOR_DB };
      const { peak, ms } = readTap(point === 'pre' ? graph.pre : graph.post);
      return {
        peakDb: Math.max(LEVEL_FLOOR_DB, gainToDb(peak)),
        rmsDb: Math.max(LEVEL_FLOOR_DB, gainToDb(Math.sqrt(ms))),
      };
    },

    async close() {
      if (state === 'closed') return;
      if (timer !== null) clearInterval(timer);
      timer = null;
      const c = ctx;
      if (c && graph && playing) stopSources(c, graph);
      processor?.dispose?.();
      processor = null;
      state = 'closed';
      ctx = null;
      graph = null;
      channels = [];
      if (c) await c.close().catch(() => undefined);
    },
  };

  return engine;
}
