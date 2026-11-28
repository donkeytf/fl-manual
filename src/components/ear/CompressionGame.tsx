import type { JSX } from 'preact';
import { createCompressorNode } from '../../audio/compressor';
import { TransferPlot } from './TransferPlot';
import { EarGame, type EarGameSpec } from './EarGame';
import {
  COMPRESSION_LEVELS,
  type CompressionMode,
  type CompressionRound,
  generateCompressionRound,
} from './logic';

const MODES = [
  { value: 'detect', label: 'Compressed or not?' },
  { value: 'ratio', label: 'Which ratio?' },
];

const ratioText = (r: number) => `${r}:1`;
const minus = (n: number) => String(n).replace('-', '−');

const spec: EarGameSpec<CompressionRound> = {
  id: 'ear-compression',
  title: 'Compressed or not?',
  intro:
    'The same stem plays as A and B, loudness-matched. In "Compressed or not?" one of them is compressed: pick which. In "Which ratio?" A is the original and B is compressed: pick the ratio.',
  modes: MODES,
  async createRig(ctx) {
    const handle = await createCompressorNode(ctx, { lookaheadMs: 5 });
    return {
      processor: handle,
      apply: (round) =>
        handle.setParams({
          thresholdDb: round.params.thresholdDb,
          ratio: round.params.ratio,
          kneeDb: round.params.kneeDb,
          attackMs: round.params.attackMs,
          releaseMs: round.params.releaseMs,
          makeupDb: 0,
          detection: 'peak',
          sidechain: false,
        }),
    };
  },
  generate: (rng, level, prev, stems, mode) =>
    generateCompressionRound(rng, level, mode as CompressionMode, prev, stems),
  // engine bypass = dry. The compressed copy is "A" in a detect round if compressedIsA.
  bypassFor: (side, round) =>
    round.mode === 'ratio'
      ? side === 'A'
      : side === 'A'
        ? !round.compressedIsA
        : round.compressedIsA,
  listenLabel: (side, round) =>
    round.mode === 'ratio'
      ? side === 'A'
        ? 'A: original'
        : 'B: compressed'
      : side,
  question: (round) =>
    round.mode === 'ratio'
      ? 'Which ratio is B compressed with?'
      : 'Which one is compressed?',
  answerLabel: (round, a) =>
    round.mode === 'ratio' ? ratioText(a as number) : `${a} is compressed`,
  describeLevel: (level, mode) =>
    mode === 'ratio'
      ? `${level < 2 ? '3' : level < 4 ? '5' : '6'} ratios`
      : `ratio ${COMPRESSION_LEVELS[level]!.ratio.join(' to ')}`,
  feedback(round): JSX.Element {
    const p = round.params;
    const which =
      round.mode === 'ratio'
        ? `B was compressed at ${ratioText(p.ratio)}.`
        : `${round.compressedIsA ? 'A' : 'B'} was the compressed one.`;
    return (
      <>
        <p>
          {which} Settings: threshold {minus(p.thresholdDb)} dB, ratio{' '}
          {ratioText(p.ratio)}, knee {p.kneeDb} dB, attack {p.attackMs} ms,
          release {p.releaseMs} ms.
        </p>
        <TransferPlot
          settings={p}
          label={`Input/output curve of the compressor: threshold ${minus(p.thresholdDb)} dB, ratio ${ratioText(p.ratio)}`}
        />
        <p class="eq-note">
          Solid: the compressor’s curve. Dashed: no compression (output equals
          input). The vertical line is the threshold.
        </p>
      </>
    );
  },
};

export default function CompressionGame(props: { seed?: number }): JSX.Element {
  return <EarGame spec={spec} seed={props.seed} />;
}
