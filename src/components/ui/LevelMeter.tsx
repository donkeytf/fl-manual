import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { clamp, formatValue } from './mapping';
import { dbToPosition, updatePeakHold, type PeakHoldState } from './scales';
import './ui.css';

export interface Levels {
  peakDb: number;
  rmsDb: number;
}

export interface LevelMeterProps {
  label: string;
  /** Static values (used when getLevels is not given). */
  peakDb?: number;
  rmsDb?: number;
  /** Polled once per animation frame; takes precedence over static props. */
  getLevels?: () => Levels;
  minDb?: number;
  maxDb?: number;
  holdMs?: number;
  decayDbPerSec?: number;
  class?: string;
}

const TICKS = [-60, -48, -36, -24, -12, -6, 0];

/** Peak/RMS bar with a peak-hold line, dBFS scale (default -60..0). */
export function LevelMeter(props: LevelMeterProps): JSX.Element {
  const minDb = props.minDb ?? -60;
  const maxDb = props.maxDb ?? 0;
  const holdMs = props.holdMs ?? 1500;
  const decay = props.decayDbPerSec ?? 20;

  const [levels, setLevels] = useState<Levels>({
    peakDb: props.peakDb ?? -Infinity,
    rmsDb: props.rmsDb ?? -Infinity,
  });
  const [hold, setHold] = useState<number>(-Infinity);
  const holdRef = useRef<PeakHoldState>({ value: -Infinity, since: 0 });
  const getLevelsRef = useRef(props.getLevels);
  getLevelsRef.current = props.getLevels;

  const feed = (l: Levels, now: number) => {
    holdRef.current = updatePeakHold(
      holdRef.current,
      l.peakDb,
      now,
      holdMs,
      decay,
    );
    setLevels(l);
    setHold(holdRef.current.value);
  };

  useEffect(() => {
    if (!props.getLevels) return;
    let id = 0;
    const tick = (now: number) => {
      const get = getLevelsRef.current;
      if (get) feed(get(), now);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [Boolean(props.getLevels), holdMs, decay]);

  useEffect(() => {
    if (props.getLevels) return;
    feed(
      { peakDb: props.peakDb ?? -Infinity, rmsDb: props.rmsDb ?? -Infinity },
      performance.now(),
    );
  }, [props.peakDb, props.rmsDb, Boolean(props.getLevels)]);

  const peakPos = dbToPosition(levels.peakDb, minDb, maxDb);
  const rmsPos = dbToPosition(levels.rmsDb, minDb, maxDb);
  const holdPos = dbToPosition(hold, minDb, maxDb);
  const now = clamp(
    Number.isFinite(levels.peakDb) ? levels.peakDb : minDb,
    minDb,
    maxDb,
  );

  return (
    <div class={`fl-ui fl-meter ${props.class ?? ''}`}>
      <span class="fl-label">{props.label}</span>
      <div
        class="fl-meter-body"
        role="meter"
        aria-label={`${props.label} level`}
        aria-valuemin={minDb}
        aria-valuemax={maxDb}
        aria-valuenow={now}
        aria-valuetext={`peak ${formatValue('db', levels.peakDb)}, RMS ${formatValue('db', levels.rmsDb)}`}
      >
        <div class="fl-meter-peak" style={{ height: `${peakPos * 100}%` }} />
        <div class="fl-meter-rms" style={{ height: `${rmsPos * 100}%` }} />
        {Number.isFinite(hold) && (
          <div class="fl-meter-hold" style={{ bottom: `${holdPos * 100}%` }} />
        )}
        {TICKS.filter((t) => t >= minDb && t <= maxDb).map((t) => (
          <span
            key={t}
            class="fl-meter-tick"
            style={{ bottom: `${dbToPosition(t, minDb, maxDb) * 100}%` }}
            aria-hidden="true"
          >
            {t}
          </span>
        ))}
      </div>
      <output class="fl-value">{formatValue('db', hold)}</output>
    </div>
  );
}
