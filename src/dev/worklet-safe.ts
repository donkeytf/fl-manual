/**
 * Files the Preact Vite preset must NOT transform.
 *
 * In `astro dev`, @prefresh/vite prepends an HMR runtime (`/@vite/client`, `self.$RefreshReg$`,
 * a WebSocket) to every module except `?worker` entries. The audio worklets are loaded as
 * `?worker&url` entries, but their imports (limiter-core.ts, compressor-core.ts, ...) are
 * ordinary modules and get the preamble. Inside an AudioWorkletGlobalScope that preamble
 * throws while the module evaluates, `registerProcessor()` is never reached, and
 * `audioWorklet.addModule()` still resolves. Result: "The node name 'fl-safety-limiter' is
 * not defined in AudioWorkletGlobalScope" on every dev-server page, secure context or not.
 *
 * Everything the worklets import lives in src/audio (pure TS, no components), so that
 * directory is excluded. `npm run build` and `npm run preview` are unaffected (no HMR).
 * src/dev/worklet-safe.test.ts checks the worklet import graph stays inside it.
 */
export const PREACT_EXCLUDE: RegExp[] = [
  /node_modules/,
  /[\\/]src[\\/]audio[\\/]/,
];
