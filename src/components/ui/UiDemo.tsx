import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Knob } from './Knob';
import { Slider } from './Slider';
import { LevelMeter, type Levels } from './LevelMeter';
import { GainReductionMeter } from './GainReductionMeter';
import { TransferCurve } from './TransferCurve';
import { WaveformScope } from './WaveformScope';

/** Demo-only 4:1 soft-knee curve (NOT the real compressor, which is task 2.5). */
function demoCurve(
  inDb: number,
  threshold: number,
  ratio: number,
  knee: number,
): number {
  const over = inDb - threshold;
  if (2 * over < -knee) return inDb;
  if (2 * Math.abs(over) <= knee) {
    return inDb + ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * knee);
  }
  return threshold + over / ratio;
}

function makeWave(n: number, amp: number, squash: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const v =
      Math.sin(t * 2 * Math.PI * 6) *
      (0.4 + 0.6 * Math.sin(t * Math.PI * 2 * 1.5) ** 2);
    out[i] = Math.tanh(v * amp * squash) / Math.tanh(squash);
  }
  return out;
}

export default function UiDemo(): JSX.Element {
  const [threshold, setThreshold] = useState(-18);
  const [ratio, setRatio] = useState(4);
  const [attack, setAttack] = useState(10);
  const [freq, setFreq] = useState(1200);
  const [gain, setGain] = useState(0);
  const [level, setLevel] = useState(-30);
  const knee = 6;

  const phase = useRef(0);
  const getLevels = useMemo(
    () => (): Levels => {
      phase.current += 0.05;
      const p = phase.current;
      const peak = -24 + 18 * Math.sin(p) + 6 * Math.sin(p * 3.1);
      return { peakDb: Math.min(0, peak), rmsDb: Math.min(0, peak - 9) };
    },
    [],
  );

  // Animated fake input level driving the curve dot and gain-reduction meter.
  const [t, setT] = useState(0);
  useEffect(() => {
    let id = 0;
    const tick = () => {
      setT((v) => v + 0.03);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  const animIn = -30 + 24 * Math.sin(t);
  const fn = (x: number) => demoCurve(x, threshold, ratio, knee);
  const gr = fn(animIn) - animIn;

  const before = useMemo(() => makeWave(1200, 1, 0.01), []);
  const after = useMemo(() => makeWave(1200, 1, 3), []);

  return (
    <div class="fl-demo">
      <section>
        <h2>Knobs</h2>
        <Knob
          label="Threshold"
          unit="db"
          min={-60}
          max={0}
          step={0.5}
          defaultValue={-18}
          value={threshold}
          onChange={setThreshold}
        />
        <Knob
          label="Ratio"
          unit="ratio"
          min={1}
          max={20}
          step={0.5}
          defaultValue={4}
          value={ratio}
          onChange={setRatio}
        />
        <Knob
          label="Attack"
          unit="ms"
          scale="log"
          min={0.1}
          max={200}
          defaultValue={10}
          value={attack}
          onChange={setAttack}
        />
        <Knob
          label="Frequency"
          unit="hz"
          scale="log"
          min={20}
          max={20000}
          defaultValue={1000}
          value={freq}
          onChange={setFreq}
        />
      </section>
      <section>
        <h2>Sliders</h2>
        <Slider
          label="Gain"
          unit="db"
          min={-24}
          max={12}
          step={0.1}
          defaultValue={0}
          value={gain}
          onChange={setGain}
        />
        <Slider
          label="Frequency (log)"
          unit="hz"
          scale="log"
          min={20}
          max={20000}
          defaultValue={1000}
          value={freq}
          onChange={setFreq}
        />
        <Slider
          label="Demo input level"
          unit="db"
          min={-60}
          max={0}
          step={0.5}
          defaultValue={-30}
          value={level}
          onChange={setLevel}
        />
      </section>
      <section>
        <h2>Meters</h2>
        <LevelMeter label="Peak / RMS (fake)" getLevels={getLevels} />
        <LevelMeter label="Static" peakDb={level} rmsDb={level - 8} />
        <GainReductionMeter label="GR (fake)" reductionDb={gr} />
      </section>
      <section>
        <h2>Transfer curve</h2>
        <TransferCurve
          label="Demo 4:1 soft knee"
          fn={fn}
          thresholdDb={threshold}
          currentInDb={animIn}
        />
      </section>
      <section>
        <h2>Waveform scope</h2>
        <WaveformScope before={before} after={after} />
      </section>
    </div>
  );
}
