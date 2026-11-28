import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { GraphBand } from '../../audio/eq-graph';
import { Slider } from '../ui/Slider';
import { DemoTransport } from './DemoTransport';
import { ResponsePlot, type SpectrumLine } from './ResponsePlot';
import { describeSelection, type StemSelection } from './stem-selection';
import { useEqDemo } from './useEqDemo';
import './eq.css';

type Listen = 'both' | 'kick' | 'bass';
const KICK = 'kick_140';
const BASS = 'bass_140';
const SELECTION: StemSelection = { song: 'A', ids: [KICK, BASS] };
const NO_BANDS: GraphBand[] = [];
/** dB per frame the captured lines fall back when not refreshed (a slow peak hold). */
const DECAY_DB = 0.15;

/**
 * Masking explorer: Song A kick and bass only (never Song B). Listen to each alone to capture
 * its spectrum, then together; raise the bass and hear the kick's low end disappear.
 */
export function MaskingDemo(): JSX.Element {
  const demo = useEqDemo({
    id: 'eq-masking',
    selection: SELECTION,
    bands: NO_BANDS,
  });
  const [listen, setListen] = useState<Listen>('both');
  const [bassDb, setBassDb] = useState(0);
  const snaps = useRef<{
    kick: Float32Array | null;
    bass: Float32Array | null;
  }>({
    kick: null,
    bass: null,
  });
  const zero = useMemo(
    () => (f: Float32Array) => new Float32Array(f.length),
    [],
  );

  // apply solo and bass level whenever the demo (re)starts or a control changes
  useEffect(() => {
    const e = demo.engine();
    if (!e || !demo.playing) return;
    e.setStemSolo(KICK, listen === 'kick');
    e.setStemSolo(BASS, listen === 'bass');
    e.setStemGainDb(BASS, bassDb);
  }, [demo.active, demo.playing, listen, bassDb]);

  function capture(into: 'kick' | 'bass', bins: Float32Array) {
    let s = snaps.current[into];
    if (!s || s.length !== bins.length) {
      s = new Float32Array(bins.length).fill(-200);
      snaps.current[into] = s;
    }
    for (let i = 0; i < bins.length; i++) {
      s[i] = Math.max(s[i] - DECAY_DB, bins[i]);
    }
  }

  const spectra = (): SpectrumLine[] => {
    const s = demo.spectrum();
    if (!s) return [];
    if (listen !== 'both') capture(listen, s.post);
    const line = (bins: Float32Array, className: string): SpectrumLine => ({
      bins,
      className,
      sampleRate: s.sampleRate,
      fftSize: s.fftSize,
    });
    const out = [line(s.post, 'eq-spec-post')];
    if (snaps.current.kick) out.push(line(snaps.current.kick, 'eq-spec-kick'));
    if (snaps.current.bass) out.push(line(snaps.current.bass, 'eq-spec-bass'));
    return out;
  };

  return (
    <div class="eq-demo" data-demo="eq-masking">
      <ResponsePlot
        label="Spectrum of the Song A kick and bass, with captured kick-only and bass-only lines"
        curve={zero}
        live={demo.active && demo.playing}
        spectra={spectra}
      />
      <ul class="eq-legend" aria-label="Plot legend">
        <li class="eq-legend-post">What you hear now</li>
        <li class="eq-legend-kick">Kick alone (captured)</li>
        <li class="eq-legend-bass">Bass alone (captured)</li>
      </ul>
      <div class="eq-demo-body">
        <fieldset class="eq-types">
          <legend>Listen to</legend>
          {(
            [
              ['kick', 'Kick only'],
              ['bass', 'Bass only'],
              ['both', 'Both'],
            ] as const
          ).map(([v, label]) => (
            <label key={v}>
              <input
                type="radio"
                name="eq-masking-listen"
                checked={listen === v}
                onChange={() => setListen(v)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <Slider
          label="Bass level"
          min={-12}
          max={12}
          step={0.5}
          unit="db"
          defaultValue={0}
          value={bassDb}
          onChange={setBassDb}
        />
        <button
          type="button"
          onClick={() => {
            snaps.current = { kick: null, bass: null };
          }}
        >
          Clear captured lines
        </button>
      </div>
      <DemoTransport
        demo={demo}
        source={describeSelection(SELECTION)}
        showAB={false}
      />
    </div>
  );
}
