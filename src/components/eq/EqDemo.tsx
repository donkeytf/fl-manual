import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type { Song } from '../../audio/manifest';
import { type FilterType, usesGain } from '../../audio/eq-core';
import type { GraphBand } from '../../audio/eq-graph';
import { GainReductionMeter } from '../ui/GainReductionMeter';
import { BandControls, type BandParam, TYPE_LABEL } from './BandControls';
import { DemoTransport } from './DemoTransport';
import { type PlotRegion, ResponsePlot } from './ResponsePlot';
import { clampBand } from './playground-model';
import { describeSelection, type StemSelection } from './stem-selection';
import { useEqDemo } from './useEqDemo';
import './eq.css';

export interface ControlGroup {
  band: string;
  show: BandParam[];
  title?: string;
  types?: FilterType[];
  freqRange?: [number, number];
  gainRange?: number;
}

export interface EqDemoProps {
  id: string;
  label: string;
  song: Song;
  stems: string[];
  bands: GraphBand[];
  controls: ControlGroup[];
  presets?: { label: string; bands: GraphBand[] }[];
  regions?: PlotRegion[];
  analyser?: boolean;
  allowMatchToggle?: boolean;
  /** Band id whose live dynamic cut is metered and drawn against its static curve. */
  dynamicBand?: string;
  range?: number;
}

/** One lesson demo: a few bands, their controls, the live curve, and the engine transport. */
export function EqDemo(props: EqDemoProps): JSX.Element {
  const [bands, setBands] = useState<GraphBand[]>(props.bands);
  const selection: StemSelection = useMemo(
    () => ({ song: props.song, ids: props.stems }),
    [props.song, props.stems.join(',')],
  );
  const demo = useEqDemo({ id: props.id, selection, bands });
  const update = (id: string, patch: Partial<GraphBand>) =>
    setBands((bs) =>
      bs.map((b) => (b.id === id ? clampBand({ ...b, ...patch }) : b)),
    );
  const draggable = new Set(
    props.controls
      .filter((c) => c.show.includes('frequency'))
      .map((c) => c.band),
  );
  const dyn = props.dynamicBand
    ? bands.find((b) => b.id === props.dynamicBand && b.dynamic)
    : undefined;
  const live = demo.active && demo.playing && (!!props.analyser || !!dyn);

  return (
    <div class="eq-demo" data-demo={props.id}>
      <ResponsePlot
        label={props.label}
        range={props.range}
        regions={props.regions}
        live={live}
        curve={(f) => demo.response(f, !!dyn)}
        ghost={dyn ? (f) => demo.response(f, false) : undefined}
        spectra={
          props.analyser
            ? () => {
                const s = demo.spectrum();
                return s
                  ? [
                      {
                        bins: s.post,
                        sampleRate: s.sampleRate,
                        fftSize: s.fftSize,
                        className: 'eq-spec-post',
                      },
                    ]
                  : [];
              }
            : undefined
        }
        handles={bands
          .filter((b) => draggable.has(b.id) && b.enabled !== false)
          .map((b) => ({
            id: b.id,
            label: TYPE_LABEL[b.type],
            frequency: b.frequency,
            gainDb: b.gainDb,
            hasGain: usesGain(b.type),
          }))}
        onDrag={(id, frequency, gainDb) => update(id, { frequency, gainDb })}
        onQ={(id, k) => {
          const b = bands.find((x) => x.id === id);
          if (b) update(id, { q: b.q * k });
        }}
      />
      {props.presets && (
        <div class="eq-presets" role="group" aria-label="Presets">
          {props.presets.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => setBands(p.bands)}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
      <div class="eq-demo-body">
        {props.controls.map((c) => {
          const b = bands.find((x) => x.id === c.band);
          if (!b) return null;
          return (
            <div class="eq-group" key={c.band}>
              {c.title && <p class="eq-group-title">{c.title}</p>}
              <BandControls
                band={b}
                show={c.show}
                types={c.types}
                freqRange={c.freqRange}
                gainRange={c.gainRange}
                onChange={(patch) => update(b.id, patch)}
              />
            </div>
          );
        })}
        {dyn && (
          <GainReductionMeter
            label="Band cut"
            rangeDb={-18}
            reductionDb={demo.dynamicGainDb(dyn.id)}
          />
        )}
      </div>
      {dyn && !demo.dynamicAvailable && (
        <p class="eq-error" role="alert">
          The dynamic band could not load its detector, so it is playing as a
          static bell.
        </p>
      )}
      <DemoTransport
        demo={demo}
        source={describeSelection(selection)}
        allowMatchToggle={props.allowMatchToggle}
      />
    </div>
  );
}
