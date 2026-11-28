import type { JSX } from 'preact';
import { gainComputerDb } from '../../audio/compressor-core';
import type { CompressionSettings } from './logic';

const W = 240;
const H = 240;
const PAD = 30;
const MIN = -60;
const MAX = 0;

const px = (db: number) => PAD + ((db - MIN) / (MAX - MIN)) * (W - PAD - 8);
const py = (db: number) => H - PAD - ((db - MIN) / (MAX - MIN)) * (H - PAD - 8);

/** The compressor's static input/output curve (the gain computer), against the 1:1 line. */
export function transferPath(p: CompressionSettings): string {
  const pts: string[] = [];
  for (let x = MIN; x <= MAX; x += 1) {
    const y = gainComputerDb(x, p.thresholdDb, p.ratio, p.kneeDb);
    pts.push(
      `${pts.length === 0 ? 'M' : 'L'}${px(x).toFixed(1)} ${py(y).toFixed(1)}`,
    );
  }
  return pts.join(' ');
}

export function TransferPlot(props: {
  settings: CompressionSettings;
  label: string;
}): JSX.Element {
  const { settings } = props;
  const ticks = [-60, -48, -36, -24, -12, 0];
  return (
    <svg
      class="ear-transfer"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={props.label}
    >
      <rect
        class="eq-plot-bg"
        x={PAD}
        y={8}
        width={W - PAD - 8}
        height={H - PAD - 8}
      />
      <g class="eq-grid" aria-hidden="true">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={px(t)} x2={px(t)} y1={8} y2={H - PAD} />
            <line x1={PAD} x2={W - 8} y1={py(t)} y2={py(t)} />
            <text x={px(t)} y={H - PAD + 12} text-anchor="middle">
              {t}
            </text>
            <text x={PAD - 4} y={py(t) + 3} text-anchor="end">
              {t}
            </text>
          </g>
        ))}
        <text x={W / 2} y={H - 4} text-anchor="middle">
          input (dB)
        </text>
      </g>
      <path
        class="eq-ghost"
        d={`M${px(MIN)} ${py(MIN)} L${px(MAX)} ${py(MAX)}`}
      />
      <line
        class="ear-threshold"
        x1={px(settings.thresholdDb)}
        x2={px(settings.thresholdDb)}
        y1={8}
        y2={H - PAD}
      />
      <path class="eq-curve" d={transferPath(settings)} />
    </svg>
  );
}
