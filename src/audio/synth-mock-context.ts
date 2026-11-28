/**
 * Test-only additions to the shared Web Audio mock (src/audio/test-support/) for the synth:
 * oscillators with PeriodicWaves, stereo panners and biquads with a detune param.
 * Imported by synth tests only; nothing in the site bundle imports it.
 */

import {
  MockAudioContext,
  MockNode,
  MockParam,
} from './test-support/mock-audio-context';

export class MockOscillator extends MockNode {
  type = 'sine';
  frequency = new MockParam(440);
  detune = new MockParam(0);
  wave: MockPeriodicWave | null = null;
  startCalls: number[] = [];
  stopCalls: number[] = [];
  onended: (() => void) | null = null;
  constructor(ctx: MockAudioContext) {
    super(ctx, 'oscillator');
  }
  setPeriodicWave(w: MockPeriodicWave) {
    this.wave = w;
    this.type = 'custom';
  }
  start(when = 0) {
    this.startCalls.push(when);
  }
  stop(when = 0) {
    this.stopCalls.push(when);
  }
}

export class MockPanner extends MockNode {
  pan = new MockParam(0);
  constructor(ctx: MockAudioContext) {
    super(ctx, 'panner');
  }
}

export class MockBiquadWithDetune extends MockNode {
  type = 'lowpass';
  frequency = new MockParam(350);
  Q = new MockParam(1);
  gain = new MockParam(0);
  detune = new MockParam(0);
  constructor(ctx: MockAudioContext) {
    super(ctx, 'biquad');
  }
}

export interface MockPeriodicWave {
  real: Float32Array;
  imag: Float32Array;
}

export class SynthMockContext extends MockAudioContext {
  waves: MockPeriodicWave[] = [];
  constructor(options?: { sampleRate?: number }) {
    super({ sampleRate: 44100, ...options });
  }
  createOscillator() {
    return new MockOscillator(this);
  }
  createStereoPanner() {
    return new MockPanner(this);
  }
  createBiquadFilter() {
    return new MockBiquadWithDetune(this) as never;
  }
  createPeriodicWave(real: Float32Array, imag: Float32Array) {
    const w = { real, imag };
    this.waves.push(w);
    return w;
  }
}
