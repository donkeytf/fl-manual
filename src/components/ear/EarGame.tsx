/**
 * The shared shell of both ear-training games: start on a click (the user gesture), one round
 * at a time through the page engine (matched A/B, safety limiter, master volume), number-key
 * and button answers, score, streak and adaptive difficulty. The games differ only in the
 * processor they plug in and in how they word the question and the feedback (a spec).
 */

import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AudioProcessor } from '../../audio/engine';
import type { MatchInfo } from '../../audio/engine';
import type { StemInfo } from '../../audio/manifest';
import { LevelMeter } from '../ui/LevelMeter';
import { AudioError } from '../ui/AudioError';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { MATCH_BADGE_SIZERS, matchBadge } from '../ui/match-badge';
import { audioBase, getManifest, session } from '../eq/page-engine';
import { SONG_LABEL, resolveSelection } from '../eq/stem-selection';
import {
  type Adaptive,
  type Answer,
  MAX_LEVEL,
  type Rng,
  type Round,
  type Score,
  answerFromKey,
  answerList,
  applyResult,
  checkAnswer,
  correctAnswer,
  createRng,
  initialAdaptive,
  initialScore,
  keyForAnswer,
  stepAdaptive,
} from './logic';
import '../eq/eq.css';
import './ear.css';

export type Side = 'A' | 'B';

const START_SIZERS = ['Loading…', 'Stop game', 'Start game'] as const;

/**
 * Lets an element grow but never shrink while the game runs: its tallest height so far
 * becomes its min-height, so a shorter round (fewer answers, no feedback yet) leaves the
 * space in place and nothing below moves between rounds.
 */
function useNoShrink<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const tallest = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      tallest.current = 0;
      return;
    }
    const h = el.offsetHeight;
    if (h > tallest.current) {
      tallest.current = h;
      el.style.minHeight = `${h}px`;
    }
  });
  return ref;
}

export interface Rig<R> {
  processor: AudioProcessor;
  /** Applies a new round's processing to the processor. */
  apply(round: R): void;
}

export interface EarGameSpec<R extends Round> {
  id: string;
  title: string;
  intro: string;
  modes?: { value: string; label: string }[];
  createRig(ctx: BaseAudioContext): Promise<Rig<R>>;
  generate(
    rng: Rng,
    level: number,
    prev: R | null,
    stems: readonly StemInfo[],
    mode: string,
  ): R;
  /** true = the engine's dry path (bypass) for what the player calls A or B. */
  bypassFor(side: Side, round: R): boolean;
  listenLabel(side: Side, round: R): string;
  question(round: R): string;
  answerLabel(round: R, answer: Answer): string;
  describeLevel(level: number, mode: string): string;
  feedback(round: R, answer: Answer, correct: boolean): ComponentChildren;
}

type Phase = 'idle' | 'asking' | 'answered';

function freshSeed(): number {
  return (Date.now() ^ Math.floor(Math.random() * 2 ** 32)) >>> 0;
}

export function EarGame<R extends Round>(props: {
  spec: EarGameSpec<R>;
  seed?: number;
}): JSX.Element {
  const { spec } = props;
  const id = spec.id;
  const [active, setActive] = useState(session.owner === id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [round, setRound] = useState<R | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [listen, setListen] = useState<Side>('A');
  const [score, setScore] = useState<Score>(initialScore());
  const [adaptive, setAdaptive] = useState<Adaptive>(initialAdaptive());
  const [difficulty, setDifficulty] = useState<'adaptive' | number>('adaptive');
  const [mode, setMode] = useState(spec.modes?.[0]?.value ?? '');
  const [match, setMatch] = useState<MatchInfo | null>(null);
  const [masterDb, setMasterDb] = useState(-12);
  const rig = useRef<Rig<R> | null>(null);
  const rng = useRef<Rng | null>(null);
  const loadedKey = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const questionBox = useNoShrink<HTMLDivElement>();
  const feedbackBox = useNoShrink<HTMLDivElement>();

  useEffect(
    () =>
      session.subscribe((owner) => {
        const mine = owner === id;
        setActive(mine);
        if (!mine) {
          // another demo took the engine (and cleared our processor)
          rig.current = null;
          loadedKey.current = null;
          setPhase('idle');
          setRound(null);
          setAnswer(null);
          setMatch(null);
        }
      }),
    [id],
  );

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      if (session.owner === id) setMatch(session.engine().getMatchState());
    }, 200);
    return () => clearInterval(t);
  }, [active, id]);

  async function present(next: R) {
    const engine = session.engine();
    if (loadedKey.current !== next.stem.key) {
      const manifest = await getManifest();
      const sel = resolveSelection(manifest, {
        song: next.stem.song,
        ids: next.stem.ids,
      });
      await session.loadStems(sel, audioBase);
      loadedKey.current = next.stem.key;
    }
    if (session.owner !== id) return false;
    rig.current?.apply(next);
    // New round, new processor settings: re-measure the static loudness-match offset.
    // Each round starts on A, so the measurement mostly runs while you listen to A.
    engine.remeasure();
    // read it back now so a 'matched' badge from the last round cannot unlock the answers
    setMatch(engine.getMatchState());
    engine.setBypass(spec.bypassFor('A', next));
    engine.play();
    setListen('A');
    setRound(next);
    setAnswer(null);
    setPhase('asking');
    return true;
  }

  async function beginRound(first: boolean) {
    setError(null);
    setBusy(true);
    try {
      let engine;
      if (first) {
        engine = await session.claim(id); // first await: keeps the user gesture
        rng.current = createRng(props.seed ?? freshSeed());
        loadedKey.current = null;
        setScore(initialScore());
        setAdaptive(initialAdaptive());
      } else {
        engine = session.engine();
      }
      const manifest = await getManifest();
      if (session.owner !== id || !engine.context) return;
      if (!rig.current) {
        const made = await spec.createRig(engine.context);
        if (session.owner !== id) {
          made.processor.dispose?.();
          return;
        }
        rig.current = made;
        engine.setProcessor(made.processor);
      }
      const prev = first ? null : round;
      const level =
        difficulty === 'adaptive' ? (first ? 0 : adaptive.level) : difficulty;
      const next = spec.generate(
        rng.current ?? createRng(freshSeed()),
        level,
        prev,
        manifest.stems,
        mode,
      );
      await present(next);
      setMasterDb(engine.masterVolumeDb);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function hear(side: Side) {
    if (!round || session.owner !== id) return;
    session.engine().setBypass(spec.bypassFor(side, round));
    setListen(side);
  }

  function submit(a: Answer) {
    if (phase !== 'asking' || !round || !answersOpen) return;
    const ok = checkAnswer(round, a);
    setAnswer(a);
    setScore((s) => applyResult(s, ok, round.level));
    if (difficulty === 'adaptive')
      setAdaptive((s) => stepAdaptive(s, ok, MAX_LEVEL));
    setPhase('answered');
  }

  function stop() {
    session.release(id);
    setPhase('idle');
    setRound(null);
    setAnswer(null);
    rig.current = null;
    loadedKey.current = null;
  }

  function onKeyDown(e: JSX.TargetedKeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
    if (t.getAttribute('role') === 'slider') return;
    const k = e.key.toLowerCase();
    if (!round) return;
    if (k === 'a' || k === 'b') {
      e.preventDefault();
      hear(k === 'a' ? 'A' : 'B');
    } else if (k === 'n' && phase === 'answered' && !busy) {
      e.preventDefault();
      void beginRound(false);
    } else if (/^[0-9]$/.test(k)) {
      const a = answerFromKey(round, k);
      if (a !== null) {
        e.preventDefault();
        submit(a);
      }
    }
  }

  const playing = active && phase !== 'idle';
  // No gain in the text: the size of B's correction could give the answer away.
  const badge = matchBadge({
    running: playing,
    match: active ? match : null,
    showGain: false,
  });
  // B's level is not final while a new round is measured: no answers until it is.
  const answersOpen =
    badge.state === 'matched' ||
    badge.state === 'limited' ||
    badge.state === 'off';
  const answers = round ? answerList(round) : [];
  const right = round ? correctAnswer(round) : null;
  const ok = round && answer !== null ? checkAnswer(round, answer) : false;

  return (
    <div
      class="eq-demo ear-game"
      data-demo={id}
      role="region"
      aria-label={spec.title}
      ref={root}
      onKeyDown={onKeyDown}
    >
      <p class="eq-note">{spec.intro}</p>

      <div class="eq-row ear-options">
        <label class="eq-check">
          Difficulty{' '}
          <select
            value={String(difficulty)}
            onChange={(e) => {
              const v = (e.target as HTMLSelectElement).value;
              setDifficulty(v === 'adaptive' ? 'adaptive' : Number(v));
            }}
          >
            <option value="adaptive">Adaptive</option>
            {Array.from({ length: MAX_LEVEL + 1 }, (_, i) => (
              <option key={i} value={i}>
                Level {i + 1}: {spec.describeLevel(i, mode)}
              </option>
            ))}
          </select>
        </label>
        {spec.modes && (
          <label class="eq-check">
            Game{' '}
            <select
              value={mode}
              disabled={playing}
              onChange={(e) => setMode((e.target as HTMLSelectElement).value)}
            >
              {spec.modes.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div class="eq-row">
        <button
          type="button"
          class="eq-play"
          disabled={busy}
          onClick={() => (playing ? stop() : void beginRound(true))}
        >
          <StableText
            text={busy ? 'Loading…' : playing ? 'Stop game' : 'Start game'}
            sizers={START_SIZERS}
          />
        </button>
        <span class="eq-source">
          {round
            ? `Round ${round.id} · Level ${round.level + 1} (${spec.describeLevel(round.level, mode)}) · ${SONG_LABEL[round.stem.song]}: ${round.stem.label}`
            : 'Audio starts only when you press Start.'}
        </span>
      </div>
      <AudioError message={error} />

      <div class="ear-score" role="status" aria-live="polite">
        <span>Score {score.points}</span>
        <span>Streak {score.streak}</span>
        <span>Best streak {score.bestStreak}</span>
        <span>
          Correct {score.correct}/{score.rounds}
        </span>
        {difficulty === 'adaptive' && (
          <span>
            Next level up after {Math.max(0, 3 - adaptive.run)} more correct
          </span>
        )}
      </div>

      {/* Above the round: the answer feedback below appears and disappears every round,
          and must not move the volume control or the meter. */}
      <div class="eq-row eq-row-end">
        <Slider
          label="Master volume"
          min={-48}
          max={0}
          step={1}
          unit="db"
          decimals={0}
          defaultValue={-12}
          value={masterDb}
          onChange={(db: number) => {
            setMasterDb(db);
            if (session.owner === id) session.engine().setMasterVolumeDb(db);
          }}
        />
        <LevelMeter
          label="Out"
          class="eq-meter"
          getLevels={
            active ? () => session.engine().getLevels('post') : undefined
          }
        />
      </div>

      {round && (
        <>
          <div class="eq-row">
            <div class="eq-ab" role="group" aria-label="Listen">
              {(['A', 'B'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={listen === s}
                  onClick={() => hear(s)}
                >
                  {spec.listenLabel(s, round)}
                </button>
              ))}
            </div>
            <span
              class="eq-badge"
              data-state={badge.state}
              data-testid="matched"
              role="status"
            >
              <StableText text={badge.text} sizers={MATCH_BADGE_SIZERS} />
            </span>
          </div>

          <div role="group" aria-label={spec.question(round)} ref={questionBox}>
            <p class="ear-question">{spec.question(round)}</p>
            <div class="ear-answers">
              {answers.map((a) => {
                const state =
                  phase !== 'answered'
                    ? undefined
                    : a === right
                      ? 'right'
                      : a === answer
                        ? 'wrong'
                        : undefined;
                return (
                  <button
                    key={String(a)}
                    type="button"
                    class="ear-answer"
                    data-state={state}
                    disabled={
                      phase === 'answered' ? state === undefined : !answersOpen
                    }
                    aria-keyshortcuts={keyForAnswer(round, a) ?? undefined}
                    onClick={() => submit(a)}
                  >
                    <kbd>{keyForAnswer(round, a)}</kbd>{' '}
                    {spec.answerLabel(round, a)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Always rendered while a round runs (see useNoShrink). */}
          <div
            class="ear-feedback"
            data-correct={phase === 'answered' ? ok : undefined}
            data-testid="ear-feedback"
            role="status"
            ref={feedbackBox}
          >
            {phase === 'answered' && answer !== null ? (
              <>
                <p>
                  <strong>{ok ? 'Correct.' : 'Not this time.'}</strong>
                </p>
                {spec.feedback(round, answer, ok)}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void beginRound(false)}
                >
                  Next round (N)
                </button>
              </>
            ) : (
              <p class="ear-wait">
                {answersOpen
                  ? 'Listen to A and B, then answer.'
                  : 'Answers unlock once A and B are loudness matched (a few seconds), so loudness cannot give the answer away.'}
              </p>
            )}
          </div>
        </>
      )}

      <p class="eq-note">
        Keys, with focus inside this game: number keys answer, A and B switch
        what you hear, N starts the next round. Every round is loudness-matched
        and runs through a safety limiter (ceiling −1 dBFS). Only one demo on
        the page plays at a time.
      </p>
    </div>
  );
}
