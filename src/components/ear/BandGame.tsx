import type { JSX } from 'preact';
import { combinedResponseDb, normalizeForWebAudio } from '../../audio/eq-core';
import type { GraphBand } from '../../audio/eq-graph';
import { createBrowserEqGraph } from '../../audio/eq-browser';
import { ResponsePlot } from '../eq/ResponsePlot';
import { EarGame, type EarGameSpec } from './EarGame';
import {
  BAND_LEVELS,
  type BandRound,
  boostAt,
  boostBand,
  formatHz,
  generateBandRound,
} from './logic';

const PLOT_RATE = 44100;

function curveOf(band: GraphBand) {
  return (freqs: Float32Array) =>
    Float32Array.from(
      combinedResponseDb([normalizeForWebAudio(band)], freqs, PLOT_RATE),
    );
}

const spec: EarGameSpec<BandRound> = {
  id: 'ear-band',
  title: 'Which band was boosted?',
  intro:
    'One octave band is boosted by a peaking EQ. Switch between the original (A) and the EQ’d version (B), then pick the band you think was boosted. The two are loudness-matched, so level will not give it away.',
  async createRig(ctx) {
    const { graph } = await createBrowserEqGraph(ctx);
    return {
      processor: { ...graph.asProcessor(), dispose: () => graph.dispose() },
      apply: (round) => graph.setBands([boostBand(round)]),
    };
  },
  generate: (rng, level, prev, stems) =>
    generateBandRound(rng, level, prev, stems),
  bypassFor: (side) => side === 'A', // A = original (dry), B = EQ'd
  listenLabel: (side) => (side === 'A' ? 'A: original' : 'B: EQ’d'),
  question: () => 'Which band was boosted?',
  answerLabel: (round, a) => formatHz(round.centres[a as number]!),
  describeLevel: (level) => {
    const l = BAND_LEVELS[level]!;
    return `${l.bands} bands, +${l.boostDb} dB`;
  },
  feedback(round, answer): JSX.Element {
    const right = boostBand(round);
    const guess =
      answer !== round.targetIndex ? boostAt(round, answer as number) : null;
    return (
      <>
        <p>
          The boost was at {formatHz(right.frequency)} (+{round.boostDb} dB, Q{' '}
          {round.q}).
          {guess &&
            ` You picked ${formatHz(guess.frequency)}, shown dashed for comparison.`}
        </p>
        <ResponsePlot
          label={`Response of the boost you heard: ${formatHz(right.frequency)}, +${round.boostDb} dB`}
          range={16}
          curve={curveOf(right)}
          ghost={guess ? curveOf(guess) : undefined}
        />
      </>
    );
  },
};

export default function BandGame(props: { seed?: number }): JSX.Element {
  return <EarGame spec={spec} seed={props.seed} />;
}
