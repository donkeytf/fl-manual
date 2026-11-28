import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import {
  combinedPhase,
  combinedResponseDb,
  logFrequencies,
  normalizeForWebAudio,
} from '../../audio/eq-core';
import type { GraphBand } from '../../audio/eq-graph';
import { BandControls } from './BandControls';
import { ResponsePlot } from './ResponsePlot';
import { FREQ_GRID, FREQ_MAX, FREQ_MIN, freqToX } from './plot-scale';
import { clampBand } from './playground-model';
import './eq.css';

const FS = 44100;
const W = 640;
const H = 140;
const PAD_L = 34;
const PW = W - PAD_L - 6;
const PH = H - 24;

/** Phase path in degrees (-180..180). The line breaks where the phase wraps around. */
function phasePath(freqs: Float32Array, rad: Float64Array): string {
  let d = '';
  let prev: number | null = null;
  freqs.forEach((f, i) => {
    const deg = (rad[i] * 180) / Math.PI;
    const x = (PAD_L + freqToX(f, PW)).toFixed(1);
    const y = (6 + ((180 - deg) / 360) * PH).toFixed(1);
    d += `${prev === null || Math.abs(deg - prev) > 180 ? 'M' : 'L'}${x} ${y}`;
    prev = deg;
  });
  return d;
}

/**
 * Deep-dive visual (no audio): the magnitude and the phase of one filter, computed with
 * eq-core (the same maths the native nodes use).
 */
export function PhasePlot(): JSX.Element {
  const [band, setBand] = useState<GraphBand>({
    id: 'p',
    type: 'highpass',
    frequency: 100,
    q: Math.SQRT1_2,
    gainDb: 0,
    slope: 12,
  });
  const freqs = useMemo(() => logFrequencies(240, FREQ_MIN, FREQ_MAX), []);
  const playable = normalizeForWebAudio(band);
  const phase = combinedPhase([playable], freqs, FS);

  return (
    <div class="eq-demo" data-demo="eq-phase">
      <ResponsePlot
        label="Magnitude of the chosen filter"
        curve={(f) => Float32Array.from(combinedResponseDb([playable], f, FS))}
      />
      <div class="eq-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Phase of the chosen filter, -180 to +180 degrees"
        >
          <rect class="eq-plot-bg" x={PAD_L} y={6} width={PW} height={PH} />
          <g class="eq-grid" aria-hidden="true">
            {FREQ_GRID.map((f) => (
              <g key={f}>
                <line
                  x1={PAD_L + freqToX(f, PW)}
                  x2={PAD_L + freqToX(f, PW)}
                  y1={6}
                  y2={6 + PH}
                />
                <text x={PAD_L + freqToX(f, PW)} y={H - 4} text-anchor="middle">
                  {f >= 1000 ? `${f / 1000}k` : f}
                </text>
              </g>
            ))}
            {[180, 90, 0, -90, -180].map((deg) => (
              <g key={deg}>
                <line
                  x1={PAD_L}
                  x2={PAD_L + PW}
                  y1={6 + ((180 - deg) / 360) * PH}
                  y2={6 + ((180 - deg) / 360) * PH}
                  class={deg === 0 ? 'eq-zero' : undefined}
                />
                <text
                  x={PAD_L - 4}
                  y={9 + ((180 - deg) / 360) * PH}
                  text-anchor="end"
                >
                  {deg}°
                </text>
              </g>
            ))}
          </g>
          <path class="eq-curve eq-phase" d={phasePath(freqs, phase)} />
        </svg>
      </div>
      <BandControls
        band={band}
        types={[
          'highpass',
          'lowpass',
          'peaking',
          'lowshelf',
          'highshelf',
          'notch',
        ]}
        onChange={(patch) => setBand((b) => clampBand({ ...b, ...patch }))}
      />
    </div>
  );
}
