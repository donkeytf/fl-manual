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
| `setLoop(bool)`                                                           | Loop on/off, also applied to playing sources.                                                                             |
| `setStemGainDb(id, db)`, `setStemMute(id, bool)`, `setStemSolo(id, bool)` | Per-stem mix. Any solo plays only soloed stems; mute wins over solo.                                                      |
| `setProcessor(p \| null)`                                                 | Plugs `{ input, output, latencySeconds?, dispose? }` into the processor slot. `null` = passthrough.                       |
| `setBypass(bool)` / `bypassed`                                            | `true` = hear A (dry), `false` = hear B (processed). 30 ms linear crossfade, no clicks.                                   |
| `setMatchingEnabled(bool)` / `getMatchState()`                            | Loudness matching (on by default). Returns `{ enabled, matched, gainDb, targetDb }`.                                      |
| `setMasterVolumeDb(db)` / `masterVolumeDb`                                | Default −12 dB, clamped to ≤ 0 dB. `-Infinity` = silent.                                                                  |
| `getLevels('pre' \| 'post')`                                              | `{ peakDb, rmsDb }` from AnalyserNodes (max of the two channels), floored at −100 dB.                                     |
| `limiterReductionDb`                                                      | Latest limiter gain reduction posted by the worklet (about every 50 ms).                                                  |
| `context`, `state`, `loadedStems`, `stemSet`, `stemStates`                | Read-only state.                                                                                                          |
| `close()`                                                                 | Stops playback and closes the context. Create a new engine afterwards.                                                    |

Pure helpers (also exported or importable): `validateStemSet`, `parseManifest`, `stemsForSong`, `loadManifest`
(`manifest.ts`); `matchGainDb`, `smoothDb`, `integrateMeanSquare`, `matchStep` (`loudness.ts`); `BrickwallLimiter`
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
resets the loudness measurement but keeps the current gain.

## Loudness matching

- Two analysis taps: the dry bus, and the processor output before the matching gain. Each tap is rough K-weighting
  (native biquads: 38 Hz high-pass and a +4 dB high shelf at 1681 Hz, the BS.1770 shape but not exact coefficients)
  feeding an AnalyserNode (mono down-mix, 2048 samples).
- Every 50 ms: the block mean square of each tap goes into a one-pole integrator (τ = 0.4 s, short-term window). The
  target is `matchGainDb(rmsDry, rmsWet) = 20·log10(rmsDry / rmsWet)`, clamped to ±24 dB. The applied gain follows with
  `smoothDb` (τ = 0.3 s).
- If either path is below −60 dBFS (silence), the gain is held.
- `matched` is true when matching is on, both paths are measurable, the target is not at the ±24 dB clamp, and the
  applied gain is within 1 dB of the target.
- This is not a calibrated LUFS meter: no gating and no exact filter coefficients. It is meant to remove the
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

`npm test` runs `loudness.test.ts`, `limiter-core.test.ts`, `manifest.test.ts`, `mix.test.ts` and `engine.test.ts`.
The engine tests use a mock `AudioContext` in `test-support/` to cover the gesture guard, the output chain order,
synced start and loop points, the processor slot and the crossfade.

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
