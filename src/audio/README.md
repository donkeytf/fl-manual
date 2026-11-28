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
