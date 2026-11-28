/** Small Web Audio helpers shared by the vocal chain node factories. */

/** Smoothing time constant for parameter moves (setTargetAtTime), s. */
export const PARAM_SMOOTH_SECONDS = 0.01;

/** Disconnects, ignoring "not connected" errors. */
export function safeDisconnect(from: AudioNode, to?: AudioNode): void {
  try {
    if (to) from.disconnect(to);
    else from.disconnect();
  } catch {
    // already disconnected
  }
}

/** Linear ramp from the current value to `target` over `seconds` (click-free switch). */
export function rampTo(
  param: AudioParam,
  target: number,
  now: number,
  seconds: number,
): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(target, now + seconds);
}

/** Smooth move towards `target` (one-pole, PARAM_SMOOTH_SECONDS). */
export function smoothTo(param: AudioParam, target: number, now: number): void {
  param.setTargetAtTime(target, now, PARAM_SMOOTH_SECONDS);
}
