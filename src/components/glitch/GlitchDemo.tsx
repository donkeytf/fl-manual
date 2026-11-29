/**
 * The glitch and granular demo (a Preact island, used with client:visible):
 *
 *   <GlitchDemo client:visible demo="granular" />
 *
 * `demo` picks the section configuration in demos.ts. Every demo runs a source (Song A's synths
 * stem, or a growl bounced from the bass chain in your browser) through the 14.3 glitch chain and
 * the placement stage, in the engine's processor slot, so B always ends in the safety limiter.
 * One engine per page (shared-session.ts); only one demo plays at a time.
 *
 * Fixed layout: every changing text is a StableText (play button, A/B, match badge, stage
 * states), readouts have fixed widths, the "listen for" slot is as tall as its longest note from
 * the start, panels never change order, and the step grid's buttons have a fixed size.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  GLITCH_STAGE_ORDER,
  type GlitchStageId,
} from '../../audio/glitch-chain-core';
import {
  GRAIN_WINDOWS,
  type GrainWindow,
} from '../../audio/glitch-granular-core';
import type { NoteDivision } from '../../audio/glitch-sequencer-core';
import type { ShuffleOrder } from '../../audio/glitch-warp-core';
import { AudioError } from '../ui/AudioError';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { MATCH_BADGE_SIZERS, matchBadge } from '../ui/match-badge';
import { MINUS } from '../ui/mapping';
import {
  DEMO_CONFIGS,
  type DemoConfig,
  type DemoId,
  type Panel,
  initialSettings,
} from './demos';
import {
  type GlitchSettings,
  type LessonPreset,
  MAX_HP_HZ,
  MAX_LAYER_DB,
  MAX_WIDTH,
  MIN_HP_HZ,
  MIN_LAYER_DB,
  SOURCE_IDS,
  SOURCE_LABELS,
  type SettingsPatch,
  type SourceId,
  activeSteps,
  applySettings,
  paintStep,
  presetSettings,
} from './model';
import type { GlitchSession, Readouts, SessionSnapshot } from './session';
import { getGlitchSession } from './shared-session';
import { StepGrid } from './StepGrid';
import './glitch.css';

export interface GlitchDemoProps {
  demo: DemoId;
  /** Dependency injection for tests. */
  session?: GlitchSession;
}

export const STAGE_NAMES: Readonly<Record<GlitchStageId, string>> = {
  stutter: 'Stutter',
  reverse: 'Reverse',
  tape: 'Tape stop/start',
  shuffle: 'Slice shuffle',
  granular: 'Granular',
  crush: 'Bitcrush',
};
const STATE_SIZERS = ['On', 'Bypassed'] as const;
const PLAY_SIZERS = ['Loading…', 'Stop', 'Play'] as const;
export const AB_TEXT = {
  a: 'Hearing: A (dry source)',
  b: 'Hearing: B (with ear candy)',
  bInsert: 'Hearing: B (glitched)',
} as const;
const AB_SIZERS = [AB_TEXT.a, AB_TEXT.b, AB_TEXT.bInsert];
const LIMITER_SIZER = `Limiter ${MINUS}24.0 dB`;
const STEP_DIVISIONS: readonly NoteDivision[] = [
  '1/4',
  '1/8',
  '1/16',
  '1/32',
  '1/64',
  '1/8T',
  '1/16T',
  '1/32T',
];
const SHUFFLE_ORDER_LABELS: Readonly<
  Record<Exclude<ShuffleOrder, 'custom'>, string>
> = {
  random: 'Random (seeded)',
  reverse: 'Reverse order',
  swapPairs: 'Swap pairs',
};
const WINDOW_LABELS: Readonly<Record<GrainWindow, string>> = {
  hann: 'Hann',
  gaussian: 'Gaussian',
  trapezoid: 'Trapezoid',
};

function signed(db: number, decimals = 1): string {
  const s = Math.abs(db).toFixed(decimals);
  if (Number(s) === 0) return `${(0).toFixed(decimals)}`;
  return `${db < 0 ? MINUS : '+'}${s}`;
}

function useSnapshot(session: GlitchSession): SessionSnapshot {
  const [snap, setSnap] = useState(session.getSnapshot());
  useEffect(() => {
    setSnap(session.getSnapshot());
    return session.subscribe(() => setSnap(session.getSnapshot()));
  }, [session]);
  return snap;
}

function usePoll(
  session: GlitchSession,
  id: string,
  active: boolean,
): Readouts | null {
  const [r, setR] = useState<Readouts | null>(null);
  useEffect(() => {
    if (!active) {
      setR(null);
      return;
    }
    const t = setInterval(() => setR(session.readouts(id)), 60);
    return () => clearInterval(t);
  }, [session, id, active]);
  return r;
}

export function GlitchDemo(props: GlitchDemoProps): JSX.Element {
  const session = useMemo(
    () => props.session ?? getGlitchSession(),
    [props.session],
  );
  const id = props.demo;
  const cfg: DemoConfig = DEMO_CONFIGS[id];
  const snap = useSnapshot(session);
  const [settings, setSettings] = useState<GlitchSettings>(() =>
    initialSettings(id),
  );
  const [presetId, setPresetId] = useState<string | null>(cfg.initial.id);
  const playing = snap.playing && snap.activeId === id;
  const loading = snap.loadingId === id;
  const readouts = usePoll(session, id, playing);
  const open = (p: Panel) => cfg.panels.includes(p);

  const change = (patch: SettingsPatch, reset = false) => {
    const next = applySettings(settings, patch);
    setSettings(next);
    setPresetId(null);
    void session.update(id, next, { reset });
  };
  const choosePreset = (p: LessonPreset) => {
    const next = presetSettings(p, settings);
    setSettings(next);
    setPresetId(p.id);
    void session.update(id, next, { reset: true });
  };
  const chooseSource = (src: SourceId) => {
    const next = applySettings(settings, { source: src });
    setSettings(next);
    void session.update(id, next, { reset: true });
  };
  const c = settings.chain;
  const pl = settings.placement;
  const layer = pl.layer;
  const badge = matchBadge({
    running: playing,
    enabled: settings.matching,
    match: readouts?.match,
  });
  const limiter = readouts ? readouts.limiterDb : 0;
  const current = cfg.presets.find((p) => p.id === presetId);

  return (
    <section
      class="gl-demo not-content"
      aria-label={`Demo: ${cfg.title}`}
      data-demo={id}
    >
      <header class="gl-head">
        <strong>{cfg.title}</strong>
      </header>

      <fieldset class="gl-choice" data-testid="source">
        <legend>Source</legend>
        {SOURCE_IDS.map((s) => (
          <label key={s}>
            <input
              type="radio"
              name={`gl-source-${id}`}
              checked={settings.source === s}
              onChange={() => chooseSource(s)}
            />{' '}
            {SOURCE_LABELS[s]}
          </label>
        ))}
      </fieldset>

      <div class="gl-presets" role="group" aria-label="Presets">
        {cfg.presets.map((p) => (
          <button
            key={p.id}
            type="button"
            class="gl-preset"
            aria-pressed={presetId === p.id}
            onClick={() => choosePreset(p)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div class="gl-listen-slot" data-testid="listen-slot">
        <p class="gl-listen" data-stale={current ? 'false' : 'true'}>
          {current ? (
            <>
              <strong>{current.label}:</strong> {current.listenFor}
            </>
          ) : (
            <>
              <strong>Your settings.</strong> Pick a preset to hear a starting
              point again.
            </>
          )}
        </p>
        {cfg.presets.map((p) => (
          <p key={p.id} class="gl-listen gl-listen-sizer" aria-hidden="true">
            <strong>{p.label}:</strong> {p.listenFor}
          </p>
        ))}
      </div>

      <ol class="gl-strip" aria-label="Glitch chain, in signal order">
        {GLITCH_STAGE_ORDER.map((sid, i) => {
          const on = !c.bypass[sid];
          return (
            <li key={sid} data-stage={sid} data-on={on ? 'true' : 'false'}>
              <span class="gl-pos" aria-hidden="true">
                {i + 1}
              </span>
              <span class="gl-name">{STAGE_NAMES[sid]}</span>
              <button
                type="button"
                class="gl-onoff"
                aria-pressed={on}
                aria-label={STAGE_NAMES[sid]}
                data-testid={`toggle-${sid}`}
                onClick={() => change({ chain: { bypass: { [sid]: on } } })}
              >
                <StableText
                  text={on ? 'On' : 'Bypassed'}
                  sizers={STATE_SIZERS}
                />
              </button>
            </li>
          );
        })}
      </ol>

      <div class="gl-panels">
        {open('steps') && (
          <fieldset class="gl-panel gl-panel-wide" data-panel="steps">
            <legend>
              Pattern (one bar, 16 steps){' '}
              <span class="gl-dim">
                <span class="gl-num">{activeSteps(c)}</span>/16 active
              </span>
            </legend>
            <StepGrid
              label={`${cfg.title}: glitch pattern, 16 steps of 1/16`}
              pattern={c.pattern}
              playhead={readouts?.step ?? null}
              onPaint={(i, fx, div) =>
                change({ chain: paintStep(c, i, fx, div) })
              }
            />
          </fieldset>
        )}
        {open('stutter') && (
          <fieldset class="gl-panel" data-panel="stutter">
            <legend>Stutter</legend>
            <DivisionSelect
              label="Slice"
              value={c.stutter.division}
              onChange={(v) => change({ chain: { stutter: { division: v } } })}
            />
            <Slider
              label="Repeats (0 = until the step ends)"
              value={c.stutter.repeats}
              onChange={(v) => change({ chain: { stutter: { repeats: v } } })}
              min={0}
              max={16}
              step={1}
              decimals={0}
              defaultValue={0}
            />
            <Slider
              label="Pitch per repeat"
              value={c.stutter.pitchStepSt}
              onChange={(v) =>
                change({ chain: { stutter: { pitchStepSt: v } } })
              }
              min={-12}
              max={12}
              step={0.5}
              format={(v) => `${signed(v)} st`}
              defaultValue={0}
            />
            <Slider
              label="Decay per repeat"
              value={c.stutter.decayDb}
              onChange={(v) => change({ chain: { stutter: { decayDb: v } } })}
              min={0}
              max={12}
              step={0.5}
              unit="db"
              decimals={1}
              defaultValue={1}
            />
          </fieldset>
        )}
        {open('reverse') && (
          <fieldset class="gl-panel" data-panel="reverse">
            <legend>Reverse</legend>
            <DivisionSelect
              label="Slice"
              value={c.reverse.division}
              onChange={(v) => change({ chain: { reverse: { division: v } } })}
            />
          </fieldset>
        )}
        {open('tape') && (
          <fieldset class="gl-panel" data-panel="tape">
            <legend>Tape stop/start</legend>
            <Slider
              label="Curve (1 = linear)"
              value={c.tape.curve}
              onChange={(v) => change({ chain: { tape: { curve: v } } })}
              min={0.5}
              max={3}
              step={0.1}
              decimals={1}
              defaultValue={1}
            />
          </fieldset>
        )}
        {open('shuffle') && (
          <fieldset class="gl-panel" data-panel="shuffle">
            <legend>Slice shuffle</legend>
            <Slider
              label="Slices per bar"
              value={c.shuffle.slices}
              onChange={(v) => change({ chain: { shuffle: { slices: v } } })}
              min={2}
              max={32}
              step={1}
              decimals={0}
              defaultValue={8}
            />
            <label class="gl-select">
              Order{' '}
              <select
                value={c.shuffle.order}
                onChange={(e) =>
                  change({
                    chain: {
                      shuffle: {
                        order: (e.target as HTMLSelectElement)
                          .value as ShuffleOrder,
                      },
                    },
                  })
                }
              >
                {(
                  Object.keys(
                    SHUFFLE_ORDER_LABELS,
                  ) as (keyof typeof SHUFFLE_ORDER_LABELS)[]
                ).map((o) => (
                  <option key={o} value={o}>
                    {SHUFFLE_ORDER_LABELS[o]}
                  </option>
                ))}
              </select>
            </label>
            <Slider
              label="Seed"
              value={c.shuffle.seed}
              onChange={(v) => change({ chain: { shuffle: { seed: v } } })}
              min={1}
              max={99}
              step={1}
              decimals={0}
              defaultValue={1}
            />
            <label class="gl-toggle">
              <input
                type="checkbox"
                checked={c.shuffle.reseedEachBar}
                onChange={(e) =>
                  change({
                    chain: {
                      shuffle: {
                        reseedEachBar: (e.target as HTMLInputElement).checked,
                      },
                    },
                  })
                }
              />{' '}
              New order every bar
            </label>
          </fieldset>
        )}
        {open('granular') && (
          <fieldset class="gl-panel gl-panel-wide" data-panel="granular">
            <legend>Granular</legend>
            <fieldset class="gl-choice">
              <legend>Mode</legend>
              <label>
                <input
                  type="radio"
                  name={`gl-gmode-${id}`}
                  checked={c.granular.mode === 'cloud'}
                  onChange={() =>
                    change({ chain: { granular: { mode: 'cloud' } } })
                  }
                />{' '}
                Cloud (always on)
              </label>
              <label>
                <input
                  type="radio"
                  name={`gl-gmode-${id}`}
                  checked={c.granular.mode === 'steps'}
                  onChange={() =>
                    change({ chain: { granular: { mode: 'steps' } } })
                  }
                />{' '}
                Freeze steps only (F in the pattern)
              </label>
            </fieldset>
            <div class="gl-controls">
              <Slider
                label="Grain size"
                value={c.granular.sizeMs}
                onChange={(v) => change({ chain: { granular: { sizeMs: v } } })}
                min={5}
                max={500}
                scale="log"
                unit="ms"
                decimals={0}
                defaultValue={80}
              />
              <Slider
                label="Density"
                value={c.granular.density}
                onChange={(v) =>
                  change({ chain: { granular: { density: v } } })
                }
                min={1}
                max={400}
                scale="log"
                format={(v) => `${v.toFixed(0)}/s`}
                defaultValue={40}
              />
              <Slider
                label="Position (how far back)"
                value={c.granular.position}
                onChange={(v) =>
                  change({ chain: { granular: { position: v } } })
                }
                min={0}
                max={1}
                step={0.01}
                format={(v) => `${(v * 2000).toFixed(0)} ms`}
                defaultValue={0}
              />
              <Slider
                label="Scan speed"
                value={c.granular.scan}
                onChange={(v) => change({ chain: { granular: { scan: v } } })}
                min={-2}
                max={2}
                step={0.05}
                format={(v) => `${signed(v, 2)}×`}
                defaultValue={1}
              />
              <Slider
                label="Spray"
                value={c.granular.sprayMs}
                onChange={(v) =>
                  change({ chain: { granular: { sprayMs: v } } })
                }
                min={0}
                max={1000}
                step={5}
                unit="ms"
                decimals={0}
                defaultValue={20}
              />
              <Slider
                label="Pitch"
                value={c.granular.pitchSt}
                onChange={(v) =>
                  change({ chain: { granular: { pitchSt: v } } })
                }
                min={-24}
                max={24}
                step={1}
                format={(v) => `${signed(v, 0)} st`}
                defaultValue={0}
              />
              <Slider
                label="Random pitch"
                value={c.granular.pitchSpreadSt}
                onChange={(v) =>
                  change({ chain: { granular: { pitchSpreadSt: v } } })
                }
                min={0}
                max={12}
                step={0.05}
                format={(v) => `±${v.toFixed(2)} st`}
                defaultValue={0}
              />
              <Slider
                label="Stereo spread"
                value={c.granular.stereoSpread}
                onChange={(v) =>
                  change({ chain: { granular: { stereoSpread: v } } })
                }
                min={0}
                max={1}
                step={0.01}
                unit="pct"
                defaultValue={0.3}
              />
              <Slider
                label="Mix (grains vs dry)"
                value={c.granular.mix}
                onChange={(v) => change({ chain: { granular: { mix: v } } })}
                min={0}
                max={1}
                step={0.01}
                unit="pct"
                defaultValue={1}
              />
              <Slider
                label="Grain level"
                value={c.granular.outputDb}
                onChange={(v) =>
                  change({ chain: { granular: { outputDb: v } } })
                }
                min={-24}
                max={12}
                step={0.5}
                unit="db"
                decimals={1}
                defaultValue={0}
              />
            </div>
            <label class="gl-select">
              Window{' '}
              <select
                value={c.granular.window}
                onChange={(e) =>
                  change({
                    chain: {
                      granular: {
                        window: (e.target as HTMLSelectElement)
                          .value as GrainWindow,
                      },
                    },
                  })
                }
              >
                {GRAIN_WINDOWS.map((w) => (
                  <option key={w} value={w}>
                    {WINDOW_LABELS[w]}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
        )}
        {open('crush') && (
          <fieldset class="gl-panel" data-panel="crush">
            <legend>Bitcrush</legend>
            <Slider
              label="Bits"
              value={c.crush.bits}
              onChange={(v) => change({ chain: { crush: { bits: v } } })}
              min={1}
              max={16}
              step={1}
              decimals={0}
              defaultValue={8}
            />
            <Slider
              label="Sample rate"
              value={c.crush.downsampleHz || 44100}
              onChange={(v) =>
                change({
                  chain: { crush: { downsampleHz: v >= 44100 ? 0 : v } },
                })
              }
              min={500}
              max={44100}
              scale="log"
              format={(v) =>
                v >= 44100 ? 'Off' : `${(v / 1000).toFixed(1)} kHz`
              }
              defaultValue={11025}
            />
          </fieldset>
        )}
        {open('placement') && (
          <fieldset class="gl-panel" data-panel="placement">
            <legend>Placement</legend>
            <label class="gl-toggle">
              <input
                type="checkbox"
                checked={layer}
                onChange={(e) =>
                  change({
                    placement: {
                      layer: (e.target as HTMLInputElement).checked,
                    },
                  })
                }
              />{' '}
              Layer under the dry source
            </label>
            <Slider
              label="Layer level"
              value={pl.layerDb}
              onChange={(v) => change({ placement: { layerDb: v } })}
              min={MIN_LAYER_DB}
              max={MAX_LAYER_DB}
              step={0.5}
              unit="db"
              decimals={1}
              defaultValue={-14}
              disabled={!layer}
            />
            <Slider
              label="High-pass"
              value={pl.hpHz || MIN_HP_HZ}
              onChange={(v) =>
                change({ placement: { hpHz: v <= MIN_HP_HZ ? 0 : v } })
              }
              min={MIN_HP_HZ}
              max={MAX_HP_HZ}
              scale="log"
              format={(v) => (v <= MIN_HP_HZ ? 'Off' : `${v.toFixed(0)} Hz`)}
              defaultValue={400}
              disabled={!layer}
            />
            <Slider
              label="Width"
              value={pl.width}
              onChange={(v) => change({ placement: { width: v } })}
              min={0}
              max={MAX_WIDTH}
              step={0.05}
              format={(v) => (v === 0 ? 'Mono' : `${(v * 100).toFixed(0)}%`)}
              defaultValue={1}
              disabled={!layer}
            />
          </fieldset>
        )}
      </div>

      <div class="gl-player">
        <div class="gl-line">
          <button
            type="button"
            class="gl-play"
            aria-pressed={playing}
            disabled={loading}
            onClick={() => void session.toggle(id, settings)}
          >
            <StableText
              text={
                loading
                  ? PLAY_SIZERS[0]
                  : playing
                    ? PLAY_SIZERS[1]
                    : PLAY_SIZERS[2]
              }
              sizers={PLAY_SIZERS}
            />
          </button>
          <span class="gl-source">
            {settings.source === 'synths'
              ? 'Song A synths stem, 8 bars at 140 bpm'
              : 'One bar of the talking growl at 140 bpm, rendered in your browser'}
          </span>
        </div>
        <div class="gl-line">
          <button
            type="button"
            class="gl-ab"
            aria-pressed={!snap.bypassed}
            data-testid="ab"
            onClick={() => session.setBypass(!snap.bypassed)}
          >
            <StableText
              text={
                snap.bypassed ? AB_TEXT.a : layer ? AB_TEXT.b : AB_TEXT.bInsert
              }
              sizers={AB_SIZERS}
            />
          </button>
          <span
            class="gl-badge"
            data-state={badge.state}
            role="status"
            data-testid="match"
          >
            <StableText text={badge.text} sizers={MATCH_BADGE_SIZERS} />
          </span>
          <span
            class="gl-limiter"
            data-active={limiter < -0.05 ? 'true' : 'false'}
            aria-hidden={limiter < -0.05 ? 'false' : 'true'}
          >
            <StableText
              text={`Limiter ${signed(limiter)} dB`}
              sizers={[LIMITER_SIZER]}
            />
          </span>
        </div>
        <div class="gl-line">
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
          {cfg.advanced && (
            <>
              <Slider
                label="Chain level"
                value={c.levelDb}
                onChange={(v) => change({ chain: { levelDb: v } })}
                min={-24}
                max={6}
                step={0.5}
                unit="db"
                decimals={1}
                defaultValue={0}
              />
              <label class="gl-toggle">
                <input
                  type="checkbox"
                  checked={settings.matching}
                  onChange={(e) =>
                    change({
                      matching: (e.target as HTMLInputElement).checked,
                    })
                  }
                />{' '}
                Loudness matching
              </label>
            </>
          )}
        </div>
        <AudioError message={snap.errorId === id ? snap.error : null} />
      </div>
    </section>
  );
}

function DivisionSelect(props: {
  label: string;
  value: NoteDivision;
  onChange: (v: NoteDivision) => void;
}): JSX.Element {
  return (
    <label class="gl-select">
      {props.label}{' '}
      <select
        value={props.value}
        onChange={(e) =>
          props.onChange((e.target as HTMLSelectElement).value as NoteDivision)
        }
      >
        {STEP_DIVISIONS.map((d) => (
          <option key={d} value={d}>
            {d}
          </option>
        ))}
      </select>
    </label>
  );
}

export default GlitchDemo;
