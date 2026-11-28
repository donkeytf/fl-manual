import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Slider } from '../ui/Slider';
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

/** Play/stop, source, wet/dry mix, loudness-matched A/B and master volume for one demo. */
export function PlayerBar(props: PlayerBarProps): JSX.Element {
  const snap = usePlayer();
  const mine = snap.activeId === props.id;
  const playing = mine && snap.playing;
  const [matched, setMatched] = useState<boolean | null>(null);
  const [limiterDb, setLimiterDb] = useState(0);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const r = player.readouts();
      setMatched(r.match ? r.match.enabled && r.match.matched : null);
      setLimiterDb(r.limiterReductionDb);
    }, 250);
    return () => clearInterval(t);
  }, [playing]);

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
          {snap.loading ? 'Loading…' : playing ? 'Stop' : 'Play'}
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
            {hearingDry
              ? 'Hearing: A (original)'
              : 'Hearing: B (with convolution)'}
          </button>{' '}
          <span
            class="cv-badge"
            data-state={matched ? 'matched' : 'measuring'}
            data-testid="matched"
          >
            {matched ? 'loudness matched' : 'matching…'}
          </span>
        </div>
      </div>
      {limiterDb < -0.1 && playing && (
        <p class="cv-note">
          Safety limiter is reducing the output by {(-limiterDb).toFixed(1)} dB.
        </p>
      )}
      {snap.errorId === props.id && snap.error && (
        <p class="cv-error" role="alert">
          {snap.error}
        </p>
      )}
    </div>
  );
}
