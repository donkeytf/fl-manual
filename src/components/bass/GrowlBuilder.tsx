/**
 * The growl builder (a Preact island, used with client:visible):
 *
 *   <GrowlBuilder client:visible demo="formant" />
 *
 * `demo` picks the section configuration in demos.ts. Every demo plays the whole bass chain
 * (FM -> distortion -> formant -> comb -> low-pass, then the sub split), synthesised live at
 * 140 bpm, and shares one engine (shared-session.ts); only one demo plays at a time.
 *
 * Fixed layout: the strip always lists every block, every changing text is a StableText (block
 * states, match badges, buttons), readouts have fixed widths, the "listen for" slot is as tall
 * as its longest note from the start, and the block panels never change order, so nothing
 * moves when you play, toggle or pick a preset.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { CombMode } from '../../audio/bass-comb-core';
import { COMB_MODES } from '../../audio/bass-comb-core';
import {
  DISTORTION_MODES,
  type DistortionMode,
} from '../../audio/bass-distortion-core';
import { midiToHz } from '../../audio/synth-core';
import { AudioError } from '../ui/AudioError';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { DEMO_CONFIGS, type DemoId, initialSettings } from './demos';
import {
  BLOCK_BADGE_SIZERS,
  BLOCK_BADGE,
  TOTAL_BADGE_SIZERS,
  badgeState,
  blockBadge,
  totalBadge,
} from './match';
import {
  BLOCK_IDS,
  BLOCK_INFO,
  BLOCK_SHORT,
  type BlockId,
  COMB_MODE_LABELS,
  DISTORTION_MODE_LABELS,
  type GrowlPreset,
  type GrowlSettings,
  type NumericControl,
  type SettingsPatch,
  applySettings,
  blockName,
  bypassPatch,
  controlsFor,
  isBypassed,
} from './model';
import {
  LFO_DIVISIONS,
  type LfoDivision,
  PLAY_NOTES,
  lfoDivisionLabel,
} from './riff';
import type { GrowlSession, Readouts, SessionSnapshot } from './session';
import { getGrowlSession } from './shared-session';
import './growl.css';

export interface GrowlBuilderProps {
  demo: DemoId;
  /** Dependency injection for tests. */
  session?: GrowlSession;
}

const STATE_SIZERS = ['On', 'Bypassed'] as const;
const RIFF_SIZERS = ['Starting…', 'Stop riff', 'Play riff (140 bpm)'] as const;
const SOURCE_LABEL = 'Synthesised live, 140 bpm (no song stems)';

export function abText(block: BlockId, on: boolean): string {
  return on
    ? `Hearing: B (with ${BLOCK_SHORT[block]})`
    : `Hearing: A (${BLOCK_SHORT[block]} bypassed)`;
}

const AB_NONE = 'A/B: toggle a block first';
/** Every A/B text, so the button keeps one width when the compared block changes. */
const AB_SIZERS = [
  AB_NONE,
  ...BLOCK_IDS.flatMap((b) => [abText(b, true), abText(b, false)]),
];

function useSnapshot(session: GrowlSession): SessionSnapshot {
  const [snap, setSnap] = useState(session.getSnapshot());
  useEffect(() => {
    setSnap(session.getSnapshot());
    return session.subscribe(() => setSnap(session.getSnapshot()));
  }, [session]);
  return snap;
}

function listenLine(p: GrowlPreset): JSX.Element {
  return (
    <>
      <strong>{p.label}:</strong> {p.listenFor}
    </>
  );
}

export function GrowlBuilder(props: GrowlBuilderProps): JSX.Element {
  const config = DEMO_CONFIGS[props.demo];
  if (!config) throw new Error(`Unknown growl builder demo "${props.demo}".`);
  const id = props.demo;
  const session = useMemo(
    () => props.session ?? getGrowlSession(),
    [props.session],
  );
  const initial = useMemo(
    () => ({
      ...initialSettings(id),
      // the playground compares the block you toggle; nothing until then
      compare: config.advanced ? null : config.compare,
    }),
    [id, config.compare, config.advanced],
  );
  const [settings, setSettings] = useState<GrowlSettings>(initial);
  const [presetId, setPresetId] = useState<string | null>(config.initial);
  const [lastPresetId, setLastPresetId] = useState<string>(config.initial);
  const snap = useSnapshot(session);
  const mine = snap.owner === id && snap.status === 'on';
  const starting = snap.status === 'starting';
  const [live, setLive] = useState<Readouts | null>(null);
  const [held, setHeld] = useState<number | null>(null);

  useEffect(() => {
    if (!mine) {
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
  }, [mine, session, id]);

  const presets = config.groups.flatMap((g) => [...g.presets]);
  const shown = presets.find((p) => p.id === lastPresetId);

  const commit = (next: GrowlSettings, reset: boolean, from: string | null) => {
    setSettings(next);
    setPresetId(from);
    session.update(id, next, { reset });
  };
  const apply = (patch: SettingsPatch, reset = false) =>
    commit(applySettings(settings, patch), reset, null);
  const choosePreset = (p: GrowlPreset) => {
    setLastPresetId(p.id);
    // a section keeps comparing its block; the playground compares nothing until you toggle one
    commit(
      { ...p.settings, compare: config.advanced ? null : settings.compare },
      true,
      p.id,
    );
  };
  // In the playground the block you toggle becomes the compared (matched) one; in a section
  // demo it is always the section's block.
  const toggle = (b: BlockId) =>
    apply({
      ...bypassPatch(b, !isBypassed(settings, b)),
      ...(config.advanced ? { compare: b } : {}),
    });
  const target = settings.compare;

  // matched-bypass badges: only the compared block is matched; the others are plain bypasses
  const blockMatch = (b: BlockId) => (mine && live ? live.blocks[b] : null);
  const stateOf = (b: BlockId) => badgeState(blockMatch(b), settings.matching);
  const total = target ? stateOf(target) : 'idle';
  const rowBadge = (b: BlockId) =>
    b !== target && settings.matching
      ? BLOCK_BADGE.plain
      : blockBadge(stateOf(b), blockMatch(b)?.trimDb ?? 0);
  const limiting = mine && live !== null && live.limiterDb < -0.1;

  const renderSlider = (c: NumericControl) => (
    <Slider
      key={c.key}
      label={c.label}
      value={c.get(settings)}
      onChange={(v) => apply(c.patch(v, settings))}
      min={c.min}
      max={c.max}
      step={c.step}
      scale={c.scale}
      unit={c.unit}
      decimals={c.decimals}
      format={c.format}
      defaultValue={c.get(initial)}
    />
  );

  const radios = <T extends string>(
    legend: string,
    name: string,
    values: readonly T[],
    current: T,
    label: (v: T) => string,
    patch: (v: T) => SettingsPatch,
  ) => (
    <fieldset class="gb-choice">
      <legend>{legend}</legend>
      {values.map((v) => (
        <label key={v}>
          <input
            type="radio"
            name={`${id}-${name}`}
            value={v}
            checked={current === v}
            onChange={() => apply(patch(v), true)}
          />{' '}
          {label(v)}
        </label>
      ))}
    </fieldset>
  );

  const renderChoices = (b: BlockId): JSX.Element | null => {
    if (b === 'distortion')
      return radios<DistortionMode>(
        'Mode',
        'dist-mode',
        DISTORTION_MODES,
        settings.chain.distortion.mode,
        (m) => DISTORTION_MODE_LABELS[m],
        (mode) => ({ chain: { distortion: { mode } } }),
      );
    if (b === 'formant')
      return radios<LfoDivision>(
        'Vowel LFO rate (synced to 140 bpm)',
        'lfo',
        LFO_DIVISIONS,
        settings.lfo,
        (d) => lfoDivisionLabel(d),
        (lfo) => ({ lfo }),
      );
    if (b === 'comb')
      return radios<CombMode>(
        'Mode',
        'comb-mode',
        COMB_MODES,
        settings.chain.comb.mode,
        (m) => COMB_MODE_LABELS[m],
        (mode) => ({ chain: { comb: { mode } } }),
      );
    return null;
  };

  const nameId = (b: BlockId) => `gb-${id}-${b}-name`;
  const compareOn = target ? !isBypassed(settings, target) : false;

  const press = (midi: number) => {
    setHeld(midi);
    void session.noteOn(id, settings, midiToHz(midi));
  };
  const release = (midi: number) => {
    setHeld((h) => (h === midi ? null : h));
    session.noteOff(id);
  };

  return (
    <section
      class="gb-demo not-content"
      aria-label={`Demo: ${config.title}`}
      data-demo={id}
    >
      <header class="gb-head">
        <strong>{config.title}</strong>
      </header>

      <ol class="gb-strip" aria-label="Blocks, in signal order">
        {BLOCK_IDS.map((b, i) => {
          const on = !isBypassed(settings, b);
          return (
            <li
              key={b}
              class="gb-row"
              data-block={b}
              data-bypassed={!on}
              data-focus={(config.focus as readonly BlockId[]).includes(b)}
            >
              <span class="gb-pos" aria-hidden="true">
                {b === 'sub' ? '∥' : i + 1}
              </span>
              <span class="gb-name" id={nameId(b)}>
                {blockName(b)}
              </span>
              <span
                class="gb-badge"
                data-state={b === target ? stateOf(b) : 'plain'}
                data-testid={`match-${b}`}
              >
                <StableText text={rowBadge(b)} sizers={BLOCK_BADGE_SIZERS} />
              </span>
              <button
                type="button"
                class="gb-onoff"
                aria-pressed={on}
                aria-labelledby={nameId(b)}
                data-testid={`toggle-${b}`}
                onClick={() => toggle(b)}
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

      <div class="gb-presets" role="group" aria-label="Presets">
        {config.groups.map((g, gi) => (
          <div key={gi} class="gb-preset-group">
            {g.label && <span class="gb-group-label">{g.label}:</span>}
            {g.presets.map((p) => (
              <button
                key={p.id}
                type="button"
                class="gb-preset"
                aria-pressed={presetId === p.id}
                onClick={() => choosePreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div class="gb-listen-slot" data-testid="listen-slot">
        {shown && (
          <p class="gb-listen" data-stale={presetId !== shown.id}>
            {listenLine(shown)}
          </p>
        )}
        {presets.map((p) => (
          <p key={p.id} class="gb-listen gb-listen-sizer" aria-hidden="true">
            {listenLine(p)}
          </p>
        ))}
      </div>

      <div class="gb-panels">
        {BLOCK_IDS.filter((b) =>
          (config.focus as readonly BlockId[]).includes(b),
        ).map((b) => (
          <fieldset
            key={b}
            class="gb-panel"
            data-block={b}
            data-bypassed={isBypassed(settings, b)}
          >
            <legend>
              {blockName(b)}{' '}
              <span class="gb-dim">
                <StableText
                  text={isBypassed(settings, b) ? '(bypassed)' : '(on)'}
                  sizers={['(bypassed)', '(on)']}
                />
              </span>
            </legend>
            <p class="gb-what">{BLOCK_INFO[b].what}</p>
            {renderChoices(b)}
            <div class="gb-controls">{controlsFor(b).map(renderSlider)}</div>
            <p class="gb-block-listen">
              <strong>Listen for:</strong> {BLOCK_INFO[b].listenFor}
            </p>
          </fieldset>
        ))}
      </div>

      <div class="gb-player">
        <div class="gb-line">
          <button
            type="button"
            class="gb-riff"
            aria-pressed={mine && snap.riff}
            disabled={starting}
            onClick={() => void session.toggleRiff(id, settings)}
          >
            <StableText
              text={
                starting
                  ? RIFF_SIZERS[0]
                  : mine && snap.riff
                    ? RIFF_SIZERS[1]
                    : RIFF_SIZERS[2]
              }
              sizers={RIFF_SIZERS}
            />
          </button>
          <span class="gb-source">{SOURCE_LABEL}</span>
        </div>
        <div class="gb-line" role="group" aria-label="Hold a note to play it">
          <span class="gb-dim">Hold:</span>
          {PLAY_NOTES.map((n) => (
            <button
              key={n.midi}
              type="button"
              class="gb-note"
              aria-pressed={held === n.midi}
              onPointerDown={(e) => {
                (e.currentTarget as HTMLElement).setPointerCapture?.(
                  e.pointerId,
                );
                press(n.midi);
              }}
              onPointerUp={() => release(n.midi)}
              onPointerCancel={() => release(n.midi)}
              onKeyDown={(e) => {
                if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                  e.preventDefault();
                  press(n.midi);
                }
              }}
              onKeyUp={(e) => {
                if (e.key === ' ' || e.key === 'Enter') release(n.midi);
              }}
              onBlur={() => held === n.midi && release(n.midi)}
            >
              {n.label}
            </button>
          ))}
        </div>
        <div class="gb-line">
          <button
            type="button"
            class="gb-ab"
            aria-pressed={compareOn}
            data-testid="ab"
            disabled={!target}
            onClick={() => target && toggle(target)}
          >
            <StableText
              text={target ? abText(target, compareOn) : AB_NONE}
              sizers={AB_SIZERS}
            />
          </button>
          <span
            class="gb-badge gb-total"
            data-state={total}
            role="status"
            data-testid="matched"
          >
            <StableText
              text={totalBadge(total, target)}
              sizers={TOTAL_BADGE_SIZERS}
            />
          </span>
        </div>
        <div class="gb-line">
          {config.advanced && (
            <label class="gb-toggle">
              <input
                type="checkbox"
                checked={settings.matching}
                onChange={(e) =>
                  apply({ matching: e.currentTarget.checked }, true)
                }
              />{' '}
              Loudness matching
            </label>
          )}
          {config.advanced && controlsFor('output').map(renderSlider)}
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
          class="gb-note-text gb-limiter"
          data-active={limiting}
          aria-hidden={!limiting}
          data-testid="limiter-note"
        >
          Safety limiter is reducing the output by{' '}
          <span class="gb-num">
            {limiting ? (-live!.limiterDb).toFixed(1) : '0.0'}
          </span>{' '}
          dB.
        </p>
        <AudioError message={snap.owner === id ? snap.error : null} />
      </div>
    </section>
  );
}

export default GrowlBuilder;
