import type { JSX } from 'preact';
import { useEffect, useId, useMemo, useState } from 'preact/hooks';
import { Slider } from '../ui/Slider';
import { IrScope } from './IrScope';
import { TapEditor, THREE_ECHOES } from './TapEditor';
import { PlayerBar } from './PlayerBar';
import { SAMPLE_RATE, player, type SourceId } from './player';
import {
  buildIr,
  DEFAULT_IR_PARAMS,
  IR_KIND_LABELS,
  type IrKind,
  type IrParams,
} from '../../audio/convolution-presets';
import { directMacsPerSecond } from '../../audio/convolution-core';
import './convolution.css';

export type ControlId =
  | 'delay'
  | 'repeats'
  | 'feedback'
  | 'rt60'
  | 'preDelay'
  | 'damping'
  | 'roomSize'
  | 'maxLength'
  | 'comb'
  | 'draw';

/** Which controls make sense for which IR kind. */
export const RELEVANT: Record<IrKind, ControlId[]> = {
  identity: [],
  echo: ['delay', 'repeats', 'feedback', 'maxLength'],
  room: ['roomSize', 'rt60', 'preDelay', 'damping', 'maxLength'],
  tail: ['rt60', 'preDelay', 'damping', 'maxLength'],
  reverse: ['rt60', 'damping', 'maxLength'],
  comb: ['comb', 'feedback', 'maxLength'],
  drawn: ['draw'],
};

export interface ConvolutionLabProps {
  /** Unique per demo on a page; the shared engine plays one demo at a time. */
  id: string;
  /** IR kinds the visitor can pick. One kind = no picker. */
  kinds: IrKind[];
  /** Restrict the visible controls (default: everything that is relevant to the chosen kind). */
  controls?: ControlId[];
  initial?: Partial<IrParams>;
  defaultSource?: SourceId;
  defaultMix?: number;
  /** Show the direct-form cost readout (IR length vs CPU). */
  showCost?: boolean;
  /** Show the measured RT60 under the IR plot. */
  showRt60?: boolean;
}

const fmtSeconds = (v: number) => `${v.toFixed(2)} s`;
const fmtCount = (n: number): string =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} billion`
    : `${(n / 1e6).toFixed(0)} million`;

/** Quiet time before a changed IR is sent to the audio engine. */
export const IR_DEBOUNCE_MS = 80;

export default function ConvolutionLab(
  props: ConvolutionLabProps,
): JSX.Element {
  const { id } = props;
  const pickerId = useId();
  const [params, setParams] = useState<IrParams>({
    ...DEFAULT_IR_PARAMS,
    ...props.initial,
    kind: props.initial?.kind ?? props.kinds[0],
    taps: props.initial?.taps ?? THREE_ECHOES.slice(),
  });
  const [mix, setMix] = useState(props.defaultMix ?? 0.5);
  const [source, setSource] = useState<SourceId>(
    props.defaultSource ?? 'vocal-b',
  );
  const patch = (p: Partial<IrParams>) =>
    setParams((old) => ({ ...old, ...p }));

  const ir = useMemo(() => buildIr(params, SAMPLE_RATE), [params]);

  // Push changes to the engine when this demo is the one playing (ignored otherwise).
  // Debounced: every IR change builds a new ConvolverNode, so a slider drag must not rebuild per tick.
  useEffect(() => {
    const t = setTimeout(() => player.setIr(id, ir), IR_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [id, ir]);
  useEffect(() => {
    player.setMix(id, mix);
  }, [id, mix]);

  const visible = (c: ControlId) =>
    RELEVANT[params.kind].includes(c) && (props.controls?.includes(c) ?? true);

  return (
    <div class="cv-lab fl-demo">
      {props.kinds.length > 1 && (
        <div class="cv-row">
          <label for={pickerId}>Impulse response </label>
          <select
            id={pickerId}
            value={params.kind}
            onChange={(e) => patch({ kind: e.currentTarget.value as IrKind })}
          >
            {props.kinds.map((k) => (
              <option key={k} value={k}>
                {IR_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
      )}

      <IrScope
        ir={ir}
        sampleRate={SAMPLE_RATE}
        showRt60={
          props.showRt60 ?? (params.kind === 'tail' || params.kind === 'room')
        }
      />

      {props.showCost && (
        <p class="cv-readout" data-testid="cost">
          A direct-form convolver would need about{' '}
          <strong>
            {fmtCount(directMacsPerSecond(ir.length, SAMPLE_RATE))}
          </strong>{' '}
          multiply-adds per second for this IR (
          {ir.length.toLocaleString('en-US')} samples ×{' '}
          {SAMPLE_RATE.toLocaleString('en-US')} per second).
        </p>
      )}

      <div class="cv-controls">
        {visible('delay') && (
          <Slider
            label="Delay"
            value={params.delayMs}
            onChange={(v) => patch({ delayMs: v })}
            min={20}
            max={600}
            step={5}
            unit="ms"
            decimals={0}
            defaultValue={250}
          />
        )}
        {visible('repeats') && (
          <Slider
            label="Repeats"
            value={params.repeats}
            onChange={(v) => patch({ repeats: Math.round(v) })}
            min={1}
            max={8}
            step={1}
            decimals={0}
            defaultValue={4}
          />
        )}
        {visible('feedback') && (
          <Slider
            label={params.kind === 'comb' ? 'Ring (feedback)' : 'Feedback'}
            value={params.feedback}
            onChange={(v) => patch({ feedback: v })}
            min={0.1}
            max={0.9}
            step={0.05}
            unit="pct"
            defaultValue={0.5}
          />
        )}
        {visible('comb') && (
          <Slider
            label="Pitch"
            value={params.combHz}
            onChange={(v) => patch({ combHz: v })}
            min={60}
            max={1000}
            scale="log"
            unit="hz"
            decimals={0}
            defaultValue={220}
          />
        )}
        {visible('roomSize') && (
          <Slider
            label="Room size"
            value={params.roomSize}
            onChange={(v) => patch({ roomSize: v })}
            min={0.5}
            max={3}
            step={0.1}
            format={(v) => `${v.toFixed(1)}×`}
            defaultValue={1}
          />
        )}
        {visible('rt60') && (
          <Slider
            label="RT60 (tail length)"
            value={params.rt60}
            onChange={(v) => patch({ rt60: v })}
            min={0.2}
            max={4}
            step={0.05}
            format={fmtSeconds}
            defaultValue={1.2}
          />
        )}
        {visible('preDelay') && (
          <Slider
            label="Pre-delay"
            value={params.preDelayMs}
            onChange={(v) => patch({ preDelayMs: v })}
            min={0}
            max={150}
            step={1}
            unit="ms"
            decimals={0}
            defaultValue={0}
          />
        )}
        {visible('damping') && (
          <Slider
            label="Damping (darker tail)"
            value={params.damping}
            onChange={(v) => patch({ damping: v })}
            min={0}
            max={0.95}
            step={0.05}
            unit="pct"
            defaultValue={0.4}
          />
        )}
        {visible('maxLength') && (
          <Slider
            label="IR length (cut off)"
            value={params.maxLengthS}
            onChange={(v) => patch({ maxLengthS: v })}
            min={0.1}
            max={4}
            step={0.05}
            format={fmtSeconds}
            defaultValue={4}
          />
        )}
      </div>

      {visible('draw') && (
        <TapEditor taps={params.taps} onChange={(taps) => patch({ taps })} />
      )}

      <PlayerBar
        id={id}
        source={source}
        onSource={(s) => {
          setSource(s);
          void player.setSource(id, s);
        }}
        mix={mix}
        onMix={setMix}
        getIr={() => ir}
      />
    </div>
  );
}
