# Audio engine (`src/audio/`)

Plain TypeScript Web Audio engine for the handbook demos. It does not depend on any UI framework. The test bench is
at `/dev/engine` (`src/pages/dev/engine.astro`).

## Signal chain

```text
stems -> stem gain/mute/solo -> transport -> bus -+-> dry delay -> dry fader ---------------------------+
                                                  +-> [processor slot] -> loudness-match gain -> wet fader +-> SAFETY LIMITER (-1 dBFS) -> master volume -> speakers
```

- The **safety limiter** is an AudioWorklet. It is the only node feeding the master gain, and the master gain is the
  only node feeding the destination. Master volume is capped at 0 dB, so the −1 dBFS ceiling holds at the output.
- If the worklet module fails to load, `start()` rejects. The engine never plays without the limiter.
- Metering taps: **pre** = limiter input, **post** = limiter output (before master volume).

## API

```ts
import { createAudioEngine, loadManifest, stemsForSong } from '../audio';

const engine = createAudioEngine(); // no AudioContext yet

button.addEventListener('click', async () => {
  await engine.start(); // MUST be the first await inside a user-gesture handler
  const manifest = await loadManifest(
    `${import.meta.env.BASE_URL}audio/manifest.json`,
  );
  await engine.loadStems(
    stemsForSong(manifest, 'A'),
    `${import.meta.env.BASE_URL}audio/`,
  );
  engine.play();
});
```

| Member                                                                    | What it does                                                                                                              |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `createAudioEngine(options?)`                                             | Creates the engine. Touches no Web Audio API.                                                                             |
| `start()`                                                                 | Creates and resumes the `AudioContext` (44.1 kHz), loads the limiter worklet, builds the graph. See "Gesture rule".       |
| `loadStems(stems, baseUrl)`                                               | Validates the set (song-mixing guard), stops and drops the old set, fetches and decodes. Throws before fetching if mixed. |
| `play()` / `stop()` / `isPlaying`                                         | Starts every stem at the same `currentTime + 0.1 s`, `loop = true`, `loopStart = 0`, `loopEnd = lengthSamples / rate`.    |
| `transportStartTime`                                                      | AudioContext time of bar 1 of the playing loop (the synced start of `play()`); `null` when stopped.                       |
| `onTransportChange(fn)`                                                   | Calls `fn(transportStartTime)` on play, and `fn(null)` on stop, the natural end and close. Returns unsubscribe.           |
| `setLoop(bool)`                                                           | Loop on/off, also applied to playing sources.                                                                             |
| `setStemGainDb(id, db)`, `setStemMute(id, bool)`, `setStemSolo(id, bool)` | Per-stem mix. Any solo plays only soloed stems; mute wins over solo.                                                      |
| `setProcessor(p \| null)`                                                 | Plugs `{ input, output, latencySeconds?, dispose? }` into the processor slot. `null` = passthrough.                       |
| `setBypass(bool)` / `bypassed`                                            | `true` = hear A (dry), `false` = hear B (processed). 30 ms linear crossfade, no clicks.                                   |
| `setMatchingEnabled(bool)` / `getMatchState()`                            | Loudness matching (on by default). Returns `{ enabled, matched, measuring, gainDb, targetDb }`.                           |
| `remeasure(options?)`                                                     | Restarts the loudness measurement, holding the current match gain. `{ reset: true }` ramps it to 0 dB first (see below).  |
| `setMasterVolumeDb(db)` / `masterVolumeDb`                                | Default −12 dB, clamped to ≤ 0 dB. `-Infinity` = silent.                                                                  |
| `getLevels('pre' \| 'post')`                                              | `{ peakDb, rmsDb }` from AnalyserNodes (max of the two channels), floored at −100 dB.                                     |
| `limiterReductionDb`                                                      | Latest limiter gain reduction posted by the worklet (about every 50 ms).                                                  |
| `context`, `state`, `loadedStems`, `stemSet`, `stemStates`                | Read-only state.                                                                                                          |
| `close()`                                                                 | Stops playback and closes the context. Create a new engine afterwards.                                                    |

Pure helpers (also exported or importable): `validateStemSet`, `parseManifest`, `stemsForSong`, `loadManifest`
(`manifest.ts`); `matchGainDb`, `accumulate`, `integratedMeanSquare`, `matchStep`, `remeasureState` (`loudness.ts`);
`createRemeasureScheduler` (`remeasure.ts`); `BrickwallLimiter`
(`limiter-core.ts`); `effectiveStemGains` (`mix.ts`); `dbToGain`, `gainToDb` (`db.ts`).

### Gesture rule

`start()` checks `navigator.userActivation.isActive`. If there is no transient user activation, it rejects with
`GestureRequiredError` and creates no `AudioContext`. The context is created and `resume()` is called synchronously,
before the first `await`, so the call still counts as part of the gesture. Make `await engine.start()` the first `await`
in the click handler. Browsers without the User Activation API skip the check, and their autoplay policy applies
instead.

### Song-mixing guard

`validateStemSet` throws unless all stems share one song, bpm, sample rate and loop length. Example message:
`Refusing to load stems from different songs: Song A (bass_140) and Song B (kick_150). Song A (140 bpm) and Song B (150 bpm) must never play together.`
`loadStems` calls it before fetching, `play()` calls it again, and loading a new set always stops and drops the old
one first.

### Processor slot (tasks 2.5+)

```ts
await engine.context!.audioWorklet.addModule(myWorkletUrl);
const node = new AudioWorkletNode(engine.context!, 'my-processor');
engine.setProcessor({ input: node, output: node, latencySeconds: 0.005 });
```

`latencySeconds` delays the dry path by the same amount, so the A/B crossfade does not comb-filter. A new processor
resets the loudness measurement and the match gain to 0 dB (ramped over the A/B crossfade time), so the previous
demo's gain, up to +24 dB, never carries over. Re-enabling matching does the same. Loading new stems calls
`remeasure()`.

## Loudness matching

The match gain is a **static offset**, not an automatic gain control. A controller that follows short-term loudness
makes the processed path's level follow the dry path's level. That puts the dry signal's macro dynamics back and
cancels any compression slower than its window (long release, vocal leveling, bus glue), so you cannot tell which level
changes come from the processor.

- Two analysis taps: the dry bus, and the processor output before the matching gain. Each tap is rough K-weighting
  (native biquads: 38 Hz high-pass and a +4 dB high shelf at 1681 Hz, the BS.1770 shape but not exact coefficients)
  feeding an AnalyserNode (mono down-mix, 2048 samples).
- Every 50 ms, each tap's block mean square is added, with equal weight, to a cumulative sum since the last
  (re)measure: **integrated** loudness. Blocks where the dry path is below −60 dBFS are gated out of both sums (one
  absolute gate, decided by the dry reference), so both sums cover the same blocks, and silence and stopped playback
  neither count nor move the gain. A gate or expander on the wet path is therefore measured as quieter, not ignored. A block adds at most 0.25 s of measured time, so a
  throttled background-tab timer cannot fake a long measurement.
- **Measuring**: the gain is held (0 dB after `setProcessor`, the previous value after `remeasure()`) until both paths
  have 3 s of gated material. Three seconds is at least one bar at 80 BPM, and long enough that one loud hit cannot
  dominate the mean. Then the gain is set to `matchGainDb(rmsDry, rmsWet) = 20·log10(rmsDry / rmsWet)`, clamped to
  ±24 dB, with one 0.5 s linear glide (sample-accurate, no zipper noise). The state is now **matched**.
- **Matched**: the gain is held. Integration continues, so the estimate keeps improving, but the gain only moves if the
  estimate drifts more than 1 dB away, at most once every 5 s, and then with a 3 s ramp. Because the estimate is a
  cumulative mean, a phrase or a level ride hardly moves it: the gain never follows the music.
- `remeasure()` restarts the integration, holding the current gain until the new estimate is ready. Demos call it
  250 ms after the last parameter change (`createRemeasureScheduler`): compression, EQ, convolution, the vocal-chain
  bench (and the other dev benches), and each new ear-training round, whose answer buttons stay disabled until the round is matched. The synth demos switch matching off (there is no dry signal to match).
- `remeasure({ reset: true })` is for large changes (a preset, the multiband mode switch): holding a gain measured
  for very different settings would leave B up to 24 dB too loud or too quiet for the 3 s measurement, with the safety
  limiter pumping. It cancels any glide in flight, ramps the gain to 0 dB over the crossfade time (30 ms) and measures
  afresh, so the badge shows "measuring". The compression and multiband demos use it for presets and the mode switch,
  and keep the holding remeasure for knob drags. A new source rebuilds the chain, and `setProcessor` already resets.
- `getMatchState()`: `measuring` is true while integrating after a reset; `matched` is true once the static gain is
  applied and not at the ±24 dB clamp. Both are false when matching is off.
- This is not a calibrated LUFS meter: no relative gate and no exact filter coefficients. It is meant to remove the
  "louder sounds better" bias.

## Safety limiter

`limiter-core.ts` is a pure, stereo-linked lookahead brickwall limiter. `limiter.worklet.ts` wraps it as an
AudioWorklet. Defaults: 5 ms lookahead (also the attack and the latency) and 100 ms release.

- Required gain → sliding minimum over the lookahead window → release smoothing → moving-average attack ramp. Because
  of this order, the gain applied to each delayed sample is never above that sample's required gain. A final hard
  clamp at the ceiling is only a backstop for float rounding. Tests check that the lookahead alone stays within
  `1e-9` of the ceiling on a +20 dB sine.
- The ceiling is the largest float32 value at or below 10^(−1/20). So output written to a `Float32Array` never goes
  above −1 dBFS, with zero tolerance. Tests cover full-scale squares, +20 dB sines and noise, impulses, DC steps,
  ±1e6 values and NaN/Infinity (output silence), at block sizes 128, 77 and 1.
- **Sample peak only.** True (inter-sample) peaks are not measured. After D/A reconstruction they can rise slightly
  above −1 dBFS (usually well under 1 dB for program material).
- `DynamicsCompressorNode` is not used anywhere.

### Worklet loading (Vite/Astro)

`index.ts` imports `./limiter.worklet.ts?worker&url`. In `npm run build`, Vite bundles the worklet and `limiter-core`
into one self-contained file, `dist/_astro/limiter.worklet-<hash>.js`, and returns its URL (base path aware). In
`astro dev`, it serves the file as an ES module, which `audioWorklet.addModule` supports. Worklet code must not use
`window`, `self` or `document`. Tests import `engine.ts` directly and inject `limiterModuleUrl`.

## Tests

`npm test` runs `loudness.test.ts`, `remeasure.test.ts`, `limiter-core.test.ts`, `manifest.test.ts`, `mix.test.ts` and `engine.test.ts`.
The engine tests use a mock `AudioContext` in `test-support/` to cover the gesture guard, the output chain order,
synced start and loop points, the processor slot, the crossfade, and the static match gain (one glide, then no gain
automation while the dry level rides ±6 dB; `remeasure()` holds the gain until the new estimate is ready).

## Compressor

A teaching compressor: an AudioWorklet whose maths lives in the pure, unit-tested `compressor-core.ts`. The worklet
(`compressor.worklet.ts`) imports `Compressor` from the core and only moves buffers and messages. The test bench is at
`/dev/compressor` (`src/pages/dev/compressor.astro`).

```ts
import { createAudioEngine } from '../audio';
import { createCompressorNode } from '../audio/compressor';

await engine.start(); // inside a user gesture
const comp = await createCompressorNode(engine.context!, {
  thresholdDb: -24,
  ratio: 4,
  kneeDb: 6,
  attackMs: 10,
  releaseMs: 100,
  lookaheadMs: 5,
});
engine.setProcessor(comp); // latencySeconds = lookahead, so the A/B stays aligned
comp.setParams({ ratio: 8, detection: 'rms' });
comp.connectSidechain(kickNode); // optional external sidechain (input 1)
console.log(comp.meter.gainReductionDb);
```

### Signal flow

Per sample, stereo-linked (one gain for all channels):

1. **Detection source:** the sidechain (input 1) when `sidechain` is `true` and input 1 has channels (something is
   connected and playing), else the main input. The sidechain is never heard.
2. **Level, in dB:** peak mode `xG = 20·log10(max_ch |x|)`; RMS mode `xG = 10·log10(max_ch ms_ch)` with a one-pole
   mean square `ms[n] = α·ms[n−1] + (1−α)·x²[n]`, `α = exp(−1/(τ_rms·fs))`. Silence is floored at −120 dB.
3. **Gain computer** (static curve), Giannoulis, Massberg & Reiss, "Digital Dynamic Range Compressor Design — A
   Tutorial and Analysis", JAES 60(6), 2012, eq. (4):
   `yG = xG` for `2(xG−T) < −W`; `xG + (1/R−1)(xG−T+W/2)²/(2W)` for `|2(xG−T)| ≤ W`; `T + (xG−T)/R` for
   `2(xG−T) > W`. `W = 0` is a hard knee. `R = 1` returns `xG` exactly; `R = Infinity` (or 1000) limits at `T`.
4. **Smoothing, in the log domain, after the gain computer:** the requested reduction `xL = xG − yG` goes through
   the paper's **smooth branching peak detector**: `yL[n] = αA·yL[n−1] + (1−αA)·xL[n]` if `xL[n] > yL[n−1]`, else
   `αR·yL[n−1] + (1−αR)·xL[n]`, with `α = exp(−1/(τ·fs))` (τ = 0 means instant).
5. **Output:** `main[n − N] · 10^((makeup − yL)/20)`. Makeup is smoothed with a 5 ms one-pole to avoid clicks.
6. **Lookahead:** a delay of `N = round(lookaheadMs·fs/1000)` samples on the audio path only. The detector sees the
   undelayed signal, so reduction starts N samples before the audio it acts on arrives.

**Why the branching detector:** each knob is a pure one-pole exponential. After τ_attack a step of gain reduction
is 1 − 1/e covered; after τ_release it has decayed to 1/e. The paper's smooth decoupled detector (a release
peak-hold filter followed by an attack filter) has a release curve shaped by both filters, which makes the labels
harder to teach.

**Equation numbers (unverified):** the gain computer is eq. (4). The smooth branching and smooth decoupled peak
detectors are cited as eqs. (16) and (17). Those two numbers come from memory and were not checked against the
paper, so verify them before quoting them on a lesson page. The formulas above are written out in full and can be
compared with the paper directly.

### Parameters

| Parameter     | Default  | Range             | Notes                                                                |
| ------------- | -------- | ----------------- | -------------------------------------------------------------------- |
| `thresholdDb` | −24      | −100 … 0          | T                                                                    |
| `ratio`       | 4        | ≥ 1, `Infinity`   | R                                                                    |
| `kneeDb`      | 6        | 0 … 48            | W. 0 = hard knee                                                     |
| `attackMs`    | 10       | 0 … 2000          | τ_attack (time constant, not 10–90 % time)                           |
| `releaseMs`   | 100      | 0 … 10000         | τ_release                                                            |
| `makeupDb`    | 0        | −40 … 40          | Manual. There is no auto-makeup (off on purpose, for teaching)       |
| `detection`   | `'peak'` | `'peak' \| 'rms'` |                                                                      |
| `rmsMs`       | 10       | 0 … 2000          | RMS averaging time constant                                          |
| `sidechain`   | `true`   | boolean           | Use input 1 when it is connected; `false` always detects the main in |
| `lookaheadMs` | 0        | 0 … 20            | Construction only (sets `latencySeconds`). Make a new node to change |

Out-of-range values are clamped and NaN is ignored (`sanitizeParams`).

### `createCompressorNode(ctx, options)`

Loads the worklet module once per context and returns a `CompressorHandle`, which fits `engine.setProcessor()`:

| Member                                                  | What it does                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `input`, `output`, `node`                               | The `AudioWorkletNode` (2 inputs: 0 = main, 1 = sidechain; 1 stereo output).   |
| `latencySeconds`                                        | `N / sampleRate`, the lookahead in whole samples. The engine delays dry by it. |
| `setParams(patch)` / `params`                           | **Port messages** (`{ type: 'params', params }`), applied at the next quantum. |
| `connectSidechain(src, out?)` / `disconnectSidechain()` | Connects a node to input 1, or removes it (detection falls back to main).      |
| `meter`                                                 | Latest `{ gainReductionDb, inputPeakDb, outputPeakDb, sidechainActive }`.      |
| `dispose()`                                             | Disconnects, tells the worklet to stop (`process()` returns `false`).          |

Parameters use port messages rather than AudioParams: detection mode and the sidechain switch are not numbers, and
one mechanism keeps the worklet small. There is no sample-accurate automation.

**Meters:** the worklet posts `{ type: 'meter', ... }` about every 50 ms (no SharedArrayBuffer).
`gainReductionDb` is the deepest reduction (≤ 0 dB, makeup excluded) since the previous report; the peaks are the
main-input and output sample peaks since then, floored at −120 dBFS.

**Loading:** `compressor.ts` imports `./compressor.worklet.ts?worker&url`, the same way `index.ts` loads the
limiter, so Vite bundles the worklet and the core into one file. Tests import `compressor-node.ts` and inject
`moduleUrl`.

### Compressor tests

- `compressor-core.test.ts`: the static curve against an independent copy of eq. (4) every 0.25 dB from −80 to
  +12 dB (hard and soft knee, both knee edges, continuity), ratio 1 (bit-exact unity) and ratio 1000/∞ (limit at T),
  the attack and release step responses against `1 − e^(−t/τ)` and `e^(−t/τ)` (through the full compressor too),
  RMS of a sine = −3.01 dB re peak, lookahead = exactly N samples at block sizes 1, 77 and 128, sidechain routing,
  stereo link, NaN safety and meters. Tolerance 0.01 dB.
- `compressor-worklet.test.ts`: static checks that the worklet imports `Compressor` from `./compressor-core` and has
  no DSP maths of its own, plus a `process()` smoke test with a mocked `AudioWorkletProcessor` global.
- `compressor-node.test.ts`: the factory with a mock context, and that `engine.setProcessor()` delays the dry path by
  `latencySeconds`.

## Band splitter

A Linkwitz-Riley band splitter (2–4 bands) with solo and mute per band, built from native `BiquadFilterNode`s. The
maths lives in the pure `bands-core.ts`, and `bands-node.ts` builds the graph from it. The test bench is at
`/dev/bands` (`src/pages/dev/bands.astro`). It shows the stems, solo/mute, and a plot of each band and the sum.

```ts
import { createBandSplitter } from '../audio/bands-node';

await engine.start(); // inside a user gesture
const split = createBandSplitter(engine.context!, {
  crossovers: [120, 1000, 5000],
}); // 4 bands
engine.setProcessor(split); // latencySeconds = 0
split.setSolo(1, true); // solo is additive
split.setMute(1, true); // mute wins over solo
split.setCrossover(2, 4000); // clamped to keep the order; returns the applied Hz
split.bandOutputs[0]; // raw low band (before inserts and solo/mute)
split.setInsert(3, perBandCompressor); // band 3 -> insert -> mask (task 5.2)
```

### Maths

- **LR4 (24 dB/oct)** = two cascaded 2nd-order Butterworth sections (Q = 1/√2) at fc. The coefficients come from the
  RBJ cookbook LPF/HPF, which is the bilinear transform prewarped at fc. Each output is −6.02 dB at fc (amplitude 0.5),
  and the two are in phase, so they sum to 0 dB there.
- **LP4 + HP4 = a 2nd-order allpass at fc with Q = 1/√2.** In the analog domain,
  (1 + s⁴)/(s² + √2·s + 1)² = (s² − √2·s + 1)/(s² + √2·s + 1). The LP, HP and AP sections at one fc share the same
  prewarped mapping, so the identity also holds exactly in the digital domain. A test checks it to 1e-10.
- **Tree:** split at c0, then split the high side at c1, and so on. Band k is
  HP4(c0) … HP4(c(k−1)) · LP4(ck) · AP(c(k+1)) … AP(last). Without the allpasses, a 3-band sum is off by more than
  0.1 dB (a test shows this). With them, the sum is the product of the allpasses: its magnitude is exactly 1, but its
  phase is not flat.
- **Solo/mute (`bandGains`):** solo is additive (if any band is soloed, only soloed bands play). Mute always wins.
  This is the same rule as the engine's stems. If every soloed band is also muted, the output is silent.
- **Crossover limits (`clampCrossover`):** each crossover stays at least 1/6 octave from its neighbours, and within
  20 Hz … min(20 kHz, 0.45·fs).

### Web Audio Q is in dB for lowpass/highpass

On a `BiquadFilterNode`, `Q` is a resonance in **dB** for `lowpass`/`highpass`: α = sin ω0 / (2·10^(Q/20)). For
`allpass`, it is linear. So a Butterworth section is `Q = 20·log10(1/√2) = −3.0103` on the node. Setting
`Q = Math.SQRT1_2` would give a resonant Q of 1.085, which is not Butterworth. A test shows that such a section is
above −2.5 dB at fc instead of −3.01 dB.
`toWebAudioBiquad` does the conversion. `webAudioBiquadCoefficients` writes out the spec formulas separately, and the
tests check that they give the core coefficients.

### Graph (`createBandSplitter`)

Each LR4 is 2 biquads, and the high-pass trunk is shared. The allpass compensation is one native `allpass` biquad,
which has the same transfer function as LP4 + HP4 summed and costs a quarter as much. For 4 bands that is 12 + 3 = 15
biquads. Every band output feeds a mask gain (10 ms smoothing for solo/mute), and the masks feed `output`.
`setCrossover` moves every stage of that crossover (LP, HP and allpass) with the same automation, so the bands stay
complementary while it moves. Inserts must have zero latency (or the same latency on every band), or the sum stops
being flat. `dispose()` disconnects every node it created and any insert outputs.

### Band splitter tests

- `bands-core.test.ts`: sections against an independent RBJ implementation. −3.01 dB (section) and −6.02 dB (LR4) at
  fc. Slopes of 24 ± 0.5 dB per octave well past fc. The allpass identity. Tree paths. **The DoD check: the summed
  complex response is flat within ±0.1 dB, 400 log-spaced points from 20 Hz to 20 kHz, at 44.1 and 48 kHz, for 2, 3
  and 4 bands with typical (120 / 1k / 5k) and extreme (40 Hz, 15 kHz) crossovers.** The measured maximum deviation is
  1.4e-10 dB. Time domain: impulse → JS biquads (`processBands`, float64) → summed → FFT (65536 points) is flat to
  5e-11 dB. Each band's FFT matches `bandResponse`. White noise keeps its energy within 0.01 dB. Also the solo/mute
  mask, crossover clamping and the Web Audio mapping.
- `bands-node.test.ts`: walks the mock graph from `input` to each band output, and checks that the biquads' type,
  frequency and Q equal `bandPaths(...).map(toWebAudioBiquad)`. Also the biquad count, mask gains, crossover moves,
  inserts, dispose, and that `engine.setProcessor()` adds no dry-path delay.

## Vocal chain

Demo DSP for the vocal chain guide: an EQ, a split-band de-esser, the teaching compressor and a saturator in a
reorderable series, plus a reverb and a tempo-synced delay on parallel sends, each ducked by the dry vocal. Each stage
keeps its maths in a pure, unit-tested `vocal-*-core.ts` file, and a node factory builds the graph from it. The test
bench is at `/dev/vocal-chain` (`src/pages/dev/vocal-chain.astro`). It plays only Song B's dry lead vocal.

```ts
import { compressorWorkletUrl } from '../audio/compressor';
import { createVocalChain } from '../audio/vocal-chain';

await engine.start(); // inside a user gesture
const chain = await createVocalChain(engine.context!, {
  moduleUrl: compressorWorkletUrl,
});
engine.setProcessor(chain); // latencySeconds = sum of the stage latencies
chain.setBypass('saturation', true); // 20 ms wet/dry crossfade
await chain.moveStage('compressor', -1); // fade out, rewire, fade in
chain.deesser.setListen('detector'); // hear what the de-esser's sidechain hears
chain.sends.setDelayNote({ division: '1/4', modifier: 'dotted' });
```

### Chain (`vocal-chain.ts`, `vocal-chain-core.ts`)

```text
input -> [slot A] -> [slot B] -> [slot C] -> [slot D] -> fade -> post -+-> output
                                                                     +-> sends -> output
slot:  in -+-> stage processor -> wet -+-> out
           +-> [delay = stage latency] -> dry -+
```

- **Stages:** `eq`, `deesser`, `compressor`, `saturation`. The default order is the one listed. `setOrder` takes any
  permutation, and `validateOrder` rejects anything else with a `RangeError` without touching the graph.
- **Bypass:** wet and dry gains crossfade with 20 ms linear ramps (`cancelScheduledValues`, `setValueAtTime(current)`,
  `linearRampToValueAtTime`). The wiring does not change. A stage with latency has the same delay on its dry path, so
  the chain latency does not depend on bypass state. The crossfade is linear in amplitude, so for a stage that shifts
  phase (EQ, de-esser, the compressor's lookahead) the wet and dry paths are not in phase and the summed level can
  dip partway through the 20 ms fade.
- **Latency** is the sum of the stage latencies, which does not depend on the order. Only the compressor has any (its
  lookahead, 2 ms by default, rounded to whole samples). The de-esser and both ducks run with lookahead 0.
- **Reorder is glitch-safe:** `fade` ramps to 0 over 15 ms. After a 15 + 25 ms timer (the margin absorbs main-thread
  timer jitter) and a short poll (10 ms steps, at most 500 ms) until the audio clock `ctx.currentTime` has passed the
  fade end, the slots are rewired while the chain is silent, and `fade` ramps back to 1 over 15 ms. Reorders go
  through a queue, so overlapping calls run in turn and the last one wins. Filter state left over from the old order
  is faded back in, not cut off.
- **Sends** tap `post`, the processed dry vocal. That node is also the ducking key.

### EQ (`vocal-eq.ts`, `vocal-eq-core.ts`)

Three native `BiquadFilterNode`s: a high-pass (100 Hz, Butterworth), a presence bell (3 kHz, +3 dB, Q 1) and an air
shelf (10 kHz, +3 dB). The high-pass Q is a **linear** Q in the parameters and is written to the node **in dB**
(bands-core's `toWebAudioBiquad`), so a Butterworth corner is `Q = −3.0103` on the node. The bell's Q is linear. Web
Audio's shelf ignores Q (slope S = 1, so the gain at f0 is half the shelf gain in dB). `nativeBiquadCoefficients`
writes out the Web Audio spec formulas for these types, so the tests check the magnitude a browser produces. TODO:
unify with `eq-core.ts` when the EQ lesson commits it.

### De-esser (`vocal-deesser.ts`, `vocal-deesser-core.ts`)

```text
           +-> band 0: LP4(low) ------------------------------------+
input -----+                                                        +-> output
 (LR4 at   +-> band 1: HP4(low) -+-> compressor main (GR here) -----+
  low)                           +-> LP4(high) -> compressor sidechain (detector)
```

- **Split band:** a 2-band `createBandSplitter` at the low edge of the detection band (default 5 kHz). The teaching
  compressor is its band-1 insert. Only the band above the split is turned down. With no gain reduction, the output is
  LP4 + HP4, an allpass, so it is flat (inherited from the band splitter).
- **Detector:** the high band through LP4 at the high edge (default 9 kHz), into the compressor's sidechain
  (input 1). At 44.1 kHz it is −3.9 dB at 7 kHz and −99 dB at 300 Hz.
- **Defaults:** threshold −30 dB, ratio 4, knee 3 dB, attack 0.5 ms, release 60 ms, RMS detection with a 2 ms window.
  The band is clamped to 2 kHz ≤ low, high ≥ low·2^(1/3), high ≤ min(16 kHz, 0.45·fs).
- **No lookahead:** a lookahead would delay only the compressed band, misalign the two bands and break the flat sum.
- **Listen:** `setListen('detector')` plays only the sidechain band, which helps place the band edges on the "s"
  sounds. `'band'` solos the processed high band. `'off'` is the normal output.
- `predictedGainReductionDb(p, f, amplitude, fs)` is the band detection in one formula: the static curve at
  `amplitude·|H_det(f)|`, read 3.01 dB lower in RMS mode. `processDeEsser` runs the same topology offline, using
  float64 bands-core filters and the real `Compressor` core.

### Saturation (`vocal-saturation.ts`, `vocal-saturation-core.ts`)

Two parallel `WaveShaperNode`s (curve table from the core, `oversample = '4x'` by default), each behind a crossfade
gain → 10 Hz Butterworth DC blocker → output trim. A curve or drive change loads the idle shaper and crossfades to it
over 20 ms, because swapping `curve` on a running shaper can click.

| Curve  | f(u)                                    | Harmonics                                  |
| ------ | --------------------------------------- | ------------------------------------------ |
| `tanh` | tanh(u)                                 | odd only (soft clip)                       |
| `atan` | (2/π)·atan(π·u/2)                       | odd only (softer knee)                     |
| `asym` | tanh(u) for u ≥ 0, tanh(2u)/2 for u < 0 | even and odd (negative half bends earlier) |
| `hard` | clamp(u, −1, 1)                         | odd only                                   |

- **Drive normalisation:** `y = f(d·clamp(x, −1, 1)) / d` with `d = 10^(drive/20)` (0–24 dB). Every curve has slope 1
  at 0, so the small-signal gain is 1 at any drive, and the ceiling is 1/d. Turning drive up adds distortion, not
  loudness. |y| ≤ 1 always. Inputs are clamped to ±1 first, which is what the node does past the ends of its curve.
- The table has 4097 points (odd, so x = 0 is a point and silence stays at exactly 0). Point i is `saturate(x_i)` with
  `x_i = 2i/(N−1) − 1`. `waveShaperLookup` follows the spec's interpolation. Measured maximum error between the
  interpolated node curve and the pure function at 24 dB drive: about 7e-7 (smooth curves) and 8e-5 (hard clip, at
  the kink).
- `asym` 2nd harmonic for a 0.5-amplitude sine: −22 / −18 / −27 dB re the fundamental at 3 / 12 / 24 dB drive. It is
  not monotonic: at heavy drive both halves clip.
- **Oversampling:** with '4x', the curve runs at 4× the sample rate, so harmonics above Nyquist are filtered instead of
  aliasing. The spec does not say how much latency a browser's oversampler adds. It is not measured or compensated
  here (the stage reports 0).

### Sends (`vocal-sends.ts`, `vocal-sends-core.ts`)

- **Reverb:** `ConvolverNode` (`normalize = false`) with a stereo IR from convolution-core's `rt60TailIr`, one seed
  per channel (decorrelated, |r| < 0.1), each channel energy-normalised. Defaults: RT60 1.6 s, 30 ms pre-delay,
  damping 0.35.
- **Delay:** tempo-synced, `noteSeconds(bpm, division, modifier) = 60/bpm · 4/n · {1, 1.5, 2/3}`. Defaults to Song B:
  150 bpm, 1/8 dotted = **300 ms**. The feedback loop is delay → HP 300 Hz → LP 5 kHz → feedback gain (clamped to
  ≤ 0.9) → delay, so each repeat is thinner and darker. The duck taps after the filters.
- **Ducking:** each return goes through `createCompressorNode` with its sidechain (input 1) fed from the dry vocal
  (threshold −36 dB, ratio 4, attack 5 ms, release 250 ms, RMS). Turning ducking off sets ratio 1, which is exact
  unity in compressor-core. The key stays connected, so the compressor never falls back to detecting the wet signal.

### Vocal chain tests

- `vocal-deesser-core.test.ts` (**DoD**): the detector is HP4·LP4 at the band edges; it rejects 300 Hz by more than
  80 dB relative to 7 kHz. **Selectivity: a 7 kHz burst gets at least X = 6 dB more gain reduction than a 300 Hz burst
  of equal level (−12 dBFS peak), in both RMS and peak mode.** Measured: 8.3 dB (RMS) and 10.3 dB (peak) against 0 dB.
  Threshold: exactly 0 dB of reduction below threshold − knee/2. Steady-state reduction matches the static curve at the
  detector level within 0.1 dB for four thresholds, and grows as the threshold drops. Ratio 1 never reduces. The output
  at 7 kHz equals `H_low + g·H_high`. **Transparency: an impulse with no gain reduction (ratio 1 at full scale, or the
  default settings at −60 dBFS, or a 3–6 kHz band) comes out flat within ±0.1 dB, at 400 log-spaced points from 20 Hz
  to 20 kHz.** Measured worst case: 2.6e-7 dB.
- `vocal-saturation-core.test.ts` (**DoD**): tanh, atan and hard clip are exactly odd; asym is not. Symmetric curves
  have no 2nd or 4th harmonic (< −120 dB, DFT of a bin-exact sine). Asym has a 2nd harmonic above −30 dB. The
  small-signal gain is 1 at every drive (slope, and a −80 dBFS sine within 0.001 dB). |y| ≤ 1 for any input, including
  ±∞ and NaN. Table points equal the pure function (float32), and the interpolated lookup is within 1e-4 (smooth
  curves) or h/4 (hard clip, h = table step).
- `vocal-eq-core.test.ts`: the high-pass Q on the node is in dB (−3.0103). Butterworth is −3.01 dB at fc and −12.3 dB
  one octave below. A linear Q placed on the node directly would resonate (above −2.5 dB at fc). The coefficients agree
  with bands-core's independent derivation. The bell reaches its exact gain at f0, the shelf is half its gain at f0, and
  0 dB is exactly flat.
- `vocal-sends-core.test.ts`: 1/8 dotted at 150 bpm = 300 ms, plus the other note values. Feedback clamping. The IR
  equals convolution-core's generator and is decorrelated. Duck parameters (off = ratio 1).
- `vocal-chain-core.test.ts`: order validation, `moveStage`, latency sum, bypass gains.
- `vocal-nodes.test.ts` and `vocal-chain.test.ts` use the mock context extended in `vocal-test-mock.ts`, which records
  input indices and adds WaveShaper, Convolver and AudioBuffer. The EQ, de-esser and saturator graphs match the cores
  (biquad type, frequency and dB Q). The de-esser compressor's input 0 is the high band, input 1 is the detector, and
  the low band never reaches it. **Ducking: the dry vocal feeds input 1 of both return compressors.** Also the delay
  loop and its filters. The chain is wired in series for four orders. Every slot path is either wet (through the
  processor) or dry. Latency = sum of the stages, and `engine.setProcessor` delays dry by it. Bypass ramps. A reorder
  fades to 0, keeps the old wiring while waiting, rewires, then ramps to 1. Queued reorders. Invalid orders. Dispose.

## Bass sound design

DSP for the bass sound-design and glitch lessons (Phase 14): an FM / phase-modulation operator pair, distortion as a
sound source, a formant (vowel) filter and a comb filter, chained with a final low-pass. Each block keeps its maths in
a pure, unit-tested `bass-*-core.ts` file. `bass.worklet.ts` registers one AudioWorklet processor per block and only
moves buffers and messages. `bass-graph.ts` builds the nodes. The test bench is at `/dev/bass`
(`src/pages/dev/bass.astro`).

```ts
import {
  BASS_PRESETS,
  attachBassChainToEngine,
  createBassChain,
} from '../audio/bass';

await engine.start(); // inside a user gesture
const chain = await createBassChain(engine.context!, {
  params: BASS_PRESETS[0].chain,
});
const detach = attachBassChainToEngine(engine, chain); // processor slot -> safety limiter
chain.applyPreset(BASS_PRESETS[3].chain); // talking growl
chain.noteOn(55); // A1; chain.noteOff() releases
chain.setParams({ formant: { vowel: 2 } }); // knob drag: 10 ms glide in the worklet
chain.setBypass('comb', false); // 20 ms wet/dry crossfade
```

### Chain (`bass-chain-core.ts`, `bass-graph.ts`)

```text
FM source -> [distortion] -> [formant] -> [comb] -> [low-pass] -> level -> output
stage:  in -+-> worklet (or native biquad) -> wet -+-> out
            +-> [delay = stage latency] -> dry ----+
```

- **Order** is fixed (`BASS_STAGE_ORDER`). `createFmSource`, `createDistortionStage`, `createFormantStage`,
  `createCombStage` and `createFilterStage` also work on their own, so a lesson can build a shorter chain.
- **Bypass:** effects crossfade wet and dry over 20 ms. The distortion's dry path is delayed by its latency, so the
  chain latency does not depend on bypass. For the FM source, bypass sends index 0 and no feedback: the bare carrier
  sine (the "sine" preset).
- **Matched bypass (spec §5, on by default):** bypassing the formant stage can drop the level by about 15 dB, and
  "louder sounds better" would then decide the comparison. Each effect stage (distortion, formant, comb, low-pass)
  taps its input and its processor output (before the wet/dry gains, so it measures in either state). Each tap is the
  engine's rough K-weighting (38 Hz high-pass, +4 dB shelf at 1681 Hz, shared in `k-weighting.ts`) into an
  AnalyserNode, so stage matching weighs loudness like the engine's A/B matcher. Every 50 ms it adds the silence-gated
  mean squares to `stageMatchStep` (`bass-match-core.ts`, loudness.ts's controller with drift correction off). A tick
  counts at most the 2048 samples it read (46 ms at 44.1 kHz), so throttled background-tab timers cannot reach the
  threshold early. After 2 s of gated material the trim `outDb − inDb` (clamped ±24 dB) is set once and held, and the
  measurement stops: a static offset, not an AGC. While bypassed, the dry path plays at that trim, so on and off sit
  at the same loudness. A new trim on an audible (bypassed) path glides over 0.5 s, the engine matcher's glide; bypass
  toggles and preset resets use the 20 ms crossfade.
  - `stage.setParams(...)` (and `chain.setParams`) re-measures 250 ms after the last change (`createRemeasureScheduler`),
    holding the trim meanwhile. `chain.applyPreset` resets every trim to 0 dB and measures afresh.
  - Upstream changes: in the chain, a change to a stage's parameters or bypass, or any FM parameter, also changes
    every later stage's input, so all later effect stages re-measure (debounced, trim held). Example: toggling the
    distortion re-measures the formant, comb and low-pass trims. Stages built on their own with the factories do not
    know their neighbours: call `stage.scheduleRemeasure()` yourself after an upstream change.
  - `stage.getMatchState()` / `chain.getMatchStates()` return `{ enabled, matched, measuring, trimDb }` per stage for
    a badge. `stage.setMatchedBypass(false)` / `chain.setMatchedBypass(false)`, or the `matchedBypass: false` option of
    the factories and `createBassChain`, switch it off (plain unity bypass). `stage.remeasure({ reset })` restarts it.
  - The FM source has no matched bypass: its "off" (a sine) cannot be measured while it is on.
  - All of this is additive: existing calls keep working unchanged.
- **Engine:** `attachBassChainToEngine` puts the chain in the processor slot, so it always plays through the safety
  limiter and master volume. Like the synth, it sets the A/B to B and turns loudness matching off (the dry bus is
  silent, so there is nothing to match). The slot input is a dead end. `detach()` restores both settings.
- **Disposal:** the caller owns the chain. `detach()` does not dispose it, and `chain.dispose()` and `detach()` are
  safe in either order (dispose leaves the chain output's connection to the engine for `setProcessor(null)` to
  remove).
- **Latency:** FM decimator (16 samples at 4×) + distortion round trip (32 samples) = 48 samples (1.1 ms at
  44.1 kHz), reported as `latencySeconds`.
- **Parameters** travel as port messages. Every core smooths its control values with a 10 ms one-pole, so knob drags
  do not zipper. The FM pair applies changes at once while no note sounds. Mode switches (soft → fold) are instant.
- **Low-pass:** a native lowpass `BiquadFilterNode`, Q from synth-core's `resonanceToQ` written to the node in dB.

### Oversampling (`bass-oversample.ts`)

The FM pair and the four distortion curves run at 4× the sample rate (`oversample: 1 | 2 | 4` per chain). The
anti-alias filter is a Kaiser-windowed sinc, 32·factor + 1 taps, β = 8, −6 dB at 0.92 × the base Nyquist. At
4×/44.1 kHz it is flat (±0.1 dB) to 15 kHz and more than 75 dB down above 24.1 kHz, so anything that would fold back
below 20 kHz is cut by at least 75 dB. A little may fold into 20–22 kHz. The up and down filters are polyphase, and
the round trip is exactly 32 base samples at 2× and 4×.

Measured aliasing (largest off-harmonic component below 20 kHz, re the strongest harmonic):

| Signal                                                | 1×     | 4×     |
| ----------------------------------------------------- | ------ | ------ |
| FM 110 Hz, ratio 1, index 12, full feedback           | −94 dB | −94 dB |
| FM 440 Hz screech, ratio 3, index 12                  | −44 dB | −96 dB |
| Hard clip, 1234 Hz sine, 18 dB drive                  | −41 dB | −68 dB |
| Triangle fold, 110 Hz at −6 dBFS, 6 dB drive, 4 folds | −50 dB | −83 dB |
| Triangle fold, same, 8 folds                          | −42 dB | −72 dB |

Bass notes rarely alias with FM (Carson's bandwidth 2·(index + 1)·fm is 1.4 kHz at 55 Hz, index 12). Oversampling
is what keeps bright, high patches and the folders clean. Limit: the triangle folder's corners have unlimited
bandwidth, so a high note at extreme drive × folds (1234 Hz, gain 40) still aliases (−19 dB).

### FM / phase modulation (`bass-fm-core.ts`)

`m = sin(2π·φm + feedback·(m₁ + m₂)/2)`, `y = amp(t)·level·sin(2π·φc + index(t)·m)`, with φm at ratio × the
carrier frequency.

- Phase modulation, as in "FM" synths: with a sine modulator the lines sit at fc ± n·fm with amplitudes J_n(index).
  `besselJ` and `fmSpectrum` predict them (negative frequencies fold with a sign flip), for plots.
- Feedback (0..1) averages the modulator's last two outputs (the DX7 trick against oscillation at Nyquist) and bends
  it from a sine towards a saw.
- `index(t) = clamp(index + indexEnv.amount·env(t), 0, 12)`, with synth-core's ADSR. An amplitude ADSR gates the
  note. A note from silence restarts both phases at 0.
- Ranges: ratio 0.25–16, index 0–12, level −60..0 dB.

### Distortion (`bass-distortion-core.ts`)

`y = f(g·x + bias) − f(bias)` with `g = 10^(drive/20)`, times `1 + 2·folds` for the folders. Then a 15 Hz DC blocker (a
biased curve's mean follows the signal, so a note onset is a DC step; at 15 Hz its decay is 10.6 ms rather than 32 ms
at 5 Hz, for about 0.5 dB of loss at E1, 41.2 Hz)
and the output trim.

| Mode           | f(u)                          | Notes                                                           |
| -------------- | ----------------------------- | --------------------------------------------------------------- |
| `soft`         | tanh(u)                       | odd harmonics                                                   |
| `hard`         | clamp(u, −1, 1)               | odd harmonics                                                   |
| `sineFold`     | sin(π/2·u)                    | ±1 at u = ±(1 + 2n): a full-scale input folds `folds` times     |
| `triangleFold` | reflects u back into −1..1    | identity inside ±1                                              |
| `crush`        | quantise clamp(u), 2^(1−bits) | mid-tread, 2^bits + 1 levels, sample-and-hold to `downsampleHz` |

- With bias 0 every curve is odd, so only odd harmonics. Bias ≠ 0 adds even harmonics. The bias offset is
  subtracted, so silence stays silent.
- `crush` is not oversampled (its aliasing is the effect) but is delayed by the same 32 samples, so the stage latency
  does not depend on the mode.

### Formant filter (`bass-formant-core.ts`)

Two or three parallel RBJ band-passes (constant 0 dB peak, Web Audio's "bandpass" formula), Q = F/bandwidth, summed
with per-band gains, then wet/dry and output gain (the narrow bands remove energy, and the presets add it back).

- **Vowels:** F1–F3 from Peterson & Barney (1952), "Control methods used in a study of the vowels", JASA 24(2),
  175–184, Table II, adult male averages: a /ɑ/ 730/1090/2440, e /ɛ/ 530/1840/2480, i /i/ 270/2290/3010, o /ɔ/
  570/840/2410, u /u/ 300/870/2240 Hz. These match the table as reprinted in Cook (ed.), _Music, Cognition, and
  Computerized Sound_ (checked against https://www.cs.princeton.edu/courses/archive/spr99/cs325/formants.html in the 14.1 review). The bandwidths (80/90/120 Hz) and gains (0/−6/−12 dB) are design choices, not
  from the paper.
- **Morph:** position 0..4 walks a → e → i → o → u, interpolating frequency and bandwidth in log frequency and gain in
  dB. `vowelB` plus `morph` 0..1 blend any two vowels directly. A raised-cosine LFO adds
  `lfoDepth·(1 − cos 2πφ)/2` to the morph (one cycle = A → B → A). Coefficients are recomputed every 16 samples.

### Comb filter (`bass-comb-core.ts`)

- Feed-forward `y = (x + g·LP(x[n−D]))/(1 + |g|)`, feedback `w = (1 − |g|)·x + g·LP(w[n−D])`. D = fs/f0 (linear
  interpolation for the fraction), clamped to 2 ≤ D ≤ fs/20 Hz. Peaks at k·f0 for g > 0, notches halfway (swapped for
  g < 0).
- `|g| ≤ 0.95`, so the loop always decays. Damping is a one-pole low-pass in the delayed path (unity at DC).
- Normalised: the gain never exceeds 1, so the comb never boosts (a 0.95 feedback comb would peak at +26 dB). For
  g > 0 the peak (at DC) is exactly 1; for g < 0 with damping it is below 1.
  `combMagnitude` is the analytic response of the whole stage.

### Presets and safety (`bass-presets.ts`, `bass-render.ts`)

Presets: `sine`, `fm-growl`, `folded-growl`, `talking-growl` (formant u → a → u, LFO a quarter note at 140 bpm) and
`comb-metallic`. `renderBassChain` runs the same cores in the same 128-sample blocks as the worklets, then the
low-pass, the level and the real `BrickwallLimiter`. Each preset at E1, A1, E2 and A2 (2 s held, 1 s release), from
`bass-safety.test.ts`:

| Preset        | Pre-limiter peak (E1 / A1 / E2 / A2), dBFS | Limiter GR |
| ------------- | ------------------------------------------ | ---------- |
| sine          | −3.0 / −3.0 / −3.0 / −3.0                  | 0.0 dB     |
| fm-growl      | −2.9 / −3.4 / −3.1 / −2.2                  | 0.0 dB     |
| folded-growl  | −3.5 / −3.6 / −3.5 / −2.9                  | 0.0 dB     |
| talking-growl | −3.2 / −3.0 / −2.0 / −2.4                  | 0.0 dB     |
| comb-metallic | −9.4 / −9.0 / −5.5 / −3.1                  | 0.0 dB     |

Every output stays ≤ −1 dBFS, and the test fails if a preset needs more than 6 dB of limiter gain reduction. Every
block at its most extreme settings is also rendered (hard clip, triangle fold, sine fold, crush and soft clip, with
feedback and feed-forward combs at g = ±0.95, at 44.1 and 48 kHz) and stays capped at −1 dBFS. Because the limiter
maps NaN and ±∞ to silence, the render also counts non-finite samples before the limiter, and the test requires
zero.

Matched bypass is rendered too: for each stage a preset switches on, `measureStageTrimDb` measures the trim the
graph would settle on (stage input and output, K-weighted, 2048-sample blocks into `stageMatchStep`, A1 held 3 s).
That stage is then rendered bypassed at that trim, at every note. The trims run from −7.9 dB (talking growl, formant)
to +7.8 dB (talking growl, distortion). Every render stays ≤ −1 dBFS with 0.0 dB of limiter gain reduction (the test
allows 6 dB).

### Bass tests

- `bass-oversample.test.ts`: Kaiser and I0 values, linear phase, unity DC gain. The 4× response is flat to 15 kHz and
  below −75 dB above 24.1 kHz. The round trip is the input delayed by exactly 32 samples. Images and aliases are
  rejected by more than 75 dB.
- `bass-fm-core.test.ts`: Bessel values. **Index 0 is a pure carrier, sample for sample. Ratio 3 puts lines at
  fc ± n·fm with amplitudes |J_n(index)| (within 1e-3) and nothing at multiples of fm.** Bypass, the index envelope,
  feedback brightening, peak ≤ level, aliasing (table above), latency, note off, sanitising.
- `bass-distortion-core.test.ts`: the transfer curves, and fold count = number of reflections of a full-scale ramp.
  **No bias: odd-symmetric, 2nd/4th/6th/8th harmonics below −120 dB. Bias 0.3: 2nd harmonic above −40 dB. More folds
  put more energy above the 5th harmonic. The quantiser step is 2^(1−bits), with 2^bits + 1 levels.**
  Sample-and-hold, DC blocker, equal latency in every mode, aliasing.
- `bass-formant-core.test.ts`: **each vowel's bank response peaks within 5 % of the table frequencies. Morphs
  interpolate (halfway = geometric mean, monotonic, exact ends) and the peaks follow.** The LFO, wet/dry, stability
  under a 20 Hz sweep.
- `bass-comb-core.test.ts`: D = fs/f0. **Peaks at k·f0 within 1 % (integer and fractional delays), feed-forward
  notches at (k + ½)·f0, and negative feedback swaps them. The gain never exceeds 1 (exactly 1 at DC for g > 0;
  below 1 for g < 0 at a high f0 with damping). An impulse at the 0.95 feedback
  clamp decays below 1e-6 within 10 s, and ±1 noise stays within ±1.** The impulse response matches `combMagnitude`.
- `bass-worklet.test.ts`: the worklet imports the cores and has no maths of its own. The four processors register.
  Each effect's output equals its core's. Note on/off and params messages.
- `bass-graph.test.ts`: node options, wet/dry slots and the latency-matched dry delay, bypass ramps, chain order,
  presets reach every stage, dispose, and the engine path through the safety limiter to the destination. **Matched
  bypass: a stage whose output is 15 dB below its input sets a −15 dB trim after 2 s, holds it while the levels
  change, plays the bypassed path at that trim, re-measures 250 ms after the last parameter change, and turns off on
  request; presets reset every trim.** Dispose then detach, and detach then dispose, do not throw (the mock throws on
  disconnecting a missing connection, as browsers do).
- `bass-match-core.test.ts`: the static trim (held while measuring, set once, never follows later level changes),
  the silence gate, re-measure versus reset, the ±24 dB clamp, and the badge info. `bass-graph.test.ts` adds the
  K-weighted taps, the 0.5 s trim glide, the per-tick time clamp (10 late ticks do not match), and upstream changes
  (toggling distortion re-measures formant, comb and low-pass but not distortion; a comb change re-measures comb and
  low-pass; an FM change re-measures every stage). `k-weighting.test.ts` checks the filters equal engine.ts's.

## Glitch and granular

DSP for the glitch and granular ear-candy lesson (14.4): tempo-synced stutter/retrigger, reverse, tape-stop and
tape-start, slice-shuffle, a granular engine, and bit and sample-rate reduction, driven by a one-bar glitch sequencer.
All maths is in pure, unit-tested `glitch-*-core.ts` files. `glitch.worklet.ts` registers one AudioWorklet processor
per stage and only moves buffers and messages. `glitch-graph.ts` builds the nodes. The test bench is at `/dev/glitch`
(`src/pages/dev/glitch.astro`). The material is Song A's `synths_140_wet` stem (140 bpm, 8 bars); resampled bass
rendered offline from the bass chain can go through the same chain later. Song A and Song B never mix: the bench
loads only the Song A synths stem, through the engine's song guard.

```ts
import {
  GLITCH_PRESETS,
  attachGlitchChainToEngine,
  createGlitchChain,
  parsePattern,
} from '../audio/glitch';

await engine.start(); // inside a user gesture
await engine.loadStems(synthsStemOnly, audioBase); // Song A, synths_140_wet
const chain = await createGlitchChain(engine.context!, {
  params: GLITCH_PRESETS[0].chain,
});
const detach = attachGlitchChainToEngine(engine, chain); // processor slot -> safety limiter
engine.play();
// the attached chain follows the transport by itself: play() posts the new bar 1, stop clears it
chain.setPattern(parsePattern('s s s s . . r r x x x x t t f f'));
chain.applyPreset(GLITCH_PRESETS[3].chain); // granular cloud
chain.setBypass('crush', false); // 20 ms wet/dry crossfade
```

### Chain (`glitch-chain-core.ts`, `glitch-graph.ts`)

```text
in -> [stutter] -> [reverse] -> [tape] -> [shuffle] -> [granular] -> [crush] -> level -> out
stage:  in -+-> worklet -> wet -+-> out        (bypass = 20 ms wet/dry crossfade)
            +-> dry ------------+
```

- **A processor, not a source.** The chain processes the playing stems in the engine's processor slot, so A is the dry
  stem and B the glitched one, and B always ends in the safety limiter and master volume. `attachGlitchChainToEngine`
  turns loudness matching off (a glitch pattern changes the level from step to step, so a static match gain means
  nothing; the presets are levelled to sit near the dry stem). `detach()` restores it.
- **Clock.** Every stage works in absolute sample frames: `currentFrame + i` in the worklet, the sample index offline.
  The transport is the frame of bar 1, `round(engine.transportStartTime × sampleRate)`, posted to every stage
  automatically: `attachGlitchChainToEngine` subscribes to `engine.onTransportChange`, so every `play()` posts the
  new bar 1 and `stop()`, the natural end of a non-looping play and `close()` clear it. `detach()` unsubscribes.
  (`chain.setTransportStart(time)` sets it by hand, for an unattached chain.) With no transport every stage is a
  wire.
- **Lifetime.** `chain.dispose()` stops the worklets but leaves the output connected to the engine's slot, so
  `dispose()` and `detach()` work in either order. If creating the chain fails part-way (a module or node error),
  the stages already made are disposed before the error is rethrown. A late `detach()` after another processor has replaced the chain leaves the newer processor and its matching setting alone. A throwing transport listener is logged and cannot break `play()`, `stop()` or `close()`.
- **Latency: none.** Every stage records its input into a ring buffer indexed by absolute frame (`CaptureRing`) and
  reads only the past, so the chain reports `latencySeconds: 0`.
- **Crush** is the bass chain's distortion stage (`createDistortionStage`, processor `fl-bass-distortion` from
  `bass.worklet.ts`) in `crush` mode with 0 dB drive and no bias: `quantize` plus sample-and-hold from
  `bass-distortion-core.ts`, at 1× (no oversampling, no latency), with its loudness-matched bypass off. Reused, not
  duplicated.
- **Parameters** travel as port messages (`params`, `pattern`, `transport`, `dispose`).

### Tempo grid and sequencer (`glitch-sequencer-core.ts`)

- Divisions 1/4 to 1/64 and their triplets. At 140 bpm and 44.1 kHz: beat 18900 samples, 1/16 step 4725, bar 75600
  (8 bars = the stem's 604800), 1/32 = 2362.5, 1/64 = 1181.25, 1/64T = 787.5.
- **Sample-accurate:** grid boundary k from frame t0 is `t0 + round(k·L)`, rounded per point and never accumulated.
  A 1/32 at 140 bpm alternates 2362 and 2363 samples, and 32 of them are exactly one bar.
- **Pattern:** 16 steps per bar (1/16 in 4/4), each `off`, `stutter`, `reverse`, `tapestop`, `tapestart`, `shuffle` or
  `freeze` (granular freeze), with an optional per-step division. Text form for presets and the bench: `. s r t u x f`,
  with an optional `:1/32` (`parsePattern`, `formatPattern`). Consecutive identical steps merge into one run
  (`s s s s` is one stutter lasting a beat). Runs never cross the bar line, so each bar starts afresh.
  `runAt(pattern, transport, t)` gives the run playing at frame t with its exact first and last frames.

### Time-warp stages (`glitch-warp-core.ts`)

Each effect maps output frame t to a read position p(t) in the stage's own recorded input, made of segments: dry
(p = t, the input passed through bit-exact), linear (p = p0 + rate·(t − t0), constant gain) or tape (p = p0 + D·F(u)).
Every map is causal (p ≤ t). The first 2 ms of every segment crossfade from the previous segment, extended past its
end, with a raised cosine (`crossfadeWeight`, symmetric so correlated reads keep their level). Fractional positions use
4-point Hermite (Catmull-Rom) interpolation, which is exact for quadratics.

| Stage   | Plays                    | Behaviour                                                                                                                  |
| ------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| stutter | `stutter` runs           | captures the slice of `division` starting at the run start and replays it every `division`; repeat 0 is the live signal    |
| reverse | `reverse` runs           | every `division`, plays the slice just heard backwards (p = t0 − 1 − (t − t0)), starting on the sample just played         |
| tape    | `tapestop` / `tapestart` | stop: speed (1 − u)^curve over the run, pitch 12·log2(speed), last 10 % fades out; start: speed u^curve from a held sample |
| shuffle | `shuffle` runs           | bar cut into `slices` equal slices; slice j plays slice perm[j], this bar's copy if already heard, else the previous bar's |

- Stutter: `repeats` (0 = until the run ends, else dry after N), `pitchStepSt` per repeat (rate 2^(r·step/12), clamped
  0.25–4×, wrapping inside the slice when faster than 1×), `decayDb` per repeat. Repeat 0 is the live signal, so a run
  starts without a seam.
- Tape start splice: a tape start lags behind the music by the distance it did not travel (half the run for a
  linear ramp), so at the end of the run it jumps back to the live signal. The 2 ms crossfade hides the click,
  but the audio still splices from the slowed material to the present.
- Tape: position is the integral of speed, (1 − (1 − u)^(c+1))/(c+1) of the run for a stop and u^(c+1)/(c+1) for a
  start, so a linear stop travels half the run and is −12 st half-way. `curve` 0.5..3.
- First bar: in the bar right after the transport origin there is no previous bar, so a slice that would come
  from it (perm[j] > j) plays straight (slice j itself) instead of silence.
- Stutter repeats decayed below −120 dB are silent (gain 0).
- Shuffle orders: `random` (seeded Fisher–Yates with mulberry32, deterministic for a seed, optionally reseeded per
  bar), `reverse`, `swapPairs`, `custom`. Slice j uses this bar's copy of slice perm[j] when perm[j] ≤ j (already
  heard), else the previous bar's, so the shuffle never needs audio from the future.
- Rates above 1× are not band-limited, so pitched-up stutters alias a little, as in most glitch plugins.

### Granular engine (`glitch-granular-core.ts`)

| Parameter           | Range                                                                        |
| ------------------- | ---------------------------------------------------------------------------- |
| grain size          | 5–500 ms                                                                     |
| density             | 1–400 grains/s, lowered so overlap (density × size) ≤ 100                    |
| position, scan      | 0..1 of a 2 s window behind the newest audio; scan −2..2× real time          |
| spray               | ± 0–1000 ms random position jitter                                           |
| pitch               | −24..24 st, plus random spread ± 0–24 st; pitch + spread ≤ 24 st (4×)        |
| window              | Hann, Gaussian (σ = 0.15, shifted to 0 at the edges), trapezoid (25 % ramps) |
| stereo spread       | random balance per grain, ± 0..1 (centre = unity in both channels)           |
| freeze              | holds the position and stops recording                                       |
| jitter, mix, output | onset jitter (± half an interval), wet share, wet trim                       |

- **Scheduling:** one grain every fs/density samples (onset k = round(k·fs/density) without jitter). Each grain draws
  four values from a seeded mulberry32, always in the same order (jitter, spray, pitch, pan), so the same seed gives the
  same cloud. Every freeze run and every new transport (a new play) restarts the scheduler from the seed, so
  each sounds the same; grains already sounding finish their windows (nothing is cut, so a stop does not click). Warm start pre-schedules the grains that would already be under way, so a cloud starts full. At most 128
  grains sound at once.
- **Normalisation:** each grain is scaled by 1 / max(1, overlap × mean(window)) (Hann mean 1/2, energy 3/8; trapezoid
  3/4 and 2/3; Gaussian by Simpson's rule). A coherent source then sums to its own level on average. At overlap 2 the
  Gaussian and trapezoid sums ripple up to 4/3 of the mean; from overlap 4 the ripple is under 5 %. Uncorrelated grains
  sum in power and come out quieter, so presets add make-up gain. The limiter catches the rest.
- **Stream stage:** `cloud` mode is always on (head `position × 2 s` behind the newest audio, moving at `scan`: 1 keeps
  the lag, 0 stands still until it leaves the window and jumps back). `steps` mode is a wire except in `freeze` runs:
  the first grain's worth of audio plays dry (the downbeat), then recording stops and a cloud of grains from the run
  start plays until the run ends, with 2 ms dry/wet crossfades. Grain positions are clamped so a grain never reads
  audio not yet recorded or already overwritten.

### Presets and safety (`glitch-presets.ts`, `glitch-render.ts`)

Presets, all at 140 bpm: `stutter-roll` (beat 3 repeats a 1/16, beat 4 rolls at 1/32 then 1/64, +1 st per repeat),
`tape-stop` (tape start on the downbeat, tape stop over the last beat), `shuffle` (8 slices, seed 7), `granular-cloud`
(90 ms Hann grains, 50/s, ±120 ms spray, half-speed scan, mix 0.6), `frozen-grain-pad` (each bar's downbeat frozen into
150 ms Gaussian grains) and `everything-glitch` (stutter, reverse, shuffle, tape stop and a frozen octave-up tail in
one bar, crushed to 8 bits at 11025 Hz). `renderGlitchChain` runs the same cores in the same 128-sample blocks on the
same frame clock, then the level and the real `BrickwallLimiter`. All 8 bars of Song A's synths stem, from
`glitch-safety.test.ts` (the dry stem peaks at −6.0 dBFS, RMS −19.9 dBFS):

| Preset            | Pre-limiter peak | Limiter GR | RMS        |
| ----------------- | ---------------- | ---------- | ---------- |
| stutter-roll      | −6.0 dBFS        | 0.0 dB     | −19.9 dBFS |
| tape-stop         | −6.6 dBFS        | 0.0 dB     | −20.1 dBFS |
| shuffle           | −6.0 dBFS        | 0.0 dB     | −19.9 dBFS |
| granular-cloud    | −3.8 dBFS        | 0.0 dB     | −19.9 dBFS |
| frozen-grain-pad  | −6.1 dBFS        | 0.0 dB     | −21.1 dBFS |
| everything-glitch | −5.8 dBFS        | 0.0 dB     | −20.1 dBFS |

Every output stays ≤ −1 dBFS, and the test fails if a preset needs more than 6 dB of limiter gain reduction. The real
stem is decoded with ffmpeg, and that part skips when the FLAC or ffmpeg is missing. A synthetic worst case (noise
bursts and square waves at the stem's peak) always runs, and every stage on at its loudest settings with a full-scale
input stays capped at −1 dBFS.

### Glitch tests

- `glitch-sequencer-core.test.ts`: division lengths at 140 bpm (straight and triplet). **1/32, 1/64, 1/32T and 1/64T
  slices land on integer boundaries within half a sample of the exact grid and fill a bar exactly (75600).** Grid
  inversion, transport offsets, 141 bpm bars, pattern parsing, run merging, `runAt` edges in any bar.
- `glitch-buffer-core.test.ts`: mulberry32 determinism and uniformity, Hermite exactness on quadratics (and 3× better
  than linear on a sine), the ring buffer by absolute index, the 2 ms raised-cosine fade.
- `glitch-warp-core.test.ts`: **each stutter repeat replays the captured slice; repeats N; decay per repeat; pitch rate
  2^(r·step/12) with wrap; reverse reads t0 − 1 − k; tape speed, pitch curve (−12 st half-way, −24 st at 3/4) and
  position = ∫ speed (checked numerically); shuffle is a deterministic permutation for a seed and plays the newest copy
  of each slice. No clicks: across stutter, pitched stutter, reverse, tape and shuffle patterns, no sample-to-sample
  step exceeds 3× the input's own largest step, and the same stutter with the fade switched off fails that check.**
- `glitch-granular-core.test.ts`: **window means and energies (analytic and numerical); the normalised window sum
  averages min(1, overlap × mean) with bounded ripple; a coherent full-scale source through 20× overlap stays under
  1.25. Scheduling: onsets at round(k·fs/density), count = density × duration, jitter within ± half an interval,
  positions within head ± spray (and really spread), pitch and pan within their spreads, seed determinism, warm
  start.** The grain cap, freeze runs (the cloud outlives the input, then stops), cloud determinism, the freeze param.
- `glitch-worklet.test.ts`: the worklet imports the cores and has no maths of its own; five processors register; each
  output equals its core's on the same input and `currentFrame`; messages; null transport; dispose.
- `glitch-graph.test.ts`: node options, slots and bypass ramps, crush on the bass distortion worklet at 1×, chain order,
  transport frames, presets reaching every stage, dispose, `engine.transportStartTime`, and the engine path through the
  safety limiter to the destination.
- `glitch-safety.test.ts`: the offline renders above.
- Also covered: shuffle from bar 1 has no silent slices; the −120 dB stutter floor; pitch + spread and overlap limits; a frozen 500 ms grain at 4× keeps reading real audio; every freeze run and every new play restarts the cloud from the seed; the chain follows play, stop and the natural end without a sync call; a failed creation releases its stages; dispose and detach in either order.
