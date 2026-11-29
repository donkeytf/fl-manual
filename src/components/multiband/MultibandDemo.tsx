/**
 * One live multiband compression demo (a Preact island, used with client:visible).
 *
 *   <MultibandDemo client:visible demo="mb-crossovers" />
 *
 * `demo` picks the configuration in demos.ts: the source, the controls this section reveals,
 * the visuals and the presets. Every demo on the page shares one engine
 * (shared-session.ts) and only one plays at a time.
 *
 * Layout is fixed: every control, meter and status slot is always rendered, and every
 * text that changes (Play/Stop, A/B, the match badge, band ranges, the limiter note) sits
 * in a StableText or a fixed-width number slot, so nothing below it ever moves.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AudioError } from '../ui/AudioError';
import { GainReductionMeter } from '../ui/GainReductionMeter';
import { Knob } from '../ui/Knob';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { DEMO_CONFIGS, type DemoId } from './demos';
import {
  BAND_NAMES,
  COMP_CONTROLS,
  COMP_CONTROL_ORDER,
  CROSSOVER_RANGES,
  type CompControlKey,
  type CompSettings,
  MB_BADGE_SIZERS,
  type MbPatch,
  type MbPreset,
  type MbSettings,
  type SourceId,
  SOURCES,
  applyPatch,
  bandRangeSizers,
  bandRangeText,
  compControlValue,
  defaultSettings,
  describeFixed,
  formatHz,
  formatMs,
  formatRatio,
  isSourceId,
  mbMatchBadge,
} from './model';
import { BandResponsePlot, type GrPoint, GrHistory } from './plots';
import type { MbReadouts, MbSnapshot, MultibandSession } from './session';
import { getMultibandSession } from './shared-session';
import '../compression/compression.css';
import './multiband.css';

export interface MultibandDemoProps {
  demo: DemoId;
  /** Dependency injection for tests. */
  session?: MultibandSession;
}

const HISTORY_POINTS = 120; // 6 s at one point per 50 ms
const HISTORY_STEP_MS = 50;
const PLAY_SIZERS = ['Loading…', 'Stop', 'Play'] as const;
const AB_SIZERS = ['Hearing: A (original)', 'Hearing: B (processed)'] as const;
const SINGLE_RANGE = 'whole signal';
const MODE_LABELS = {
  single: 'One compressor (single-band)',
  multi: 'Three bands (multiband)',
} as const;

function useSnapshot(session: MultibandSession): MbSnapshot {
  const [snap, setSnap] = useState(session.getSnapshot());
  useEffect(() => {
    setSnap(session.getSnapshot());
    return session.subscribe(() => setSnap(session.getSnapshot()));
  }, [session]);
  return snap;
}

function knobFormat(k: CompControlKey): ((v: number) => string) | undefined {
  if (k === 'ratio') return formatRatio;
  if (COMP_CONTROLS[k].unit === 'ms') return formatMs;
  return undefined;
}

function listenLine(p: MbPreset): JSX.Element {
  return (
    <>
      <strong>
        {p.kind === 'break-it' ? "What you'll hear:" : 'Listen for:'}
      </strong>{' '}
      {p.listenFor}
    </>
  );
}

export function MultibandDemo(props: MultibandDemoProps): JSX.Element {
  const config = DEMO_CONFIGS[props.demo];
  if (!config) throw new Error(`Unknown multiband demo "${props.demo}".`);
  const session = useMemo(
    () => props.session ?? getMultibandSession(),
    [props.session],
  );
  const id = props.demo;
  const { controls, visuals, presets } = config;
  const initial = useMemo(
    () => applyPatch(defaultSettings(), config.initial),
    [id],
  );
  const [settings, setSettings] = useState<MbSettings>(initial);
  const [source, setSource] = useState<SourceId>(config.source);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [lastPresetId, setLastPresetId] = useState<string | null>(null);
  const snap = useSnapshot(session);
  const mine = snap.activeId === id;
  const playing = mine && snap.playing;
  const loading = snap.loadingId === id;

  const [live, setLive] = useState<MbReadouts | null>(null);
  const [history, setHistory] = useState<GrPoint[]>([]);

  const mode = settings.mode;
  // the polling loop reads the mode through a ref, so a mode switch does not restart it
  const modeRef = useRef(mode);
  modeRef.current = mode;
  useEffect(() => {
    if (!playing) {
      setLive(null);
      return;
    }
    let raf = 0;
    let lastHist = 0;
    const tick = (now: number) => {
      const r = session.readouts(id);
      setLive(r);
      if (
        r &&
        visuals.includes('history') &&
        now - lastHist >= HISTORY_STEP_MS
      ) {
        lastHist = now;
        const bands =
          modeRef.current === 'single'
            ? [r.singleGrDb, r.singleGrDb, r.singleGrDb]
            : r.bandGrDb;
        setHistory((h) => [...h, { bands }].slice(-HISTORY_POINTS));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, session, id]);
  const apply = (patch: MbPatch, fromPreset: string | null = null) => {
    const next = applyPatch(settings, patch);
    setSettings(next);
    setPresetId(fromPreset);
    session.update(id, next);
  };

  const changeSource = (next: SourceId) => {
    setSource(next);
    setHistory([]);
    if (playing) void session.start({ id, source: next, settings });
  };

  const choosePreset = (p: MbPreset) => {
    const next = applyPatch(settings, p.patch);
    setSettings(next);
    setPresetId(p.id);
    setLastPresetId(p.id);
    if (p.source && p.source !== source) {
      setSource(p.source);
      setHistory([]);
      if (playing) void session.start({ id, source: p.source, settings: next });
      return;
    }
    session.update(id, next, { reset: true });
  };

  const compKeys = COMP_CONTROL_ORDER.filter((k) => controls.includes(k));
  const showSoloMute = controls.includes('soloMute');
  const showMeters = visuals.includes('meters');
  const showMode = controls.includes('mode');
  const showColumns = compKeys.length > 0 || showSoloMute || showMeters;
  const shownPreset = presets.find((p) => p.id === lastPresetId);
  const listenPresets = presets.filter((p) => p.listenFor);
  const bandGr = (k: number) =>
    playing && live && mode === 'multi' ? (live.bandGrDb[k] ?? 0) : 0;
  const singleGr = playing && live && mode === 'single' ? live.singleGrDb : 0;
  const badge = mbMatchBadge({
    running: playing,
    settings,
    match: live?.match,
  });
  const limiting = playing && live !== null && live.limiterDb < -0.1;

  const knobs = (
    c: CompSettings,
    onChange: (k: CompControlKey, v: number) => void,
    def: CompSettings,
    who: string,
  ) =>
    compKeys.map((k) => {
      const spec = COMP_CONTROLS[k];
      const Widget = spec.widget === 'knob' ? Knob : Slider;
      return (
        <Widget
          key={`${who}-${k}`}
          label={spec.label}
          value={compControlValue(c, k)}
          onChange={(v) => onChange(k, v)}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          scale={spec.scale}
          unit={spec.unit}
          decimals={spec.decimals}
          format={knobFormat(k)}
          defaultValue={compControlValue(def, k)}
        />
      );
    });

  const bandColumn = (k: 0 | 1 | 2) => {
    const b = settings.bands[k];
    const name = BAND_NAMES[k];
    return (
      <div
        key={k}
        class="mb-col"
        data-band={k}
        data-off={mode === 'single'}
        role="group"
        aria-label={`${name} band`}
      >
        <div class="mb-col-head">
          <strong>{name}</strong>{' '}
          <span class="mb-range">
            <StableText
              text={bandRangeText(k, settings.crossovers)}
              sizers={bandRangeSizers(k)}
            />
          </span>
        </div>
        {showSoloMute && (
          <div class="mb-solo-mute">
            <button
              type="button"
              aria-pressed={b.solo}
              aria-label={`Solo ${name.toLowerCase()} band`}
              disabled={mode === 'single'}
              onClick={() => {
                const bands: MbPatch['bands'] = [{}, {}, {}];
                bands[k] = { solo: !b.solo };
                apply({ bands });
              }}
            >
              Solo
            </button>
            <button
              type="button"
              aria-pressed={b.muted}
              aria-label={`Mute ${name.toLowerCase()} band`}
              disabled={mode === 'single'}
              onClick={() => {
                const bands: MbPatch['bands'] = [{}, {}, {}];
                bands[k] = { muted: !b.muted };
                apply({ bands });
              }}
            >
              Mute
            </button>
          </div>
        )}
        {showMeters && (
          <GainReductionMeter label={`${name} GR`} reductionDb={bandGr(k)} />
        )}
        {compKeys.length > 0 && (
          <div class="mb-knobs">
            {knobs(
              b,
              (key, v) => {
                const bands: MbPatch['bands'] = [{}, {}, {}];
                bands[k] = { [key]: v };
                apply({ bands });
              },
              initial.bands[k],
              `b${k}`,
            )}
          </div>
        )}
      </div>
    );
  };

  const singleColumn = (
    <div
      class="mb-col mb-col-single"
      data-off={mode === 'multi'}
      role="group"
      aria-label="Single-band compressor"
    >
      <div class="mb-col-head">
        <strong>One compressor</strong>{' '}
        <span class="mb-range">
          <StableText text={SINGLE_RANGE} sizers={bandRangeSizers(1)} />
        </span>
      </div>
      {showSoloMute && <div class="mb-solo-mute" aria-hidden="true" />}
      {showMeters && (
        <GainReductionMeter label="Single GR" reductionDb={singleGr} />
      )}
      {compKeys.length > 0 && (
        <div class="mb-knobs">
          {knobs(
            settings.single,
            (key, v) => apply({ single: { [key]: v } }),
            initial.single,
            'single',
          )}
        </div>
      )}
    </div>
  );

  return (
    <section
      class="cmp-demo mb-demo"
      aria-label={`Demo: ${config.title}`}
      data-demo={id}
    >
      <header class="cmp-head">
        <strong>{config.title}</strong>
      </header>

      {showMode && (
        <fieldset class="cmp-choice mb-mode">
          <legend>Compressor</legend>
          {(['single', 'multi'] as const).map((m) => (
            <label key={m}>
              <input
                type="radio"
                name={`${id}-mode`}
                value={m}
                checked={mode === m}
                onChange={() => apply({ mode: m })}
              />{' '}
              {MODE_LABELS[m]}
            </label>
          ))}
        </fieldset>
      )}

      {controls.includes('crossovers') && (
        <div class="cmp-controls mb-xo-controls">
          {([0, 1] as const).map((i) => (
            <Slider
              key={i}
              label={i === 0 ? 'Low / mid crossover' : 'Mid / high crossover'}
              value={settings.crossovers[i]}
              onChange={(v) => {
                const xo: [number | undefined, number | undefined] = [
                  undefined,
                  undefined,
                ];
                xo[i] = v;
                apply({ crossovers: xo });
              }}
              min={CROSSOVER_RANGES[i].min}
              max={CROSSOVER_RANGES[i].max}
              scale="log"
              unit="hz"
              format={formatHz}
              defaultValue={initial.crossovers[i]}
            />
          ))}
        </div>
      )}

      {showColumns && (
        <div class="mb-cols" data-count={showMode ? 4 : 3}>
          {bandColumn(0)}
          {bandColumn(1)}
          {bandColumn(2)}
          {showMode && singleColumn}
        </div>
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

      {visuals.includes('response') && (
        <BandResponsePlot
          settings={settings}
          bandGrDb={[0, 1, 2].map(bandGr)}
          singleGrDb={singleGr}
        />
      )}
      {visuals.includes('history') && (
        <GrHistory
          points={history}
          seconds={(HISTORY_POINTS * HISTORY_STEP_MS) / 1000}
        />
      )}

      <p class="cmp-fixed mb-fixed">
        {controls.length > 0 ? 'Fixed in this demo: ' : 'Settings: '}
        {describeFixed(settings, controls)}.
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
          {config.sources.length > 1 ? (
            <label>
              Sound{' '}
              <select
                value={source}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  if (isSourceId(v)) changeSource(v);
                }}
              >
                {config.sources.map((s) => (
                  <option key={s} value={s}>
                    {SOURCES[s].label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span class="cmp-source">{SOURCES[source].label}</span>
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
            <StableText text={badge.text} sizers={MB_BADGE_SIZERS} />
          </span>
          {controls.includes('matching') && (
            <label class="cmp-toggle">
              <input
                type="checkbox"
                checked={settings.matching}
                onChange={(e) => apply({ matching: e.currentTarget.checked })}
              />{' '}
              Loudness matching
            </label>
          )}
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

export default MultibandDemo;
