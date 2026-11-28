/**
 * Minimal Web Audio mock for engine unit tests (happy-dom has no Web Audio).
 * It records node connections and scheduling calls; it does not process audio.
 */

export class MockParam {
  value: number;
  events: Array<{ type: string; value?: number; time: number }> = [];
  constructor(value = 1) {
    this.value = value;
  }
  setValueAtTime(value: number, time: number) {
    this.events.push({ type: 'set', value, time });
    this.value = value;
    return this;
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.events.push({ type: 'linear', value, time });
    this.value = value;
    return this;
  }
  setTargetAtTime(value: number, time: number) {
    this.events.push({ type: 'target', value, time });
    this.value = value;
    return this;
  }
  cancelScheduledValues(time: number) {
    this.events.push({ type: 'cancel', time });
    return this;
  }
}

export class MockNode {
  readonly kind: string;
  readonly context: MockAudioContext;
  outputs: MockNode[] = [];
  constructor(context: MockAudioContext, kind: string) {
    this.context = context;
    this.kind = kind;
    context.nodes.push(this);
  }
  connect(dest: MockNode) {
    this.outputs.push(dest);
    return dest;
  }
  disconnect(dest?: MockNode) {
    if (dest === undefined) this.outputs = [];
    else {
      const i = this.outputs.indexOf(dest);
      if (i < 0) throw new Error('InvalidAccessError: not connected');
      this.outputs.splice(i, 1);
    }
  }
}

export class MockGain extends MockNode {
  gain = new MockParam(1);
  constructor(ctx: MockAudioContext) {
    super(ctx, 'gain');
  }
}

export class MockDelay extends MockNode {
  delayTime = new MockParam(0);
  constructor(ctx: MockAudioContext) {
    super(ctx, 'delay');
  }
}

export class MockBiquad extends MockNode {
  type = 'lowpass';
  frequency = new MockParam(350);
  Q = new MockParam(1);
  gain = new MockParam(0);
  constructor(ctx: MockAudioContext) {
    super(ctx, 'biquad');
  }
}

export class MockAnalyser extends MockNode {
  fftSize = 2048;
  constructor(ctx: MockAudioContext) {
    super(ctx, 'analyser');
  }
  getFloatTimeDomainData(arr: Float32Array) {
    arr.fill(0);
  }
}

export class MockBuffer {
  constructor(
    public length: number,
    public sampleRate: number,
    public numberOfChannels = 2,
  ) {}
  get duration() {
    return this.length / this.sampleRate;
  }
}

export class MockBufferSource extends MockNode {
  buffer: MockBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  startCalls: Array<[number, number | undefined]> = [];
  stopCalls: number[] = [];
  onended: (() => void) | null = null;
  constructor(ctx: MockAudioContext) {
    super(ctx, 'source');
  }
  start(when = 0, offset?: number) {
    this.startCalls.push([when, offset]);
  }
  stop(when = 0) {
    this.stopCalls.push(when);
  }
}

export class MockWorkletNode extends MockNode {
  readonly name: string;
  readonly options: unknown;
  port = { onmessage: null as ((e: { data: unknown }) => void) | null };
  constructor(ctx: MockAudioContext, name: string, options?: unknown) {
    super(ctx, `worklet:${name}`);
    this.name = name;
    this.options = options;
  }
}

export class MockAudioContext {
  static instances: MockAudioContext[] = [];
  nodes: MockNode[] = [];
  currentTime = 1.25;
  sampleRate: number;
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  resumeCalls = 0;
  addModuleCalls: string[] = [];
  options: unknown;
  destination: MockNode;
  audioWorklet = {
    addModule: async (url: string) => {
      this.addModuleCalls.push(url);
    },
  };

  constructor(options?: { sampleRate?: number }) {
    this.options = options;
    this.sampleRate = options?.sampleRate ?? 48000;
    this.destination = new MockNode(this, 'destination');
    MockAudioContext.instances.push(this);
  }
  resume() {
    this.resumeCalls++;
    this.state = 'running';
    return Promise.resolve();
  }
  close() {
    this.state = 'closed';
    return Promise.resolve();
  }
  createGain() {
    return new MockGain(this);
  }
  createDelay() {
    return new MockDelay(this);
  }
  createBiquadFilter() {
    return new MockBiquad(this);
  }
  createAnalyser() {
    return new MockAnalyser(this);
  }
  createChannelSplitter() {
    return new MockNode(this, 'splitter');
  }
  createBufferSource() {
    return new MockBufferSource(this);
  }
  async decodeAudioData(data: ArrayBuffer) {
    // the tests encode the desired length in the first 4 bytes
    const length = new DataView(data).getUint32(0, true);
    return new MockBuffer(length, this.sampleRate);
  }
}

/** Fake fetch that returns an ArrayBuffer whose first 4 bytes encode a buffer length. */
export function fakeStemFetch(length: number, calls: string[] = []) {
  return async (url: string) => {
    calls.push(url);
    const buf = new ArrayBuffer(8);
    new DataView(buf).setUint32(0, length, true);
    return new Response(buf, { status: 200 });
  };
}
