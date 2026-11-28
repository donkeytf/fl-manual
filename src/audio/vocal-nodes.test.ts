import { describe, expect, it, vi } from 'vitest';
import { toWebAudioBiquad } from './bands-core';
import { COMPRESSOR_PROCESSOR_NAME } from './compressor-core';
import { createDeEsser } from './vocal-deesser';
import { DEFAULT_DEESSER, deesserDetectorStages } from './vocal-deesser-core';
import { createVocalEq } from './vocal-eq';
import { DEFAULT_VOCAL_EQ, vocalEqNodeSettings } from './vocal-eq-core';
import { createSaturation } from './vocal-saturation';
import { shaperTable } from './vocal-saturation-core';
import { createVocalSends } from './vocal-sends';
import { DEFAULT_DUCK, noteSeconds, vocalReverbIr } from './vocal-sends-core';
import {
  MockBiquad,
  MockDelay,
  MockGain,
  MockNode,
} from './test-support/mock-audio-context';
import {
  MockConvolver,
  MockWaveShaper,
  PortWorkletNode,
  VocalMockContext,
  allPaths,
  portWorkletCtor,
  reachable,
} from './vocal-test-mock';

function setup(sampleRate = 44100) {
  const ctx = new VocalMockContext({ sampleRate });
  const { created, Ctor } = portWorkletCtor();
  return {
    ctx,
    created,
    asCtx: ctx as unknown as BaseAudioContext,
    worklet: { moduleUrl: '/comp.js', AudioWorkletNodeCtor: Ctor },
  };
}

const biquadView = (b: MockBiquad) => ({
  type: b.type,
  frequency: b.frequency.value,
  Q: b.Q.value,
});

describe('createVocalEq', () => {
  it('chains HP -> bell -> shelf with the core settings (HP Q in dB)', () => {
    const { asCtx } = setup();
    const eq = createVocalEq(asCtx);
    expect(eq.latencySeconds).toBe(0);
    const ps = allPaths(eq.input, eq.output);
    expect(ps).toHaveLength(1);
    const bqs = ps[0].filter((n): n is MockBiquad => n instanceof MockBiquad);
    const want = vocalEqNodeSettings(DEFAULT_VOCAL_EQ);
    expect(bqs.map((b) => b.type)).toEqual(want.map((w) => w.type));
    bqs.forEach((b, i) => {
      expect(b.frequency.value).toBe(want[i].frequency);
      expect(b.gain.value).toBe(want[i].gain);
      if (want[i].Q !== undefined) expect(b.Q.value).toBe(want[i].Q);
    });
    expect(bqs[0].Q.value).toBeCloseTo(-3.0103, 4);
  });

  it('setParams moves the nodes smoothly and dispose disconnects', () => {
    const { asCtx } = setup();
    const eq = createVocalEq(asCtx);
    eq.setParams({ presenceGainDb: 5, highpassHz: 150 });
    const [hp, bell] = eq.filters as unknown as MockBiquad[];
    expect(bell.gain.events.at(-1)).toMatchObject({ type: 'target', value: 5 });
    expect(hp.frequency.events.at(-1)).toMatchObject({
      type: 'target',
      value: 150,
    });
    expect(eq.params.presenceGainDb).toBe(5);
    eq.dispose();
    for (const f of eq.filters)
      expect((f as unknown as MockNode).outputs).toEqual([]);
  });
});

describe('createDeEsser', () => {
  it('splits with an LR4 at the band low edge and compresses only the high band', async () => {
    const { ctx, created, asCtx, worklet } = setup();
    const d = await createDeEsser(asCtx, worklet);
    expect(d.latencySeconds).toBe(0);
    expect(created).toHaveLength(1);
    const comp = created[0];
    expect(comp.name).toBe(COMPRESSOR_PROCESSOR_NAME);
    // lookahead must be 0 so the compressed band stays aligned with the low band
    const po = (comp.options as { processorOptions: Record<string, unknown> })
      .processorOptions;
    expect(po.lookaheadMs).toBe(0);
    expect(po.sidechain).toBe(true);
    expect(d.splitter.crossovers).toEqual([DEFAULT_DEESSER.bandLowHz]);
    // main input (0) of the compressor is the high band
    const main = ctx.edgesInto(comp, 0);
    expect(main).toHaveLength(1);
    expect(main[0].from).toBe(d.splitter.bandOutputs[1]);
    // the low band never reaches the compressor
    expect(reachable(d.splitter.bandOutputs[0]).has(comp)).toBe(false);
  });

  it('feeds the detector band (HP4 low edge -> LP4 high edge) into the sidechain input', async () => {
    const { ctx, created, asCtx, worklet } = setup();
    const d = await createDeEsser(asCtx, worklet);
    const comp = created[0];
    const sc = ctx.edgesInto(comp, 1);
    expect(sc).toHaveLength(1);
    expect(sc[0].from).toBe(d.detector);
    // the detector path from the input: the splitter's high band (HP·HP), then LP·LP
    const ps = allPaths(d.input, d.detector);
    expect(ps).toHaveLength(1);
    const bqs = ps[0]
      .filter((n): n is MockBiquad => n instanceof MockBiquad)
      .map(biquadView);
    expect(bqs).toEqual(
      deesserDetectorStages(DEFAULT_DEESSER).map(toWebAudioBiquad),
    );
    for (const b of bqs) expect(b.Q).toBeCloseTo(-3.0103, 4); // Butterworth, in dB
  });

  it('band changes move the split, the detector and keep the order', async () => {
    const { asCtx, worklet } = setup();
    const d = await createDeEsser(asCtx, worklet);
    d.setParams({ bandLowHz: 6000, bandHighHz: 10000 });
    expect(d.splitter.crossovers).toEqual([6000]);
    for (const f of d.detectorFilters as unknown as MockBiquad[])
      expect(f.frequency.value).toBe(10000);
    expect(d.params.bandLowHz).toBe(6000);
    d.setParams({ bandHighHz: 100 }); // clamped above the low edge
    expect(d.params.bandHighHz).toBeCloseTo(6000 * 2 ** (1 / 3), 9);
  });

  it('forwards compressor parameters as port messages', async () => {
    const { created, asCtx, worklet } = setup();
    const d = await createDeEsser(asCtx, worklet);
    d.setParams({ thresholdDb: -40, ratio: 8 });
    const msg = (created[0] as PortWorkletNode).posted.at(-1) as {
      params: Record<string, unknown>;
    };
    expect(msg.params.thresholdDb).toBe(-40);
    expect(msg.params.ratio).toBe(8);
  });

  it('listen modes: off = processed sum, detector = sidechain band only, band = processed high band', async () => {
    const { asCtx, worklet } = setup();
    const d = await createDeEsser(asCtx, worklet);
    expect(d.listen).toBe('off');
    const gains = () => ({
      main: (d.mainGain as unknown as MockGain).gain.value,
      det: (d.listenGain as unknown as MockGain).gain.value,
      solo: d.splitter.bandStates[1].solo,
    });
    expect(gains()).toEqual({ main: 1, det: 0, solo: false });
    d.setListen('detector');
    expect(gains()).toEqual({ main: 0, det: 1, solo: false });
    d.setListen('band');
    expect(gains()).toEqual({ main: 1, det: 0, solo: true });
    d.setListen('off');
    expect(gains()).toEqual({ main: 1, det: 0, solo: false });
    // the detector reaches the output only through the listen gain
    const ps = allPaths(d.detector, d.output).filter(
      (p) => !p.includes(created0(d)),
    );
    for (const p of ps)
      expect(p).toContain(d.listenGain as unknown as MockNode);
  });

  it('dispose disconnects the splitter, detector and compressor', async () => {
    const { created, asCtx, worklet } = setup();
    const d = await createDeEsser(asCtx, worklet);
    d.dispose();
    expect(created[0].outputs).toEqual([]);
    expect((d.detector as unknown as MockNode).outputs).toEqual([]);
    expect((d.input as unknown as MockNode).outputs).toEqual([]);
  });
});

function created0(d: { compressor: { node: unknown } }): MockNode {
  return d.compressor.node as MockNode;
}

describe('createSaturation', () => {
  it('waveshaper (core table, 4x oversampling) -> DC blocker -> trim', () => {
    const { asCtx } = setup();
    const s = createSaturation(asCtx, {
      curve: 'asym',
      driveDb: 12,
      trimDb: -3,
    });
    expect(s.latencySeconds).toBe(0);
    // two parallel shapers (crossfaded on curve changes), each behind a fade gain
    const ps = allPaths(s.input, s.output);
    expect(ps).toHaveLength(2);
    const shapers = ps.map(
      (p) => p.find((n) => n instanceof MockWaveShaper) as MockWaveShaper,
    );
    expect(shapers[0]).not.toBe(shapers[1]);
    expect(shapers).toContain(s.shaper as unknown as MockWaveShaper);
    for (const shaper of shapers) {
      expect(shaper.oversample).toBe('4x');
      expect(shaper.curve).toEqual(shaperTable('asym', 12));
    }
    const dc = ps[0].find((n) => n instanceof MockBiquad) as MockBiquad;
    expect(dc.type).toBe('highpass');
    expect(dc.Q.value).toBeCloseTo(-3.0103, 4);
    expect(dc.frequency.value).toBeLessThanOrEqual(20);
    expect((s.output as unknown as MockGain).gain.value).toBeCloseTo(
      10 ** (-3 / 20),
      12,
    );
  });

  it('setParams rebuilds the table for curve/drive and ramps the trim', () => {
    const { asCtx } = setup();
    const s = createSaturation(asCtx);
    s.setParams({ curve: 'hard', driveDb: 18, oversample: '2x' });
    const shaper = s.shaper as unknown as MockWaveShaper;
    expect(shaper.curve).toEqual(shaperTable('hard', 18));
    for (const sh of s.shapers) expect(sh.oversample).toBe('2x');
    s.setParams({ trimDb: 6 });
    expect((s.output as unknown as MockGain).gain.events.at(-1)).toMatchObject({
      type: 'target',
      value: 10 ** (6 / 20),
    });
    s.dispose();
    expect(shaper.outputs).toEqual([]);
  });

  it('a curve change loads the idle shaper and crossfades (~20 ms) instead of swapping in place', () => {
    const { ctx, asCtx } = setup();
    const s = createSaturation(asCtx, { curve: 'tanh', driveDb: 6 });
    const [a, b] = s.shapers as unknown as [MockWaveShaper, MockWaveShaper];
    const fadeOf = (sh: MockWaveShaper) => sh.outputs[0] as unknown as MockGain;
    const before = s.shaper as unknown as MockWaveShaper;
    const t = ctx.currentTime;
    s.setParams({ curve: 'hard' });
    // the shaper that was carrying signal keeps its old curve while it fades out
    expect(before.curve).toEqual(shaperTable('tanh', 6));
    const next = before === a ? b : a;
    expect(next.curve).toEqual(shaperTable('hard', 6));
    expect(s.shaper as unknown).toBe(next);
    const out = fadeOf(before).gain.events.find((e) => e.type === 'linear');
    const into = fadeOf(next).gain.events.find((e) => e.type === 'linear');
    expect(out).toMatchObject({ value: 0 });
    expect(into).toMatchObject({ value: 1 });
    expect(out!.time - t).toBeCloseTo(0.02, 6);
    expect(into!.time - t).toBeCloseTo(0.02, 6);
  });

  it('a second change during the fade is held until it ends, then applied', async () => {
    vi.useFakeTimers();
    try {
      const { ctx, asCtx } = setup();
      const s = createSaturation(asCtx, { curve: 'tanh', driveDb: 6 });
      const first = s.shaper as unknown as MockWaveShaper;
      s.setParams({ curve: 'hard' });
      const second = s.shaper as unknown as MockWaveShaper;
      s.setParams({ driveDb: 12 }); // mid-fade: must not touch the fading-out shaper
      expect(first.curve).toEqual(shaperTable('tanh', 6));
      expect(second.curve).toEqual(shaperTable('hard', 6));
      ctx.currentTime += 0.03; // the audio clock passes the fade end
      await vi.advanceTimersByTimeAsync(40);
      expect(first.curve).toEqual(shaperTable('hard', 12));
      expect(s.shaper as unknown).toBe(first);
      s.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('createVocalSends', () => {
  it('reverb: send -> convolver (synthetic stereo IR, normalize off) -> duck -> output', async () => {
    const { ctx, created, asCtx, worklet } = setup();
    const s = await createVocalSends(asCtx, worklet);
    expect(created).toHaveLength(2);
    const conv = s.reverb.convolver as unknown as MockConvolver;
    expect(conv).toBeInstanceOf(MockConvolver);
    expect(conv.normalize).toBe(false);
    const [l, r] = vocalReverbIr({ sampleRate: 44100, ...s.reverbOptions });
    expect(conv.buffer!.numberOfChannels).toBe(2);
    expect(conv.buffer!.getChannelData(0)).toEqual(l);
    expect(conv.buffer!.getChannelData(1)).toEqual(r);
    const duck = s.reverb.duck.node as unknown as MockNode;
    expect(ctx.edgesInto(duck, 0).map((e) => e.from)).toEqual([conv]);
    expect(allPaths(s.input, conv).length).toBe(1);
    expect(allPaths(s.input, conv)[0]).toContain(
      s.reverb.send as unknown as MockNode,
    );
    expect(reachable(duck).has(s.output as unknown as MockNode)).toBe(true);
  });

  it('delay: 1/8 dotted at 150 bpm by default (300 ms), filtered feedback loop', async () => {
    const { ctx, asCtx, worklet } = setup();
    const s = await createVocalSends(asCtx, worklet);
    const delay = s.delay.delay as unknown as MockDelay;
    expect(s.bpm).toBe(150);
    expect(s.note).toEqual({ division: '1/8', modifier: 'dotted' });
    expect(delay.delayTime.value).toBeCloseTo(0.3, 12);
    expect(s.delaySeconds).toBeCloseTo(0.3, 12);
    const hp = s.delay.highpass as unknown as MockBiquad;
    const lp = s.delay.lowpass as unknown as MockBiquad;
    const fb = s.delay.feedback as unknown as MockGain;
    expect(hp.type).toBe('highpass');
    expect(lp.type).toBe('lowpass');
    expect(hp.Q.value).toBeCloseTo(-3.0103, 4);
    expect(lp.Q.value).toBeCloseTo(-3.0103, 4);
    // loop: delay -> HP -> LP -> feedback -> back into the delay
    expect(
      allPaths(delay, fb)[0].filter((n) => n instanceof MockBiquad),
    ).toEqual([hp, lp]);
    expect(reachable(fb).has(delay)).toBe(true);
    // the duck hears the filtered repeats on its main input
    const duck = s.delay.duck.node as unknown as MockNode;
    expect(ctx.edgesInto(duck, 0).map((e) => e.from)).toEqual([lp]);
    expect(fb.gain.value).toBe(s.feedback);
  });

  it('ducking: the dry vocal feeds input 1 (sidechain) of both return compressors', async () => {
    const { ctx, created, asCtx, worklet } = setup();
    const s = await createVocalSends(asCtx, worklet);
    for (const duck of [s.reverb.duck, s.delay.duck]) {
      const node = duck.node as unknown as MockNode;
      const sc = ctx.edgesInto(node, 1);
      expect(sc).toHaveLength(1);
      expect(sc[0].from).toBe(s.key);
      const po = (
        created.find((c) => c === node)!.options as {
          processorOptions: Record<string, unknown>;
        }
      ).processorOptions;
      expect(po.sidechain).toBe(true);
      expect(po.ratio).toBe(DEFAULT_DUCK.ratio);
    }
    // by default the key is the dry input itself
    expect(s.key).toBe(s.input);
  });

  it('an explicit key node is used for the sidechain', async () => {
    const { ctx, asCtx, worklet } = setup();
    const key = ctx.createGain();
    const s = await createVocalSends(asCtx, {
      ...worklet,
      key: key as unknown as AudioNode,
    });
    expect(ctx.edgesInto(s.reverb.duck.node, 1)[0].from).toBe(key);
    expect(ctx.edgesInto(s.delay.duck.node, 1)[0].from).toBe(key);
  });

  it('setDuck(false) sends ratio 1; setTempo/setDelayNote retime the delay', async () => {
    const { asCtx, worklet } = setup();
    const s = await createVocalSends(asCtx, worklet);
    s.setDuck('reverb', { enabled: false });
    const rn = s.reverb.duck.node as unknown as PortWorkletNode;
    expect(
      (rn.posted.at(-1) as { params: { ratio: number } }).params.ratio,
    ).toBe(1);
    s.setTempo(140);
    const delay = s.delay.delay as unknown as MockDelay;
    expect(delay.delayTime.events.at(-1)).toMatchObject({
      type: 'target',
      value: noteSeconds(140, '1/8', 'dotted'),
    });
    s.setDelayNote({ division: '1/4', modifier: 'straight' });
    expect(delay.delayTime.value).toBeCloseTo(60 / 140, 12);
    s.setFeedback(5);
    expect(s.feedback).toBeLessThan(1);
    s.setSendLevelDb('delay', -Infinity);
    expect((s.delay.send as unknown as MockGain).gain.value).toBe(0);
  });

  it('dispose disconnects everything it created and both ducks', async () => {
    const { created, asCtx, worklet } = setup();
    const s = await createVocalSends(asCtx, worklet);
    s.dispose();
    for (const c of created) expect(c.outputs).toEqual([]);
    expect((s.input as unknown as MockNode).outputs).toEqual([]);
    expect((s.delay.feedback as unknown as MockNode).outputs).toEqual([]);
  });
});
