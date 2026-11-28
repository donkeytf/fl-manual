import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { usesGain } from '../../audio/eq-core';
import { DEFAULT_DYNAMIC_PARAMS } from '../../audio/eq-dynamic-core';
import type { Manifest, Song } from '../../audio/manifest';
import { GainReductionMeter } from '../ui/GainReductionMeter';
import { BandControls, TYPE_LABEL } from './BandControls';
import { DemoTransport } from './DemoTransport';
import { ResponsePlot, type SpectrumLine } from './ResponsePlot';
import { getManifest } from './page-engine';
import {
  MAX_BANDS,
  type PlaygroundBand,
  addBand,
  removeBand,
  updateBand,
} from './playground-model';
import {
  SONG_LABEL,
  type StemSelection,
  describeSelection,
  selectSong,
  stemLabel,
  toggleStem,
} from './stem-selection';
import { useEqDemo } from './useEqDemo';
import './eq.css';

const INITIAL: PlaygroundBand[] = [
  {
    id: 'band-1',
    type: 'highpass',
    frequency: 30,
    q: Math.SQRT1_2,
    gainDb: 0,
    slope: 12,
    enabled: true,
    dynamic: null,
  },
  {
    id: 'band-2',
    type: 'peaking',
    frequency: 250,
    q: 1.4,
    gainDb: -3,
    enabled: true,
    dynamic: null,
  },
  {
    id: 'band-3',
    type: 'peaking',
    frequency: 2500,
    q: 1,
    gainDb: 2,
    enabled: true,
    dynamic: null,
  },
  {
    id: 'band-4',
    type: 'highshelf',
    frequency: 10000,
    q: Math.SQRT1_2,
    gainDb: 2,
    enabled: true,
    dynamic: null,
  },
];

const FALLBACK_SELECTION: StemSelection = {
  song: 'A',
  ids: ['drums_140', 'bass_140', 'synths_140_wet'],
};

/**
 * The lesson's ending playground: up to five bands, draggable on the curve, solo-band listening,
 * a pre/post analyser, one optional dynamic band per peaking band, and a stem picker that keeps
 * Song A (140 bpm) and Song B (150 bpm) apart.
 */
export function EqPlayground(): JSX.Element {
  const [bands, setBands] = useState<PlaygroundBand[]>(INITIAL);
  const [selected, setSelected] = useState<string | null>('band-2');
  const [solo, setSolo] = useState<string | null>(null);
  const [showPre, setShowPre] = useState(true);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [selection, setSelection] = useState<StemSelection>(FALLBACK_SELECTION);
  const demo = useEqDemo({ id: 'eq-playground', selection, bands, solo });

  useEffect(() => {
    getManifest()
      .then(setManifest)
      .catch(() => setManifest(null));
  }, []);

  const sel = bands.find((b) => b.id === selected) ?? null;
  const anyDynamic = bands.some((b) => b.dynamic && b.enabled !== false);
  const live = demo.active && demo.playing;

  const spectra = (): SpectrumLine[] => {
    const s = demo.spectrum();
    if (!s) return [];
    const line = (bins: Float32Array, className: string) => ({
      bins,
      className,
      sampleRate: s.sampleRate,
      fftSize: s.fftSize,
    });
    return showPre
      ? [line(s.pre, 'eq-spec-pre'), line(s.post, 'eq-spec-post')]
      : [line(s.post, 'eq-spec-post')];
  };

  const change = (id: string, patch: Partial<PlaygroundBand>) =>
    setBands((bs) => updateBand(bs, id, patch));

  return (
    <div class="eq-demo eq-playground" data-demo="eq-playground">
      <ResponsePlot
        label="EQ playground curve. Double-click empty space to add a band; drag the numbered handles."
        live={live}
        curve={(f) => demo.response(f, anyDynamic)}
        bandCurves={bands
          .filter((b) => b.enabled !== false)
          .map((b) => ({
            id: b.id,
            fn: (f: Float32Array) => demo.bandResponse(b.id, f),
          }))}
        spectra={spectra}
        selected={selected}
        onSelect={setSelected}
        handles={bands
          .filter((b) => b.enabled !== false)
          .map((b) => ({
            id: b.id,
            label: `Band ${bands.indexOf(b) + 1} (${TYPE_LABEL[b.type]})`,
            frequency: b.frequency,
            gainDb: b.gainDb,
            hasGain: usesGain(b.type),
          }))}
        onDrag={(id, frequency, gainDb) => change(id, { frequency, gainDb })}
        onQ={(id, k) => {
          const b = bands.find((x) => x.id === id);
          if (b) change(id, { q: b.q * k });
        }}
        onAdd={(f) => {
          if (bands.length >= MAX_BANDS) return;
          const next = addBand(bands, f);
          setBands(next);
          setSelected(next[next.length - 1].id);
        }}
        onRemove={(id) => {
          setBands((bs) => removeBand(bs, id));
          if (solo === id) setSolo(null);
          setSelected(null);
        }}
      />

      <div class="eq-row">
        <div class="eq-bandtabs" role="group" aria-label="Bands">
          {bands.map((b, i) => (
            <button
              key={b.id}
              type="button"
              aria-pressed={selected === b.id}
              class={b.enabled === false ? 'is-off' : undefined}
              onClick={() => setSelected(b.id)}
            >
              {i + 1}: {TYPE_LABEL[b.type]}
            </button>
          ))}
          <button
            type="button"
            disabled={bands.length >= MAX_BANDS}
            onClick={() => {
              const next = addBand(bands, 1000);
              setBands(next);
              setSelected(next[next.length - 1].id);
            }}
          >
            + Add band ({bands.length}/{MAX_BANDS})
          </button>
        </div>
        <label class="eq-check">
          <input
            type="checkbox"
            checked={showPre}
            onChange={(e) => setShowPre((e.target as HTMLInputElement).checked)}
          />
          Show the spectrum before the EQ
        </label>
      </div>

      {sel && (
        <div class="eq-group">
          <div class="eq-row">
            <label class="eq-check">
              <input
                type="checkbox"
                checked={sel.enabled !== false}
                onChange={(e) =>
                  change(sel.id, {
                    enabled: (e.target as HTMLInputElement).checked,
                  })
                }
              />
              Band on
            </label>
            <button
              type="button"
              aria-pressed={solo === sel.id}
              onClick={() => setSolo(solo === sel.id ? null : sel.id)}
            >
              {solo === sel.id
                ? 'Solo on: hearing this band only'
                : 'Solo this band'}
            </button>
            {sel.type === 'peaking' && (
              <label class="eq-check">
                <input
                  type="checkbox"
                  checked={!!sel.dynamic}
                  onChange={(e) =>
                    change(sel.id, {
                      dynamic: (e.target as HTMLInputElement).checked
                        ? { ...DEFAULT_DYNAMIC_PARAMS }
                        : null,
                    })
                  }
                />
                Dynamic
              </label>
            )}
            <button
              type="button"
              onClick={() => {
                setBands((bs) => removeBand(bs, sel.id));
                if (solo === sel.id) setSolo(null);
                setSelected(null);
              }}
            >
              Remove band
            </button>
          </div>
          <div class="eq-demo-body">
            <BandControls
              band={sel}
              show={['type', 'frequency', 'gainDb', 'q', 'slope', 'dynamic']}
              onChange={(patch) => change(sel.id, patch)}
            />
            {sel.dynamic && (
              <GainReductionMeter
                label="Band cut"
                rangeDb={-18}
                reductionDb={demo.dynamicGainDb(sel.id)}
              />
            )}
          </div>
        </div>
      )}

      <fieldset class="eq-stems">
        <legend>
          Stems (one song at a time: the two songs have different tempos)
        </legend>
        <div class="eq-row">
          {(['A', 'B'] as Song[]).map((song) => (
            <label key={song} class="eq-check">
              <input
                type="radio"
                name="eq-playground-song"
                checked={selection.song === song}
                disabled={!manifest}
                onChange={() =>
                  manifest && setSelection(selectSong(manifest, song))
                }
              />
              {SONG_LABEL[song]}
            </label>
          ))}
        </div>
        <div class="eq-row">
          {manifest
            ? manifest.stems
                .filter((s) => s.song === selection.song)
                .map((s) => (
                  <label key={s.id} class="eq-check">
                    <input
                      type="checkbox"
                      checked={selection.ids.includes(s.id)}
                      onChange={() =>
                        setSelection(toggleStem(manifest, selection, s.id))
                      }
                    />
                    {stemLabel(s.id)}
                  </label>
                ))
            : 'Loading the stem list…'}
        </div>
      </fieldset>

      <DemoTransport demo={demo} source={describeSelection(selection)} />
    </div>
  );
}
