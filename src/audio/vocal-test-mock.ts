/**
 * Test-only extension of the shared Web Audio mock for the vocal chain tests.
 *
 * - Records every connection with its output and input index (`edges`), which the
 *   shared `MockNode` drops. The ducking tests need the input index: the sidechain
 *   is input 1 of the compressor worklet.
 * - Adds the node types the vocal chain uses: WaveShaper, Convolver, AudioBuffer.
 * - `PortWorkletCtor` is a worklet node with a `postMessage` port (the compressor
 *   factory posts parameter messages).
 *
 * It does not process audio.
 */

import {
  MockAudioContext,
  MockNode,
  MockWorkletNode,
} from './test-support/mock-audio-context';

export interface Edge {
  from: MockNode;
  to: MockNode;
  output: number;
  input: number;
}

export class MockWaveShaper extends MockNode {
  curve: Float32Array | null = null;
  oversample: 'none' | '2x' | '4x' = 'none';
  constructor(ctx: MockAudioContext) {
    super(ctx, 'waveshaper');
  }
}

export class MockAudioBuffer {
  private readonly data: Float32Array[];
  constructor(
    public numberOfChannels: number,
    public length: number,
    public sampleRate: number,
  ) {
    this.data = Array.from(
      { length: numberOfChannels },
      () => new Float32Array(length),
    );
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  getChannelData(c: number) {
    return this.data[c];
  }
  copyToChannel(src: Float32Array, c: number) {
    this.data[c].set(src.subarray(0, this.length));
  }
}

export class MockConvolver extends MockNode {
  buffer: MockAudioBuffer | null = null;
  normalize = true;
  constructor(ctx: MockAudioContext) {
    super(ctx, 'convolver');
  }
}

export class PortWorkletNode extends MockWorkletNode {
  posted: unknown[] = [];
  override port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (msg: unknown) => {
      this.posted.push(msg);
    },
  };
}

/** A worklet constructor for `AudioWorkletNodeCtor` that remembers every node it made. */
export function portWorkletCtor() {
  const created: PortWorkletNode[] = [];
  const Ctor = class extends PortWorkletNode {
    constructor(c: MockAudioContext, name: string, options?: unknown) {
      super(c, name, options);
      created.push(this);
    }
  };
  return { created, Ctor: Ctor as unknown as typeof AudioWorkletNode };
}

export class VocalMockContext extends MockAudioContext {
  edges: Edge[] = [];

  constructor(options?: { sampleRate?: number }) {
    super(options);
    for (const n of this.nodes) this.instrument(n);
    const push = this.nodes.push.bind(this.nodes);
    this.nodes.push = (...ns: MockNode[]) => {
      for (const n of ns) this.instrument(n);
      return push(...ns);
    };
  }

  private instrument(n: MockNode) {
    const connect = n.connect.bind(n);
    const disconnect = n.disconnect.bind(n);
    n.connect = ((dest: MockNode, output = 0, input = 0) => {
      this.edges.push({ from: n, to: dest, output, input });
      return connect(dest);
    }) as typeof n.connect;
    n.disconnect = ((dest?: MockNode) => {
      disconnect(dest); // throws like the real API when not connected
      if (dest === undefined)
        this.edges = this.edges.filter((e) => e.from !== n);
      else {
        const i = this.edges.findIndex((e) => e.from === n && e.to === dest);
        if (i >= 0) this.edges.splice(i, 1);
      }
    }) as typeof n.disconnect;
  }

  createWaveShaper() {
    return new MockWaveShaper(this);
  }
  createConvolver() {
    return new MockConvolver(this);
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  /** Edges into `to` (optionally only those arriving at one input index). */
  edgesInto(to: unknown, input?: number): Edge[] {
    return this.edges.filter(
      (e) => e.to === to && (input === undefined || e.input === input),
    );
  }
}

/** Every node reachable from `from` (following `outputs`), including `from`. */
export function reachable(from: unknown): Set<MockNode> {
  const seen = new Set<MockNode>();
  const stack = [from as MockNode];
  while (stack.length) {
    const n = stack.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...n.outputs);
  }
  return seen;
}

/** All simple paths from `from` to `to` (cycles are cut). */
export function allPaths(from: unknown, to: unknown): MockNode[][] {
  const out: MockNode[][] = [];
  const walk = (n: MockNode, path: MockNode[]) => {
    if (path.includes(n)) return;
    const p = [...path, n];
    if (n === to) {
      out.push(p);
      return;
    }
    for (const next of n.outputs) walk(next, p);
  };
  walk(from as MockNode, []);
  return out;
}
