/**
 * Resampling in miniature (a Preact island): bounce one bar of a growl to audio, then process
 * the bounce again. Both passes are rendered offline on the real bass cores (resample.ts); the
 * demo plays the two loops in sync, and the A/B switches between them, loudness matched.
 *
 *   <ResampleDemo client:visible />
 *
 * Shares the page's growl session, so starting it stops any growl-builder demo and vice versa.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { AudioError } from '../ui/AudioError';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { MINUS } from '../ui/mapping';
import type { GrowlPreset } from './model';
import {
  type LoopMatch,
  PASS1_PRESETS,
  PASS2_PRESETS,
  bouncePass1,
  matchLoops,
  processPass2,
} from './resample';
import type { GrowlSession, SessionSnapshot } from './session';
import { getGrowlSession } from './shared-session';
import './growl.css';

export const RESAMPLE_DEMO_ID = 'resample';
const PLAY_SIZERS = ['Starting…', 'Stop', 'Play the loops'] as const;
const AB_TEXT = {
  a: 'Hearing: pass 1 (the bounce)',
  b: 'Hearing: pass 2 (bounce, processed again)',
} as const;

function gainText(db: number): string {
  const s = Math.abs(db).toFixed(1);
  if (Number(s) === 0) return '0.0 dB';
  return `${db < 0 ? MINUS : '+'}${s} dB`;
}
export function loopBadge(m: LoopMatch): string {
  return m.limited
    ? `Pass 2 matched, limited by headroom (${gainText(m.gainDb)})`
    : `Pass 2 matched to pass 1 (${gainText(m.gainDb)})`;
}
const BADGE_SIZERS = [
  loopBadge({ gainDb: -24, limited: true }),
  loopBadge({ gainDb: -24, limited: false }),
];

export interface ResampleDemoProps {
  session?: GrowlSession;
}

interface Loops {
  a: Float32Array;
  b: Float32Array;
  match: LoopMatch;
}

const bounceCache = new Map<string, Float32Array>();
function bounce(p: GrowlPreset): Float32Array {
  let b = bounceCache.get(p.id);
  if (!b) {
    b = bouncePass1(p.settings);
    bounceCache.set(p.id, b);
  }
  return b;
}

function useSnapshot(session: GrowlSession): SessionSnapshot {
  const [snap, setSnap] = useState(session.getSnapshot());
  useEffect(() => {
    setSnap(session.getSnapshot());
    return session.subscribe(() => setSnap(session.getSnapshot()));
  }, [session]);
  return snap;
}

export function ResampleDemo(props: ResampleDemoProps): JSX.Element {
  const session = useMemo(
    () => props.session ?? getGrowlSession(),
    [props.session],
  );
  const id = RESAMPLE_DEMO_ID;
  const snap = useSnapshot(session);
  const [p1, setP1] = useState<GrowlPreset>(PASS1_PRESETS[1]);
  const [p2, setP2] = useState<GrowlPreset>(PASS2_PRESETS[0]);
  const [hearB, setHearB] = useState(true);
  const [loops, setLoops] = useState<Loops | null>(null);
  const playing = snap.owner === id && snap.loops;
  const starting = snap.status === 'starting';

  const compute = (a1: GrowlPreset, a2: GrowlPreset): Loops => {
    const a = bounce(a1);
    const b = processPass2(a, a2.settings);
    const l = { a, b, match: matchLoops(a, b) };
    setLoops(l);
    return l;
  };
  const play = (l: Loops, b: boolean) =>
    void session.playLoops(id, {
      a: l.a,
      b: l.b,
      gainBDb: l.match.gainDb,
      hearB: b,
    });

  const choose = (a1: GrowlPreset, a2: GrowlPreset) => {
    setP1(a1);
    setP2(a2);
    if (playing) play(compute(a1, a2), hearB);
    else setLoops(null);
  };

  return (
    <section
      class="gb-demo not-content"
      aria-label="Demo: resampling"
      data-demo={id}
    >
      <header class="gb-head">
        <strong>Resampling: bounce, then process the bounce</strong>
      </header>
      <div
        class="gb-presets"
        role="group"
        aria-label="Pass 1: what gets bounced"
      >
        <div class="gb-preset-group">
          <span class="gb-group-label">Pass 1 (bounce):</span>
          {PASS1_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              class="gb-preset"
              aria-pressed={p1.id === p.id}
              onClick={() => choose(p, p2)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div
        class="gb-presets"
        role="group"
        aria-label="Pass 2: what happens to the bounce"
      >
        <div class="gb-preset-group">
          <span class="gb-group-label">Pass 2 (process again):</span>
          {PASS2_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              class="gb-preset"
              aria-pressed={p2.id === p.id}
              onClick={() => choose(p1, p)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div class="gb-listen-slot" data-testid="listen-slot">
        <p class="gb-listen">
          <strong>{p2.label}:</strong> {p2.listenFor}
        </p>
        {PASS2_PRESETS.map((p) => (
          <p key={p.id} class="gb-listen gb-listen-sizer" aria-hidden="true">
            <strong>{p.label}:</strong> {p.listenFor}
          </p>
        ))}
      </div>
      <div class="gb-player">
        <div class="gb-line">
          <button
            type="button"
            class="gb-riff"
            aria-pressed={playing}
            disabled={starting}
            onClick={() => {
              if (playing) session.stopLoops(id);
              else play(loops ?? compute(p1, p2), hearB);
            }}
          >
            <StableText
              text={
                starting
                  ? PLAY_SIZERS[0]
                  : playing
                    ? PLAY_SIZERS[1]
                    : PLAY_SIZERS[2]
              }
              sizers={PLAY_SIZERS}
            />
          </button>
          <span class="gb-source">
            One bar at 140 bpm, rendered in your browser
          </span>
        </div>
        <div class="gb-line">
          <button
            type="button"
            class="gb-ab"
            aria-pressed={hearB}
            data-testid="ab"
            onClick={() => {
              setHearB(!hearB);
              session.setHearB(id, !hearB);
            }}
          >
            <StableText
              text={hearB ? AB_TEXT.b : AB_TEXT.a}
              sizers={[AB_TEXT.a, AB_TEXT.b]}
            />
          </button>
          <span
            class="gb-badge"
            data-state={
              loops ? (loops.match.limited ? 'limited' : 'matched') : 'idle'
            }
            role="status"
            data-testid="matched"
          >
            <StableText
              text={
                loops ? loopBadge(loops.match) : 'Loudness matched when playing'
              }
              sizers={[...BADGE_SIZERS, 'Loudness matched when playing']}
            />
          </span>
        </div>
        <div class="gb-line">
          <Slider
            label="Master volume"
            value={snap.masterDb}
            onChange={(v) => session.setMasterDb(v)}
            min={-40}
            max={0}
            step={1}
            unit="db"
            decimals={0}
            defaultValue={-12}
          />
        </div>
        <AudioError message={snap.owner === id ? snap.error : null} />
      </div>
    </section>
  );
}

export default ResampleDemo;
