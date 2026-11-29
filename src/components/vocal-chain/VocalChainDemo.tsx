/**
 * One live vocal chain demo (a Preact island, used with client:visible).
 *
 *   <VocalChainDemo client:visible demo="deesser" />
 *
 * `demo` picks the configuration in demos.ts. Every demo plays the whole chain on Song B's
 * dry lead vocal and shares one engine (shared-session.ts); only one plays at a time.
 *
 * Fixed layout: the chain strip always lists every stage, status texts use StableText,
 * readouts have fixed widths, the "listen for" slot is as tall as its longest note from
 * the start, and the stage panels stay in a fixed order (only the strip shows the chain
 * order), so nothing below moves when you play, reorder or pick a preset.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AudioError } from '../ui/AudioError';
import { GainReductionMeter } from '../ui/GainReductionMeter';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { MATCH_BADGE_SIZERS, matchBadge } from '../ui/match-badge';
import {
  type InsertStageId,
  STAGE_IDS,
  type StageId,
  canMove,
  moveStage,
  sameOrder,
} from './chain-plan';
import { DEMO_CONFIGS, type DemoId, initialSettings } from './demos';
import {
  type ChainPreset,
  type ChainSettings,
  NUMERIC_CONTROLS,
  type NumericControlKey,
  STAGE_INFO,
  type SettingsPatch,
  applySettings,
  controlValue,
  formatControl,
  presetSettings,
  stageControls,
  stageName,
} from './model';
import type {
  LiveReadouts,
  SessionSnapshot,
  VocalChainSession,
} from './session';
import { getVocalChainSession } from './shared-session';
import './vocal-chain.css';

export interface VocalChainDemoProps {
  demo: DemoId;
  /** Dependency injection for tests. */
  session?: VocalChainSession;
}

const PLAY_SIZERS = ['Loading…', 'Stop', 'Play'] as const;
const AB_SIZERS = ['Hearing: A (dry)', 'Hearing: B (chain)'] as const;
const STAGE_STATE_SIZERS = ['On', 'Bypassed'] as const;
const SOURCE_LABEL = 'Lead vocal (Song B, 150 bpm, dry)';

function useSessionSnapshot(session: VocalChainSession): SessionSnapshot {
  const [snap, setSnap] = useState(session.getSnapshot());
  useEffect(() => {
    setSnap(session.getSnapshot());
    return session.subscribe(() => setSnap(session.getSnapshot()));
  }, [session]);
  return snap;
}

function listenLine(p: ChainPreset): JSX.Element {
  return (
    <>
      <strong>
        {p.kind === 'break-it' ? "What you'll hear:" : 'Listen for:'}
      </strong>{' '}
      {p.listenFor}
    </>
  );
}

/** Presets grouped for display: consecutive presets with the same group share a row. */
function groupPresets(
  presets: readonly ChainPreset[],
): { group: string | null; items: ChainPreset[] }[] {
  const out: { group: string | null; items: ChainPreset[] }[] = [];
  for (const p of presets) {
    const g = p.group ?? null;
    const last = out[out.length - 1];
    if (last && last.group === g) last.items.push(p);
    else out.push({ group: g, items: [p] });
  }
  return out;
}

export function VocalChainDemo(props: VocalChainDemoProps): JSX.Element {
  const config = DEMO_CONFIGS[props.demo];
  if (!config) throw new Error(`Unknown vocal chain demo "${props.demo}".`);
  const session = useMemo(
    () => props.session ?? getVocalChainSession(),
    [props.session],
  );
  const id = props.demo;
  const initial = useMemo(() => initialSettings(id), [id]);
  const [settings, setSettings] = useState<ChainSettings>(initial);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [lastPresetId, setLastPresetId] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const snap = useSessionSnapshot(session);
  const mine = snap.activeId === id;
  const playing = mine && snap.playing;
  const loading = snap.loadingId === id;
  const [live, setLive] = useState<LiveReadouts | null>(null);

  // Focus follows a moved stage: the same button on its row, or the other one at an end.
  const moveButtons = useRef(new Map<string, HTMLButtonElement | null>());
  const [focusAfterMove, setFocusAfterMove] = useState<{
    stage: InsertStageId;
    dir: -1 | 1;
  } | null>(null);
  useEffect(() => {
    if (!focusAfterMove) return;
    const { stage, dir } = focusAfterMove;
    const same = moveButtons.current.get(`${stage}:${dir}`);
    const other = moveButtons.current.get(`${stage}:${-dir}`);
    (same && !same.disabled ? same : other)?.focus();
    setFocusAfterMove(null);
  }, [focusAfterMove, settings.order]);

  useEffect(() => {
    if (!playing) {
      setLive(null);
      return;
    }
    let raf = 0;
    const tick = () => {
      setLive(session.readouts(id));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, session, id]);

  const commit = (next: ChainSettings, fromPreset: string | null) => {
    setSettings(next);
    setPresetId(fromPreset);
    if (next.backing !== settings.backing && playing)
      void session.start({ id, settings: next });
    // A preset is a large change: the session resets the loudness match for it.
    else void session.update(id, next, { reset: fromPreset !== null });
  };
  const apply = (patch: SettingsPatch) =>
    commit(applySettings(settings, patch), null);

  const choosePreset = (p: ChainPreset) => {
    // Presets are absolute (on top of the demo's starting settings), so a pair of order
    // presets differs only in what the pair is about. Backing stays as you set it.
    const next = applySettings(presetSettings(initial, p), {
      backing: settings.backing,
    });
    setLastPresetId(p.id);
    commit(next, p.id);
    if (!sameOrder(next.order, settings.order))
      setAnnounce(
        `Chain order is now ${next.order.map(stageName).join(', ')}.`,
      );
  };

  const move = (stage: InsertStageId, dir: -1 | 1) => {
    const order = moveStage(settings.order, stage, dir);
    apply({ order });
    setFocusAfterMove({ stage, dir });
    setAnnounce(
      `${stageName(stage)} moved to position ${order.indexOf(stage) + 1} of ${order.length}.`,
    );
  };

  const toggleStage = (stage: StageId) =>
    apply({ bypass: { [stage]: !settings.bypass[stage] } });

  const presets = config.presets;
  const shownPreset = presets.find((p) => p.id === lastPresetId);
  const badge = matchBadge({
    running: playing,
    enabled: settings.matching,
    match: live?.match,
  });
  const limiting = playing && live !== null && live.limiterDb < -0.1;

  const renderSlider = (k: NumericControlKey) => {
    const c = NUMERIC_CONTROLS[k];
    return (
      <Slider
        key={k}
        label={c.label}
        value={controlValue(settings, k)}
        onChange={(v) =>
          apply({
            params: { [c.stage]: { [c.field]: v } } as SettingsPatch['params'],
          })
        }
        min={c.min}
        max={c.max}
        step={c.step}
        scale={c.scale}
        unit={c.unit}
        decimals={c.decimals}
        format={(v) => formatControl(k, v)}
        defaultValue={controlValue(initial, k)}
      />
    );
  };

  const renderExtras = (stage: StageId): JSX.Element | null => {
    const p = settings.params;
    if (stage === 'deesser')
      return (
        <label class="vc-toggle">
          <input
            type="checkbox"
            checked={p.deesser.listen}
            onChange={(e) =>
              apply({
                params: { deesser: { listen: e.currentTarget.checked } },
              })
            }
          />{' '}
          Listen to the detector band only
        </label>
      );
    if (stage === 'saturation')
      return (
        <fieldset class="vc-choice">
          <legend>Curve</legend>
          {(
            [
              ['tanh', 'Symmetric (odd harmonics)'],
              ['asym', 'Asymmetric (adds even harmonics)'],
            ] as const
          ).map(([curve, label]) => (
            <label key={curve}>
              <input
                type="radio"
                name={`${id}-curve`}
                value={curve}
                checked={p.saturation.curve === curve}
                onChange={() => apply({ params: { saturation: { curve } } })}
              />{' '}
              {label}
            </label>
          ))}
        </fieldset>
      );
    if (stage === 'sends')
      return (
        <label class="vc-toggle">
          <input
            type="checkbox"
            checked={p.sends.duck}
            onChange={(e) =>
              apply({ params: { sends: { duck: e.currentTarget.checked } } })
            }
          />{' '}
          Duck the returns under the vocal
        </label>
      );
    return null;
  };

  const renderMeter = (stage: StageId): JSX.Element | null => {
    if (stage === 'compressor')
      return (
        <GainReductionMeter
          label="Compressor"
          reductionDb={live?.compressorGrDb ?? 0}
        />
      );
    if (stage === 'deesser')
      return (
        <GainReductionMeter
          label="De-esser"
          reductionDb={live?.deesserGrDb ?? 0}
        />
      );
    return null;
  };

  // A toggle's accessible name is the visible stage name in its row; aria-pressed gives
  // the state, which the visible On / Bypassed text shows.
  const nameId = (stage: StageId) => `vc-${id}-${stage}-name`;
  const stageToggle = (stage: StageId) => {
    const on = !settings.bypass[stage];
    return (
      <button
        type="button"
        class="vc-onoff"
        aria-pressed={on}
        aria-labelledby={nameId(stage)}
        data-testid={`toggle-${stage}`}
        onClick={() => toggleStage(stage)}
      >
        <StableText
          text={on ? STAGE_STATE_SIZERS[0] : STAGE_STATE_SIZERS[1]}
          sizers={STAGE_STATE_SIZERS}
        />
      </button>
    );
  };

  return (
    <section
      class="vc-demo"
      aria-label={`Demo: ${config.title}`}
      data-demo={id}
    >
      <header class="vc-head">
        <strong>{config.title}</strong>
      </header>

      <div class="vc-chain" role="group" aria-label="Signal chain">
        <ol class="vc-strip" aria-label="Insert stages, in signal order">
          {settings.order.map((stage, i) => (
            <li
              key={stage}
              class="vc-row"
              data-stage={stage}
              data-bypassed={settings.bypass[stage]}
              data-focus={config.focus.includes(stage)}
            >
              <span class="vc-pos" aria-hidden="true">
                {i + 1}
              </span>
              <span class="vc-name" id={nameId(stage)}>
                {stageName(stage)}
              </span>
              {stageToggle(stage)}
              {config.reorder && (
                <span class="vc-move">
                  {([-1, 1] as const).map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      ref={(el) => {
                        moveButtons.current.set(`${stage}:${dir}`, el);
                      }}
                      aria-label={`Move ${stageName(stage)} ${dir < 0 ? 'earlier' : 'later'}`}
                      disabled={!canMove(i, dir, settings.order.length)}
                      onClick={() => move(stage, dir)}
                    >
                      {dir < 0 ? '↑' : '↓'}
                    </button>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ol>
        <div
          class="vc-row vc-sends-row"
          data-stage="sends"
          data-bypassed={settings.bypass.sends}
          data-focus={config.focus.includes('sends')}
        >
          <span class="vc-pos" aria-hidden="true">
            ∥
          </span>
          <span class="vc-name">
            <span id={nameId('sends')}>{stageName('sends')}</span>{' '}
            <span class="vc-dim">(parallel, after the chain)</span>
          </span>
          {stageToggle('sends')}
        </div>
        <p class="vc-sr-only" aria-live="polite">
          {announce}
        </p>
      </div>

      {presets.length > 0 && (
        <div class="vc-presets" role="group" aria-label="Presets">
          {groupPresets(presets).map((g, gi) => (
            <div key={gi} class="vc-preset-group">
              {g.group && <span class="vc-group-label">{g.group}:</span>}
              {g.items.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  class={
                    p.kind === 'break-it' ? 'vc-preset vc-break' : 'vc-preset'
                  }
                  aria-pressed={presetId === p.id}
                  onClick={() => choosePreset(p)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      {presets.length > 0 && (
        <div class="vc-listen-slot" data-testid="listen-slot">
          {shownPreset ? (
            <p class="vc-listen" data-stale={presetId !== shownPreset.id}>
              {listenLine(shownPreset)}
            </p>
          ) : (
            <p class="vc-listen vc-listen-hint">
              Pick a preset: a note here says what to listen for.
            </p>
          )}
          {presets.map((p) => (
            <p key={p.id} class="vc-listen vc-listen-sizer" aria-hidden="true">
              {listenLine(p)}
            </p>
          ))}
        </div>
      )}

      {config.focus.length > 0 && (
        <div class="vc-panels">
          {STAGE_IDS.filter((s) => config.focus.includes(s)).map((stage) => (
            <fieldset
              key={stage}
              class="vc-panel"
              data-stage={stage}
              data-bypassed={settings.bypass[stage]}
            >
              <legend>
                {stageName(stage)}{' '}
                <span class="vc-dim">
                  <StableText
                    text={settings.bypass[stage] ? '(bypassed)' : '(on)'}
                    sizers={['(bypassed)', '(on)']}
                  />
                </span>
              </legend>
              <p class="vc-what">{STAGE_INFO[stage].what}</p>
              <div class="vc-controls">
                {stageControls(stage).map(renderSlider)}
                {renderMeter(stage)}
              </div>
              {renderExtras(stage)}
              <p class="vc-stage-listen">
                <strong>Listen for:</strong> {STAGE_INFO[stage].listenFor}
              </p>
            </fieldset>
          ))}
        </div>
      )}

      <div class="vc-player">
        <div class="vc-line">
          <button
            type="button"
            class="vc-play"
            disabled={loading}
            aria-pressed={playing}
            onClick={() => void session.toggle({ id, settings })}
          >
            <StableText
              text={loading ? 'Loading…' : playing ? 'Stop' : 'Play'}
              sizers={PLAY_SIZERS}
            />
          </button>
          <span class="vc-source">{SOURCE_LABEL}</span>
          {config.backingOption && (
            <label class="vc-toggle">
              <input
                type="checkbox"
                checked={settings.backing}
                onChange={(e) => apply({ backing: e.currentTarget.checked })}
              />{' '}
              Add the Song B kick (not processed)
            </label>
          )}
          {config.matchingOption && (
            <label class="vc-toggle">
              <input
                type="checkbox"
                checked={settings.matching}
                onChange={(e) => apply({ matching: e.currentTarget.checked })}
              />{' '}
              Loudness matching
            </label>
          )}
        </div>
        <div class="vc-line">
          <button
            type="button"
            class="vc-ab"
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
            class="vc-badge"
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
        <p
          class="vc-note vc-limiter"
          data-active={limiting}
          aria-hidden={!limiting}
          data-testid="limiter-note"
        >
          Safety limiter is reducing the output by{' '}
          <span class="vc-num">
            {limiting ? (-live!.limiterDb).toFixed(1) : '0.0'}
          </span>{' '}
          dB.
        </p>
        <AudioError message={snap.errorId === id ? snap.error : null} />
      </div>
    </section>
  );
}

export default VocalChainDemo;
