import type { JSX } from 'preact';
import { Slider } from '../ui/Slider';
import { LevelMeter } from '../ui/LevelMeter';
import { formatValue } from '../ui/mapping';
import type { EqDemoState } from './useEqDemo';
import './eq.css';

export interface DemoTransportProps {
  demo: EqDemoState;
  /** Shown next to the play button, e.g. "Song A (140 bpm): drums, bass, synths". */
  source: string;
  /** Show the A/B (bypass) toggle. Default true. */
  showAB?: boolean;
  /** Let the reader switch loudness matching off (loudness-trap demo). */
  allowMatchToggle?: boolean;
}

function matchText(demo: EqDemoState): { text: string; state: string } {
  const m = demo.match;
  if (!demo.active || !m) return { text: 'Matched A/B: idle', state: 'idle' };
  if (!m.enabled) return { text: 'Matching OFF: louder may win', state: 'off' };
  if (m.matched)
    return {
      text: `Matched (${formatValue('db', m.gainDb)} on B)`,
      state: 'matched',
    };
  return { text: 'Matching…', state: 'measuring' };
}

/**
 * Start/stop, A/B, the loudness-match indicator, master volume and the output meter. Audio
 * starts only from the play button (a user gesture), always through the engine's limiter.
 */
export function DemoTransport(props: DemoTransportProps): JSX.Element {
  const { demo } = props;
  const showAB = props.showAB ?? true;
  const m = matchText(demo);
  const running = demo.active && demo.playing;

  return (
    <div class="eq-transport">
      <div class="eq-row">
        <button
          type="button"
          class="eq-play"
          disabled={demo.busy}
          aria-pressed={running}
          onClick={() => (running ? demo.stop() : demo.start())}
        >
          {demo.busy ? 'Loading…' : running ? 'Stop' : 'Play'}
        </button>
        <span class="eq-source">{props.source}</span>
      </div>
      {showAB && (
        <div class="eq-row">
          <div class="eq-ab" role="group" aria-label="A/B comparison">
            <button
              type="button"
              aria-pressed={demo.bypassed}
              onClick={() => demo.setBypass(true)}
            >
              A: bypass
            </button>
            <button
              type="button"
              aria-pressed={!demo.bypassed}
              onClick={() => demo.setBypass(false)}
            >
              B: EQ
            </button>
          </div>
          <span class="eq-badge" data-state={m.state} role="status">
            {m.text}
          </span>
          {props.allowMatchToggle && (
            <label class="eq-check">
              <input
                type="checkbox"
                checked={demo.match?.enabled ?? true}
                disabled={!demo.active}
                onChange={(e) =>
                  demo.setMatching((e.target as HTMLInputElement).checked)
                }
              />
              Loudness matching
            </label>
          )}
        </div>
      )}
      <div class="eq-row eq-row-end">
        <Slider
          label="Master volume"
          min={-48}
          max={0}
          step={1}
          unit="db"
          decimals={0}
          defaultValue={-12}
          value={demo.masterDb}
          onChange={demo.setMasterDb}
        />
        <LevelMeter
          label="Out"
          class="eq-meter"
          getLevels={demo.active ? demo.levels : undefined}
        />
      </div>
      {demo.error && (
        <p class="eq-error" role="alert">
          {demo.error}
        </p>
      )}
      {demo.active === false && demo.playing === false && (
        <p class="eq-note">
          Audio starts only when you press Play, and every demo runs through a
          safety limiter (ceiling −1 dBFS). Only one demo on the page plays at a
          time.
        </p>
      )}
    </div>
  );
}
