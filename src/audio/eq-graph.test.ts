import { describe, expect, it } from 'vitest';
import {
  FILTER_TYPES,
  type EqBand,
  combinedResponseDb,
  logFrequencies,
  normalizeForWebAudio,
  webAudioCoefficients,
  biquadResponse,
  type FilterType,
} from './eq-core';
import {
  type DetectorHandle,
  type EqGraphOptions,
  type GraphBand,
  createEqGraph,
} from './eq-graph';
import type { DynamicBandParams } from './eq-dynamic-core';

/**
 * Minimal Web Audio mock. The biquad's getFrequencyResponse follows the W3C spec formulas
 * (eq-core's webAudioCoefficients, itself checked against literal values in eq-core.test.ts),
 * so these tests check that what the playground plots from native nodes is what eq-core says.
 */
class Param {
  connections: unknown[] = [];
  constructor(public value: number) {}
}
class Node {
  outputs = new Set<Node | Param>();
  constructor(
    public ctx: Ctx,
    public kind: string,
  ) {
    ctx.nodes.push(this);
  }
  connect(dest: Node | Param) {
    this.outputs.add(dest);
    if (dest instanceof Param) dest.connections.push(this);
    return dest;
  }
  disconnect(dest?: Node | Param) {
    if (dest) this.outputs.delete(dest);
    else this.outputs.clear();
  }
}
class Biquad extends Node {
  type: FilterType = 'lowpass';
  frequency = new Param(350);
  Q = new Param(1);
  gain = new Param(0);
  detune = new Param(0);
  constructor(ctx: Ctx) {
    super(ctx, 'biquad');
  }
  getFrequencyResponse(
    freqs: Float32Array,
    mag: Float32Array,
    phase: Float32Array,
  ) {
    const c = webAudioCoefficients(
      {
        type: this.type,
        frequency: this.frequency.value,
        Q: this.Q.value,
        gain: this.gain.value,
      },
      this.ctx.sampleRate,
    );
    freqs.forEach((f, i) => {
      const r = biquadResponse(c, f, this.ctx.sampleRate);
      mag[i] = r.magnitude;
      phase[i] = r.phase;
    });
  }
}
class Analyser extends Node {
  fftSize = 2048;
  smoothingTimeConstant = 0.8;
  constructor(ctx: Ctx) {
    super(ctx, 'analyser');
  }
}
class Ctx {
  nodes: Node[] = [];
  sampleRate = 44100;
  currentTime = 0;
  createGain() {
    const n = new Node(this, 'gain') as Node & { gain: Param };
    n.gain = new Param(1);
    return n;
  }
  createBiquadFilter() {
    return new Biquad(this);
  }
  createAnalyser() {
    return new Analyser(this);
  }
}

function make(createDetector?: EqGraphOptions['createDetector']) {
  const ctx = new Ctx();
  const g = createEqGraph(ctx as unknown as BaseAudioContext, {
    createDetector,
  });
  return { ctx, g };
}

/** Follow single-output connections from `from` and list the node kinds until `to`. */
function path(from: Node, to: Node): Node[] {
  const out: Node[] = [];
  let cur: Node = from;
  for (let i = 0; i < 50 && cur !== to; i++) {
    const next = [...cur.outputs].filter(
      (n): n is Node => n instanceof Node && n.kind !== 'analyser',
    );
    expect(next.length, `${cur.kind} should have one audio output`).toBe(1);
    cur = next[0];
    out.push(cur);
  }
  expect(cur).toBe(to);
  return out;
}

const BANDS: GraphBand[] = [
  {
    id: 'hp',
    type: 'highpass',
    frequency: 60,
    q: 0.7071,
    gainDb: 0,
    slope: 24,
  },
  { id: 'mud', type: 'peaking', frequency: 320, q: 2.2, gainDb: -5 },
  { id: 'air', type: 'highshelf', frequency: 9000, q: 3, gainDb: 3 },
  { id: 'lp', type: 'lowpass', frequency: 15000, q: 1.3, gainDb: 0 },
  { id: 'notch', type: 'notch', frequency: 4000, q: 8, gainDb: 0 },
];

describe('createEqGraph', () => {
  it('plot maths matches eq-core: native getFrequencyResponse == combinedResponseDb', () => {
    const { g, ctx } = make();
    g.setBands(BANDS);
    const freqs = logFrequencies(200, 20, 20000);
    const native = g.responseDb(freqs);
    const core = combinedResponseDb(
      BANDS.map(normalizeForWebAudio),
      freqs,
      ctx.sampleRate,
    );
    let worst = 0;
    freqs.forEach((_, i) => {
      // skip the notch null, where both are hundreds of dB down
      if (core[i] < -60) return;
      worst = Math.max(worst, Math.abs(native[i] - core[i]));
    });
    expect(worst).toBeLessThan(0.001);
  });

  it('shelves are plotted (and played) at S = 1 whatever Q the band says', () => {
    const { g, ctx } = make();
    const shelf: GraphBand = {
      id: 's',
      type: 'lowshelf',
      frequency: 200,
      q: 4,
      gainDb: 6,
    };
    g.setBands([shelf]);
    const freqs = logFrequencies(50, 20, 20000);
    const native = g.responseDb(freqs);
    const atS1 = combinedResponseDb(
      [normalizeForWebAudio(shelf)],
      freqs,
      ctx.sampleRate,
    );
    native.forEach((v, i) => expect(v).toBeCloseTo(atS1[i], 3));
  });

  it('wires input -> each stage in band order -> output', () => {
    const { g } = make();
    g.setBands(BANDS);
    const chain = path(g.input as unknown as Node, g.output as unknown as Node);
    // hp is 24 dB/oct = 2 stages; then mud, air, lp, notch; then the output node
    const biquads = chain.filter((n) => n.kind === 'biquad') as Biquad[];
    expect(biquads.map((b) => b.type)).toEqual([
      'highpass',
      'highpass',
      'peaking',
      'highshelf',
      'lowpass',
      'notch',
    ]);
    // Web Audio Q semantics on the nodes
    expect(biquads[2].Q.value).toBe(2.2);
    expect(biquads[4].Q.value).toBeCloseTo(20 * Math.log10(1.3), 9);
    expect(biquads[0].Q.value).toBeCloseTo(20 * Math.log10(0.541196), 4);
  });

  it('skips disabled bands, and an empty band list is a straight wire', () => {
    const { g } = make();
    g.setBands([{ ...BANDS[1], enabled: false }]);
    expect(
      path(g.input as unknown as Node, g.output as unknown as Node),
    ).toEqual([g.output]);
    expect(
      g.responseDb(logFrequencies(3, 20, 20000)).every((v) => v === 0),
    ).toBe(true);
  });

  it('updates parameters in place when only values change', () => {
    const { g, ctx } = make();
    g.setBands(BANDS);
    const before = ctx.nodes.length;
    g.setBands(
      BANDS.map((b) =>
        b.id === 'mud' ? { ...b, gainDb: -9, frequency: 400 } : b,
      ),
    );
    expect(ctx.nodes.length).toBe(before);
    const peak = ctx.nodes.find(
      (n) => n instanceof Biquad && n.type === 'peaking',
    ) as Biquad;
    expect(peak.gain.value).toBe(-9);
    expect(peak.frequency.value).toBe(400);
  });

  it('rebuilds when the structure changes and disconnects the old nodes', () => {
    const { g } = make();
    g.setBands(BANDS);
    const oldChain = path(
      g.input as unknown as Node,
      g.output as unknown as Node,
    );
    g.setBands([{ ...BANDS[0], slope: 48 }]);
    for (const n of oldChain)
      if (n !== (g.output as unknown)) expect(n.outputs.size).toBe(0);
    const chain = path(g.input as unknown as Node, g.output as unknown as Node);
    expect(chain.filter((n) => n.kind === 'biquad')).toHaveLength(4);
  });

  it('solo routes the input through a band-pass at the band frequency only', () => {
    const { g } = make();
    g.setBands(BANDS);
    g.setSolo('mud');
    const chain = path(g.input as unknown as Node, g.output as unknown as Node);
    const bq = chain.filter((n) => n.kind === 'biquad') as Biquad[];
    expect(bq).toHaveLength(1);
    expect(bq[0].type).toBe('bandpass');
    expect(bq[0].frequency.value).toBe(320);
    expect(bq[0].Q.value).toBe(2.2);
    g.setSolo(null);
    expect(
      path(g.input as unknown as Node, g.output as unknown as Node).filter(
        (n) => n.kind === 'biquad',
      ),
    ).toHaveLength(6);
  });

  it('a dynamic band feeds a band-passed sidechain into the peaking gain param', () => {
    const made: { params: DynamicBandParams; handle: DetectorHandle }[] = [];
    const { g, ctx } = make((c, params) => {
      const node = (c as unknown as Ctx).createGain() as unknown as AudioNode;
      const handle: DetectorHandle = {
        node,
        gainDb: -4,
        setParams(p) {
          made[0].params = { ...made[0].params, ...p };
        },
        dispose() {},
      };
      made.push({ params, handle });
      return handle;
    });
    const dyn: GraphBand = {
      id: 'harsh',
      type: 'peaking',
      frequency: 6000,
      q: 3,
      gainDb: 0,
      dynamic: {
        thresholdDb: -30,
        ratio: 4,
        rangeDb: 9,
        attackMs: 3,
        releaseMs: 80,
      },
    };
    g.setBands([dyn]);
    expect(made).toHaveLength(1);
    const peak = ctx.nodes.find(
      (n) => n instanceof Biquad && n.type === 'peaking' && n.outputs.size > 0,
    ) as Biquad;
    const det = made[0].handle.node as unknown as Node;
    expect(det.outputs.has(peak.gain)).toBe(true);
    // sidechain: input -> band-pass(6 kHz, Q 3) -> detector
    const side = [...(g.input as unknown as Node).outputs].find(
      (n) => n instanceof Biquad && n.type === 'bandpass',
    ) as Biquad;
    expect(side.frequency.value).toBe(6000);
    expect(side.Q.value).toBe(3);
    expect(side.outputs.has(det)).toBe(true);
    // the plot can include the live cut (gain 0 + detector -4 dB)
    expect(g.dynamicGainDb('harsh')).toBe(-4);
    const f = Float32Array.of(6000);
    expect(g.responseDb(f)[0]).toBeCloseTo(0, 6);
    expect(g.responseDb(f, { includeDynamic: true })[0]).toBeCloseTo(-4, 3);
    // threshold changes go to the detector without a rebuild
    g.setBands([{ ...dyn, dynamic: { ...dyn.dynamic!, thresholdDb: -20 } }]);
    expect(made).toHaveLength(1);
    expect(made[0].params.thresholdDb).toBe(-20);
  });

  it('without a detector factory a dynamic band plays as a static bell', () => {
    const { g } = make();
    g.setBands([
      {
        id: 'd',
        type: 'peaking',
        frequency: 3000,
        q: 2,
        gainDb: -3,
        dynamic: {
          thresholdDb: -30,
          ratio: 4,
          rangeDb: 9,
          attackMs: 3,
          releaseMs: 80,
        },
      },
    ]);
    expect(g.dynamicGainDb('d')).toBe(0);
    expect(g.responseDb(Float32Array.of(3000))[0]).toBeCloseTo(-3, 3);
  });

  it('taps pre and post analysers and exposes a processor', () => {
    const { g } = make();
    expect(
      (g.input as unknown as Node).outputs.has(
        g.preAnalyser as unknown as Node,
      ),
    ).toBe(true);
    expect(
      (g.output as unknown as Node).outputs.has(
        g.postAnalyser as unknown as Node,
      ),
    ).toBe(true);
    const p = g.asProcessor();
    expect(p.input).toBe(g.input);
    expect(p.output).toBe(g.output);
    expect(p.latencySeconds ?? 0).toBe(0);
  });

  it('dispose disconnects every node', () => {
    const { g, ctx } = make();
    g.setBands(BANDS);
    g.dispose();
    for (const n of ctx.nodes) expect(n.outputs.size).toBe(0);
  });

  it('matches eq-core for a random set of bands (property check)', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const types = FILTER_TYPES;
    for (let trial = 0; trial < 20; trial++) {
      const bands: EqBand[] = Array.from(
        { length: 1 + Math.floor(rnd() * 5) },
        () => ({
          type: types[Math.floor(rnd() * types.length)],
          frequency: 20 * 1000 ** rnd(),
          q: 0.3 + rnd() * 6,
          gainDb: -18 + rnd() * 36,
          slope: ([12, 24, 48] as const)[Math.floor(rnd() * 3)],
        }),
      );
      const { g, ctx } = make();
      g.setBands(bands.map((b, i) => ({ ...b, id: String(i) })));
      const freqs = logFrequencies(60, 20, 20000);
      const native = g.responseDb(freqs);
      const core = combinedResponseDb(
        bands.map(normalizeForWebAudio),
        freqs,
        ctx.sampleRate,
      );
      freqs.forEach((_, i) => {
        if (core[i] < -60) return;
        expect(Math.abs(native[i] - core[i])).toBeLessThan(0.005);
      });
    }
  });
});
