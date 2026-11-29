// The rig's real node routing (graph.ts), evaluated on mock nodes that record their connection
// indices, against the offline model of the same stage (safety-render.ts placeLayer): through
// path, layer level, high-pass switch and the mid/side width matrix.
import { describe, expect, it, vi } from 'vitest';
import type { GlitchChain } from '../../audio/glitch-graph';
import {
  MockAudioContext,
  MockBiquad,
  MockGain,
  MockNode,
} from '../../audio/test-support/mock-audio-context';
import { HP_Q_DB, createGlitchRig } from './graph';
import { initialSettings } from './demos';
import { type Placement, applySettings } from './model';
import { placeLayer } from './safety-render';

interface Edge {
  src: MockNode;
  dest: MockNode;
  out: number;
  in: number;
}

class RoutingCtx extends MockAudioContext {
  edges: Edge[] = [];
  constructor() {
    super({ sampleRate: 44100 });
  }
  private track<T extends MockNode>(n: T): T {
    n.connect = ((dest: MockNode, out = 0, inp = 0) => {
      n.outputs.push(dest);
      this.edges.push({ src: n, dest, out, in: inp });
      return dest;
    }) as typeof n.connect;
    n.disconnect = ((dest?: MockNode) => {
      this.edges = this.edges.filter(
        (e) => e.src !== n || (dest !== undefined && e.dest !== dest),
      );
      n.outputs = dest ? n.outputs.filter((d) => d !== dest) : [];
    }) as typeof n.disconnect;
    return n;
  }
  createGain() {
    return this.track(new MockGain(this));
  }
  createBiquadFilter() {
    return this.track(new MockBiquad(this));
  }
  createChannelSplitter() {
    return this.track(new MockNode(this, 'splitter'));
  }
  createChannelMerger() {
    return this.track(new MockNode(this, 'merger'));
  }
}

type Sig = { l: number; r: number };

/**
 * Linear evaluation of the mock graph for a constant stereo input, at a frequency far above the
 * high-pass cutoff (a biquad passes the signal unchanged there).
 */
function evaluate(ctx: RoutingCtx, input: MockNode, output: MockNode, x: Sig) {
  const memo = new Map<MockNode, Sig>();
  const val = (n: MockNode): Sig => {
    if (n === input) return x;
    const hit = memo.get(n);
    if (hit) return hit;
    const ins = ctx.edges.filter((e) => e.dest === n);
    const pull = (e: Edge): Sig => {
      const v = val(e.src);
      // a splitter output is one channel (mono)
      if (e.src.kind === 'splitter') {
        const c = e.out === 0 ? v.l : v.r;
        return { l: c, r: c };
      }
      return v;
    };
    let s: Sig = { l: 0, r: 0 };
    if (n.kind === 'merger') {
      for (const e of ins) {
        const v = pull(e);
        if (e.in === 0) s = { ...s, l: s.l + v.l };
        else s = { ...s, r: s.r + v.l };
      }
    } else {
      for (const e of ins) {
        const v = pull(e);
        s = { l: s.l + v.l, r: s.r + v.r };
      }
      if (n instanceof MockGain)
        s = { l: s.l * n.gain.value, r: s.r * n.gain.value };
    }
    memo.set(n, s);
    return s;
  };
  return val(output);
}

function rig(placement: Placement, chainGain = 0.5) {
  const ctx = new RoutingCtx();
  const cin = ctx.createGain();
  const cout = ctx.createGain();
  cout.gain.value = chainGain; // the glitch chain as a plain gain
  cin.connect(cout);
  const chain = {
    input: cin,
    output: cout,
    latencySeconds: 0,
    dispose: vi.fn(),
  } as unknown as GlitchChain;
  return { ctx, r: createGlitchRig(ctx as never, chain, placement) };
}

const BASE = initialSettings('placement');
const cases: [string, Partial<Placement>][] = [
  ['insert mode', { layer: false }],
  ['layer, 0 dB, unity width', { layer: true, layerDb: 0, hpHz: 0, width: 1 }],
  ['layer, −14 dB, wide', { layer: true, layerDb: -14, hpHz: 0, width: 1.6 }],
  ['layer, −6 dB, mono', { layer: true, layerDb: -6, hpHz: 0, width: 0 }],
  ['layer, high-pass on', { layer: true, layerDb: -10, hpHz: 400, width: 2 }],
];

describe('glitch rig routing (mock nodes) matches the offline placement model', () => {
  it.each(cases)('%s', (_name, p) => {
    const s = applySettings(BASE, { placement: p });
    const { ctx, r } = rig(s.placement);
    const x = { l: 0.8, r: -0.3 };
    const got = evaluate(ctx, r.input as never, r.output as never, x);
    // offline: wet = chain output (0.5 × dry); placeLayer adds level, width and the through path
    const dry = [new Float32Array([x.l]), new Float32Array([x.r])];
    const wet = [new Float32Array([0.5 * x.l]), new Float32Array([0.5 * x.r])];
    const noHp = applySettings(s, { placement: { hpHz: 0 } });
    const [l, rr] = placeLayer(44100, noHp, dry, wet);
    expect(got.l).toBeCloseTo(l[0], 6);
    expect(got.r).toBeCloseTo(rr[0], 6);
  });

  it('the high-pass is a Butterworth node at the set frequency, switched in only when on', () => {
    const on = rig(
      applySettings(BASE, {
        placement: { layer: true, layerDb: -10, hpHz: 400, width: 1 },
      }).placement,
    );
    const hp = on.ctx.nodes.find((n) => n instanceof MockBiquad) as MockBiquad;
    expect(hp.type).toBe('highpass');
    expect(hp.frequency.value).toBe(400);
    expect(hp.Q.value).toBeCloseTo(HP_Q_DB, 9);
    expect(HP_Q_DB).toBeCloseTo(-3.0103, 4);
    const gainInto = (ctx: RoutingCtx, dest: MockNode) =>
      (ctx.edges.find((e) => e.dest === dest)!.src as MockGain).gain.value;
    expect(gainInto(on.ctx, hp)).toBe(1); // hpWet open
    const off = rig(
      applySettings(BASE, { placement: { layer: true, hpHz: 0 } }).placement,
    );
    const hp2 = off.ctx.nodes.find(
      (n) => n instanceof MockBiquad,
    ) as MockBiquad;
    expect(gainInto(off.ctx, hp2)).toBe(0); // bypassed
  });

  it('setPlacement moves the gains to the new placement', () => {
    const { ctx, r } = rig(BASE.placement);
    const next = applySettings(BASE, {
      placement: { layer: false },
    }).placement;
    r.setPlacement(next);
    const got = evaluate(ctx, r.input as never, r.output as never, {
      l: 1,
      r: 0,
    });
    expect(got.l).toBeCloseTo(0.5, 6); // insert: the chain output only
    expect(got.r).toBeCloseTo(0, 6);
  });
});
