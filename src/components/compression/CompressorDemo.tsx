/**
 * One live compression demo (a Preact island, used with client:visible).
 *
 *   <CompressorDemo client:visible demo="threshold" />
 *
 * `demo` picks the configuration in demos.ts: default stem, the controls this section
 * reveals, the visuals and the presets. `stem`, `keyStem`, `initial`, `presets`, `controls`
 * and `visuals` override it (task 3.2 uses them to refine stems and "break it" presets).
 * Every demo on the page shares one engine (shared-session.ts); only one plays at a time.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { GainReductionMeter } from '../ui/GainReductionMeter';
import { Knob } from '../ui/Knob';
import { LevelMeter } from '../ui/LevelMeter';
import { AudioError } from '../ui/AudioError';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { MATCH_BADGE_SIZERS, matchBadge } from '../ui/match-badge';
import { TransferCurve } from '../ui/TransferCurve';
import { WaveformScope } from '../ui/WaveformScope';
import { DEMO_CONFIGS, type DemoId, type VisualKey } from './demos';
import {
  CONTROL_ORDER,
  type CompressionPreset,
  type ControlKey,
  DEFAULT_SETTINGS,
  type DemoSettings,
  NUMERIC_CONTROLS,
  type NumericControlKey,
  type SourceChoice,
  type StemId,
  applySettings,
  controlValue,
  describeSettings,
  formatMs,
  formatRatio,
  isNumericControl,
  parseSourceId,
  sourceId,
  sourceLabel,
  staticOutputDb,
} from './model';
import {
  type HistoryPoint,
  DetectorPlot,
  EnvelopePlot,
  LevelHistory,
} from './plots';
import type {
  CompressionSession,
  LiveReadouts,
  SessionSnapshot,
} from './session';
import { getCompressionSession } from './shared-session';
import './compression.css';

export interface CompressorDemoProps {
  demo: DemoId;
  stem?: StemId;
  keyStem?: StemId;
  initial?: Partial<DemoSettings>;
  presets?: CompressionPreset[];
  controls?: ControlKey[];
  visuals?: VisualKey[];
  /** Dependency injection for tests. */
  session?: CompressionSession;
}

const HISTORY_POINTS = 120; // 6 s at one point per 50 ms
const HISTORY_STEP_MS = 50;
const SCOPE_STEP_MS = 66;
const LOOKAHEAD_DEBOUNCE_MS = 200;
const EMPTY = new Float32Array(0);
const PLAY_SIZERS = ['Loading…', 'Stop', 'Play'] as const;
const AB_SIZERS = ['Hearing: A (original)', 'Hearing: B (compressed)'] as const;

function useSessionSnapshot(session: CompressionSession): SessionSnapshot {
  const [snap, setSnap] = useState(session.getSnapshot());
  useEffect(() => {
    setSnap(session.getSnapshot());
    return session.subscribe(() => setSnap(session.getSnapshot()));
  }, [session]);
  return snap;
}

function numericFormat(
  k: NumericControlKey,
): ((v: number) => string) | undefined {
  if (k === 'ratio') return formatRatio;
  if (NUMERIC_CONTROLS[k].unit === 'ms') return formatMs;
  return undefined;
}

function listenLine(p: CompressionPreset): JSX.Element {
  return (
    <>
      <strong>
        {p.kind === 'break-it' ? "What you'll hear:" : 'Listen for:'}
      </strong>{' '}
      {p.listenFor}
    </>
  );
}

export function CompressorDemo(props: CompressorDemoProps): JSX.Element {
  const config = DEMO_CONFIGS[props.demo];
  if (!config) throw new Error(`Unknown compression demo "${props.demo}".`);
  const session = useMemo(
    () => props.session ?? getCompressionSession(),
    [props.session],
  );
  const id = props.demo;
  const controls = props.controls ?? config.controls;
  const visuals = props.visuals ?? config.visuals;
  const presets = props.presets ?? config.presets;

  const [settings, setSettings] = useState<DemoSettings>(() =>
    applySettings(
      applySettings({ ...DEFAULT_SETTINGS }, config.initial),
      props.initial ?? {},
    ),
  );
  const [source, setSource] = useState<SourceChoice>(() => {
    const stem = props.stem ?? config.stem;
    const keyStem = props.keyStem ?? config.keyStem;
    return parseSourceId(sourceId(keyStem ? { stem, keyStem } : { stem }));
  });
  const [presetId, setPresetId] = useState<string | null>(null);
  // The last preset picked: its "Listen for" note stays (dimmed) after a control moves, so
  // the note does not vanish and shift everything below it.
  const [lastPresetId, setLastPresetId] = useState<string | null>(null);
  const snap = useSessionSnapshot(session);
  const mine = snap.activeId === id;
  const playing = mine && snap.playing;
  const loading = snap.loadingId === id;

  const [live, setLive] = useState<LiveReadouts | null>(null);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [scope, setScope] = useState<{
    before: Float32Array;
    after: Float32Array;
  }>({
    before: EMPTY,
    after: EMPTY,
  });

  // Live readouts: only the playing demo polls.
  useEffect(() => {
    if (!playing) {
      setLive(null);
      return;
    }
    let raf = 0;
    let lastHist = 0;
    let lastScope = 0;
    const tick = (now: number) => {
      const r = session.readouts(id);
      setLive(r);
      if (
        r &&
        visuals.includes('history') &&
        now - lastHist >= HISTORY_STEP_MS
      ) {
        lastHist = now;
        setHistory((h) =>
          [...h, { inDb: r.before.peakDb, outDb: r.after.peakDb }].slice(
            -HISTORY_POINTS,
          ),
        );
      }
      if (visuals.includes('scope') && now - lastScope >= SCOPE_STEP_MS) {
        lastScope = now;
        const s = session.scope(id);
        if (s) setScope(s);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, session, id, visuals.join(',')]);

  // Lookahead rebuilds the node, so it is debounced; everything else applies at once.
  const lookTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (lookTimer.current) clearTimeout(lookTimer.current);
    },
    [],
  );

  const apply = (
    patch: Partial<DemoSettings>,
    fromPreset: string | null = null,
  ) => {
    const next = applySettings(settings, patch);
    setSettings(next);
    setPresetId(fromPreset);
    if (next.lookaheadMs !== settings.lookaheadMs && fromPreset === null) {
      if (lookTimer.current) clearTimeout(lookTimer.current);
      lookTimer.current = setTimeout(
        () => void session.update(id, next),
        LOOKAHEAD_DEBOUNCE_MS,
      );
    } else {
      void session.update(id, next);
    }
  };

  const changeSource = (next: SourceChoice) => {
    setSource(next);
    setHistory([]);
    if (playing) void session.start({ id, source: next, settings });
  };

  const choosePreset = (p: CompressionPreset) => {
    const next = applySettings(settings, p.settings);
    setSettings(next);
    setPresetId(p.id);
    setLastPresetId(p.id);
    if (p.stem && p.stem !== source.stem) {
      const src: SourceChoice = { stem: p.stem };
      setSource(src);
      setHistory([]);
      if (playing) void session.start({ id, source: src, settings: next });
      return;
    }
    void session.update(id, next, { reset: true });
  };

  const sourceOptions = config.sources ?? [sourceId(source)];
  const currentSourceId = sourceId(source);
  const hasKey = Boolean(source.keyStem);
  const visibleControls = CONTROL_ORDER.filter((k) => controls.includes(k));
  const fixedLine = describeSettings(settings, controls);
  const shownPreset = presets.find((p) => p.id === lastPresetId);
  const listenPresets = presets.filter((p) => p.listenFor);
  const showDot =
    playing && live !== null && !live.sidechainActive && live.inputPeakDb > -60;

  const renderControl = (k: ControlKey): JSX.Element | null => {
    if (isNumericControl(k)) {
      const spec = NUMERIC_CONTROLS[k];
      const Widget = spec.widget === 'knob' ? Knob : Slider;
      const def = applySettings({ ...DEFAULT_SETTINGS }, config.initial);
      return (
        <Widget
          key={k}
          label={spec.label}
          value={controlValue(settings, k)}
          onChange={(v) => apply({ [k]: v })}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          scale={spec.scale}
          unit={spec.unit}
          decimals={spec.decimals}
          format={numericFormat(k)}
          defaultValue={controlValue(def, k)}
          disabled={k === 'rmsMs' && settings.detection !== 'rms'}
        />
      );
    }
    if (k === 'detection')
      return (
        <fieldset key={k} class="cmp-choice">
          <legend>Detection</legend>
          {(['peak', 'rms'] as const).map((d) => (
            <label key={d}>
              <input
                type="radio"
                name={`${id}-detection`}
                value={d}
                checked={settings.detection === d}
                onChange={() => apply({ detection: d })}
              />{' '}
              {d === 'peak' ? 'Peak' : 'RMS'}
            </label>
          ))}
        </fieldset>
      );
    if (k === 'sidechain')
      return (
        <label key={k} class="cmp-toggle">
          <input
            type="checkbox"
            checked={hasKey && settings.sidechain}
            disabled={!hasKey}
            onChange={(e) => apply({ sidechain: e.currentTarget.checked })}
          />{' '}
          {hasKey
            ? 'Sidechain on: the kick drives the detector'
            : 'Sidechain (pick the bass with the kick key to use it)'}
        </label>
      );
    if (k === 'matching')
      return (
        <label key={k} class="cmp-toggle">
          <input
            type="checkbox"
            checked={settings.matching}
            onChange={(e) => apply({ matching: e.currentTarget.checked })}
          />{' '}
          Loudness matching
        </label>
      );
    return null;
  };

  const badge = matchBadge({
    running: playing,
    enabled: settings.matching,
    match: live?.match,
  });
  const limiting = playing && live !== null && live.limiterDb < -0.1;

  return (
    <section
      class="cmp-demo"
      aria-label={`Demo: ${config.title}`}
      data-demo={id}
    >
      <header class="cmp-head">
        <strong>{config.title}</strong>
      </header>

      {visibleControls.length > 0 && (
        <div class="cmp-controls">{visibleControls.map(renderControl)}</div>
      )}

      {presets.length > 0 && (
        <div class="cmp-presets" role="group" aria-label="Presets">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              class={
                p.kind === 'break-it' ? 'cmp-preset cmp-break' : 'cmp-preset'
              }
              aria-pressed={presetId === p.id}
              onClick={() => choosePreset(p)}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
      {listenPresets.length > 0 && (
        // Always rendered: the shown note and hidden copies of every preset's note share
        // one grid cell, so the slot is as tall as the longest note from the start and a
        // preset click never moves what is below it.
        <div class="cmp-listen-slot" data-testid="listen-slot">
          {shownPreset?.listenFor ? (
            <p class="cmp-listen" data-stale={presetId !== shownPreset.id}>
              {listenLine(shownPreset)}
            </p>
          ) : (
            <p class="cmp-listen cmp-listen-hint">
              Pick a preset: a note here says what to listen for.
            </p>
          )}
          {listenPresets.map((p) => (
            <p
              key={p.id}
              class="cmp-listen cmp-listen-sizer"
              aria-hidden="true"
            >
              {listenLine(p)}
            </p>
          ))}
        </div>
      )}

      <div class="cmp-visuals">
        {visuals.includes('curve') && (
          <TransferCurve
            label="Transfer curve"
            fn={(x) => staticOutputDb(x, settings)}
            thresholdDb={settings.thresholdDb}
            currentInDb={showDot ? live!.inputPeakDb : undefined}
            minDb={-60}
            maxDb={0}
            size={240}
          />
        )}
        {visuals.includes('meters') && (
          <>
            <LevelMeter
              label="In"
              peakDb={live?.before.peakDb ?? -Infinity}
              rmsDb={live?.before.rmsDb ?? -Infinity}
            />
            <LevelMeter
              label="Out"
              peakDb={live?.after.peakDb ?? -Infinity}
              rmsDb={live?.after.rmsDb ?? -Infinity}
            />
          </>
        )}
        {visuals.includes('gr') && (
          <GainReductionMeter
            label="Gain reduction"
            reductionDb={live?.grDb ?? 0}
          />
        )}
      </div>
      {visuals.includes('envelope') && <EnvelopePlot settings={settings} />}
      {visuals.includes('detector') && <DetectorPlot settings={settings} />}
      {visuals.includes('history') && (
        <LevelHistory
          points={history}
          seconds={(HISTORY_POINTS * HISTORY_STEP_MS) / 1000}
        />
      )}
      {visuals.includes('scope') && (
        <div class="cmp-scope">
          <WaveformScope
            before={scope.before}
            after={scope.after}
            beforeLabel="Before (main stem)"
            afterLabel="After"
          />
        </div>
      )}

      <p class="cmp-fixed">
        {visibleControls.length > 0 ? 'Fixed in this demo: ' : 'Settings: '}
        {fixedLine}.
      </p>

      <div class="cmp-player">
        <div class="cmp-row">
          <button
            type="button"
            class="cmp-play"
            disabled={loading}
            aria-pressed={playing}
            onClick={() => void session.toggle({ id, source, settings })}
          >
            <StableText
              text={loading ? 'Loading…' : playing ? 'Stop' : 'Play'}
              sizers={PLAY_SIZERS}
            />
          </button>
          {sourceOptions.length > 1 ? (
            <label>
              Sound{' '}
              <select
                value={currentSourceId}
                onChange={(e) =>
                  changeSource(parseSourceId(e.currentTarget.value))
                }
              >
                {sourceOptions.map((s) => (
                  <option key={s} value={s}>
                    {sourceLabel(parseSourceId(s))}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span class="cmp-source">{sourceLabel(source)}</span>
          )}
        </div>
        <div class="cmp-row">
          <button
            type="button"
            class="cmp-ab"
            aria-pressed={mine && snap.bypassed}
            disabled={!playing}
            onClick={() => session.setBypass(!snap.bypassed)}
          >
            <StableText
              text={mine && snap.bypassed ? AB_SIZERS[0] : AB_SIZERS[1]}
              sizers={AB_SIZERS}
            />
          </button>
          <span
            class="cmp-badge"
            data-state={badge.state}
            data-testid="matched"
            role="status"
          >
            <StableText text={badge.text} sizers={MATCH_BADGE_SIZERS} />
          </span>
          <Slider
            label="Master volume"
            value={snap.masterDb}
            onChange={(v) => session.setMasterDb(v)}
            min={-40}
            max={0}
            step={1}
            unit="db"
            decimals={0}
            defaultValue={-12}
          />
        </div>
        {/* Always rendered (hidden when idle) so it never pushes the layout around. */}
        <p
          class="cmp-note cmp-limiter"
          data-active={limiting}
          aria-hidden={!limiting}
          data-testid="limiter-note"
        >
          Safety limiter is reducing the output by{' '}
          <span class="cmp-num">
            {limiting ? (-live!.limiterDb).toFixed(1) : '0.0'}
          </span>{' '}
          dB.
        </p>
        <AudioError message={snap.errorId === id ? snap.error : null} />
      </div>
    </section>
  );
}

export default CompressorDemo;
