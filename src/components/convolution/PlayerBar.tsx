import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { MatchInfo } from '../../audio';
import { AudioError } from '../ui/AudioError';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { MATCH_BADGE_SIZERS, matchBadge } from '../ui/match-badge';
import { player, SOURCES, type PlayerSnapshot, type SourceId } from './player';

/** Subscribes a component to the shared player state. */
export function usePlayer(): PlayerSnapshot {
  const [snap, setSnap] = useState(player.getSnapshot());
  useEffect(() => {
    setSnap(player.getSnapshot());
    return player.subscribe(() => setSnap(player.getSnapshot()));
  }, []);
  return snap;
}

export interface PlayerBarProps {
  id: string;
  source: SourceId;
  onSource: (s: SourceId) => void;
  mix: number;
  onMix: (mix: number) => void;
  getIr: () => Float32Array;
}

const PLAY_SIZERS = ['Loading…', 'Stop', 'Play'] as const;
const AB_SIZERS = [
  'Hearing: A (original)',
  'Hearing: B (with convolution)',
] as const;

/** Play/stop, source, wet/dry mix, loudness-matched A/B and master volume for one demo. */
export function PlayerBar(props: PlayerBarProps): JSX.Element {
  const snap = usePlayer();
  const mine = snap.activeId === props.id;
  const playing = mine && snap.playing;
  const [match, setMatch] = useState<MatchInfo | null>(null);
  const [limiterDb, setLimiterDb] = useState(0);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const r = player.readouts();
      setMatch(r.match);
      setLimiterDb(r.limiterReductionDb);
    }, 250);
    return () => clearInterval(t);
  }, [playing]);

  const badge = matchBadge({ running: playing, match });
  const limiting = playing && limiterDb < -0.1;

  const hearingDry = mine && snap.bypassed;
  return (
    <div class="cv-player">
      <div class="cv-row">
        <button
          type="button"
          class="cv-play"
          disabled={snap.loading}
          aria-pressed={playing}
          onClick={() =>
            void player.toggle(props.id, props.source, props.getIr(), props.mix)
          }
        >
          <StableText
            text={snap.loading ? 'Loading…' : playing ? 'Stop' : 'Play'}
            sizers={PLAY_SIZERS}
          />
        </button>
        <label>
          Source{' '}
          <select
            value={props.source}
            onChange={(e) => props.onSource(e.currentTarget.value as SourceId)}
          >
            {(Object.keys(SOURCES) as SourceId[]).map((s) => (
              <option key={s} value={s}>
                {SOURCES[s].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div class="cv-row">
        <Slider
          label="Wet / dry"
          value={props.mix}
          onChange={props.onMix}
          min={0}
          max={1}
          step={0.01}
          unit="pct"
          defaultValue={0.5}
        />
        <Slider
          label="Master volume"
          value={snap.masterDb}
          onChange={(v) => player.setMasterDb(v)}
          min={-40}
          max={0}
          step={1}
          unit="db"
          decimals={0}
          defaultValue={-12}
        />
        <div class="cv-ab">
          <button
            type="button"
            aria-pressed={hearingDry}
            disabled={!mine}
            onClick={() => player.setBypass(!snap.bypassed)}
          >
            <StableText
              text={hearingDry ? AB_SIZERS[0] : AB_SIZERS[1]}
              sizers={AB_SIZERS}
            />
          </button>{' '}
          <span
            class="cv-badge"
            data-state={badge.state}
            data-testid="matched"
            role="status"
          >
            <StableText text={badge.text} sizers={MATCH_BADGE_SIZERS} />
          </span>
        </div>
      </div>
      {/* Always rendered (hidden when idle) so it never pushes the layout around. */}
      <p
        class="cv-note cv-limiter"
        data-active={limiting}
        aria-hidden={!limiting}
        data-testid="limiter-note"
      >
        Safety limiter is reducing the output by{' '}
        <span class="cv-num">{limiting ? (-limiterDb).toFixed(1) : '0.0'}</span>{' '}
        dB.
      </p>
      <AudioError message={snap.errorId === props.id ? snap.error : null} />
    </div>
  );
}
