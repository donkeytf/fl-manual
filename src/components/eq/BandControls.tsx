import type { JSX } from 'preact';
import { useId } from 'preact/hooks';
import { Knob } from '../ui/Knob';
import { Slider } from '../ui/Slider';
import {
  type FilterSlope,
  type FilterType,
  isShelf,
  qToBandwidth,
  usesGain,
} from '../../audio/eq-core';
import {
  DEFAULT_DYNAMIC_PARAMS,
  type DynamicBandParams,
} from '../../audio/eq-dynamic-core';
import type { GraphBand } from '../../audio/eq-graph';
import { GAIN_RANGE_DB, Q_MAX, Q_MIN } from './playground-model';
import './eq.css';

export type BandParam =
  'frequency' | 'gainDb' | 'q' | 'type' | 'slope' | 'dynamic';

export const TYPE_LABEL: Record<FilterType, string> = {
  highpass: 'High-pass',
  lowpass: 'Low-pass',
  lowshelf: 'Low shelf',
  highshelf: 'High shelf',
  peaking: 'Bell',
  notch: 'Notch',
  bandpass: 'Band-pass',
};

export interface BandControlsProps {
  band: GraphBand;
  onChange: (patch: Partial<GraphBand>) => void;
  /** Which controls to show. Default: everything that applies to the band type. */
  show?: BandParam[];
  types?: FilterType[];
  /** Slider limits for frequency (Hz) and gain (dB). */
  freqRange?: [number, number];
  gainRange?: number;
}

function bandwidthText(q: number): string {
  return `Q ${q.toFixed(2)} ≈ ${qToBandwidth(q).toFixed(2)} oct`;
}

export function BandControls(props: BandControlsProps): JSX.Element {
  const { band, onChange } = props;
  const uid = useId();
  const show = new Set<BandParam>(
    props.show ?? ['type', 'frequency', 'gainDb', 'q', 'slope'],
  );
  const hasGain = usesGain(band.type);
  const hasSlope = band.type === 'highpass' || band.type === 'lowpass';
  const qFixed = isShelf(band.type) || (hasSlope && (band.slope ?? 12) > 12);
  const gr = props.gainRange ?? GAIN_RANGE_DB;
  const [fMin, fMax] = props.freqRange ?? [20, 20000];
  const dyn: DynamicBandParams | null = band.dynamic ?? null;
  const setDyn = (patch: Partial<DynamicBandParams>) =>
    onChange({ dynamic: { ...(dyn ?? DEFAULT_DYNAMIC_PARAMS), ...patch } });

  return (
    <div class="eq-controls">
      {show.has('type') && (
        <fieldset class="eq-types">
          <legend>Filter type</legend>
          {(props.types ?? (Object.keys(TYPE_LABEL) as FilterType[])).map(
            (t) => (
              <label key={t}>
                <input
                  type="radio"
                  name={`type-${uid}`}
                  checked={band.type === t}
                  onChange={() => onChange({ type: t })}
                />
                {TYPE_LABEL[t]}
              </label>
            ),
          )}
        </fieldset>
      )}
      <div class="eq-knobs">
        {show.has('frequency') && (
          <Slider
            label="Frequency"
            min={fMin}
            max={fMax}
            scale="log"
            unit="hz"
            decimals={band.frequency >= 1000 ? 2 : 0}
            value={band.frequency}
            onChange={(frequency) => onChange({ frequency })}
          />
        )}
        {show.has('gainDb') && hasGain && (
          <Slider
            label="Gain"
            min={-gr}
            max={gr}
            step={0.5}
            unit="db"
            defaultValue={0}
            value={band.gainDb}
            onChange={(gainDb) => onChange({ gainDb })}
          />
        )}
        {show.has('q') && !qFixed && (
          <Knob
            label="Q"
            min={Q_MIN}
            max={Q_MAX}
            scale="log"
            defaultValue={band.type === 'peaking' ? 1 : Math.SQRT1_2}
            format={bandwidthText}
            value={band.q}
            onChange={(q) => onChange({ q })}
          />
        )}
        {show.has('q') && qFixed && (
          <p class="eq-note eq-qfixed">
            {isShelf(band.type)
              ? 'Shelf slope fixed at S = 1 (Web Audio shelves have no Q).'
              : 'Steeper slopes use fixed Butterworth Q values.'}
          </p>
        )}
      </div>
      {show.has('slope') && hasSlope && (
        <fieldset class="eq-types">
          <legend>Slope</legend>
          {([12, 24, 48] as FilterSlope[]).map((s) => (
            <label key={s}>
              <input
                type="radio"
                name={`slope-${uid}`}
                checked={(band.slope ?? 12) === s}
                onChange={() => onChange({ slope: s })}
              />
              {s} dB/oct
            </label>
          ))}
        </fieldset>
      )}
      {show.has('dynamic') && band.type === 'peaking' && dyn && (
        <div class="eq-knobs eq-dynamic">
          <Slider
            label="Threshold"
            min={-60}
            max={0}
            step={0.5}
            unit="db"
            value={dyn.thresholdDb}
            onChange={(thresholdDb) => setDyn({ thresholdDb })}
          />
          <Knob
            label="Ratio"
            min={1}
            max={20}
            scale="log"
            unit="ratio"
            value={dyn.ratio}
            onChange={(ratio) => setDyn({ ratio })}
          />
          <Knob
            label="Range"
            min={0}
            max={18}
            step={0.5}
            unit="db"
            value={dyn.rangeDb}
            onChange={(rangeDb) => setDyn({ rangeDb })}
          />
          <Knob
            label="Attack"
            min={0.5}
            max={50}
            scale="log"
            unit="ms"
            value={dyn.attackMs}
            onChange={(attackMs) => setDyn({ attackMs })}
          />
          <Knob
            label="Release"
            min={10}
            max={500}
            scale="log"
            unit="ms"
            decimals={0}
            value={dyn.releaseMs}
            onChange={(releaseMs) => setDyn({ releaseMs })}
          />
        </div>
      )}
    </div>
  );
}
