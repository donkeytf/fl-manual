// Safety check for every growl-builder preset (spec.md section 5: no demo may exceed the −1 dBFS
// ceiling), modelled on vocal-chain-safety.test.ts and src/audio/bass-safety.test.ts.
//
// Every preset of every demo, and the same preset with that demo's A/B block flipped (one click
// away), is rendered OFFLINE through the real cores in the order the graph plays them
// (render.ts): FM -> distortion -> formant -> comb -> low-pass -> level -> FM trim -> sub split
// -> BrickwallLimiter, over two bars of the riff and over held notes from E1 to E2 (the play
// buttons' range). Matched bypass is included: each bypassed chain stage plays at the trim the
// graph would settle on (bass-render.ts's measureStageTrimDb), a bypassed FM source at its
// offline trim and a bypassed sub split at its estimated trim.
//
// The output sample peak must be <= −1 dBFS, no sample may be NaN or infinite, and no preset may
// lean on the limiter by more than MAX_LIMITER_GR_DB: what you hear must be the preset, not the
// safety limiter. Every preset's pre-limiter peak and limiter gain reduction is logged. The
// resampling demo's loops are checked the same way.
import { describe, expect, it } from 'vitest';
import {
  type BassEffectStageId,
  measureStageTrimDb,
} from '../../audio/bass-render';
import { SAFETY_CEILING_DB } from '../../audio/limiter-core';
import { midiToHz } from '../../audio/synth-core';
import { DEMO_CONFIGS, type DemoId, demoPresets } from './demos';
import { computeFmTrim, estimateSubTrim } from './match';
import {
  type BlockId,
  DEFAULT_SUB,
  type GrowlSettings,
  STAGING_TOLERANCE_DB,
  applySettings,
  bypassPatch,
  isBypassed,
} from './model';
import { type GrowlRenderInput, renderGrowl } from './render';
import {
  PASS1_PRESETS,
  PASS2_PRESETS,
  bouncePass1,
  loopSafety,
  matchLoops,
  processPass2,
} from './resample';
import { barSeconds, heldNote, riffTimeline } from './riff';

const FS = 44100;
/** A sub split left at its default level was not staged (only "Distortion on the full range"). */
const DEFAULT_SUB_DB = DEFAULT_SUB.subLevelDb;
const MAX_LIMITER_GR_DB = 6;
const EPS_DB = 1e-6;
const HELD = [28, 33, 40].map((m) => midiToHz(m));
const EFFECTS: readonly BassEffectStageId[] = [
  'distortion',
  'formant',
  'comb',
  'filter',
];

interface Case {
  name: string;
  settings: GrowlSettings;
  /** The preset as loaded (not flipped): its bypassed blocks are gain-staged. */
  asLoaded: boolean;
}

const CASES: Case[] = (Object.keys(DEMO_CONFIGS) as DemoId[]).flatMap(
  (demo) => {
    const compare: BlockId = DEMO_CONFIGS[demo].compare;
    return demoPresets(demo).flatMap((p) => [
      { name: `${demo} / ${p.id}`, settings: p.settings, asLoaded: true },
      {
        name: `${demo} / ${p.id} (${compare} flipped)`,
        asLoaded: false,
        settings: applySettings(
          p.settings,
          bypassPatch(compare, !isBypassed(p.settings, compare)),
        ),
      },
    ]);
  },
);

/** The matched-bypass trims the live graph would apply to these settings. */
function trims(
  s: GrowlSettings,
): Pick<GrowlRenderInput, 'bypassTrimsDb' | 'fmTrimDb' | 'subTrimDb'> {
  if (!s.matching) return {};
  const bypassTrimsDb: Partial<Record<BassEffectStageId, number>> = {};
  for (const id of EFFECTS)
    if (s.chain.bypass[id])
      bypassTrimsDb[id] =
        measureStageTrimDb(
          {
            sampleRate: FS,
            chain: s.chain,
            noteHz: midiToHz(33),
            holdSeconds: 3,
            tailSeconds: 0,
          },
          id,
        ) ?? 0;
  return {
    bypassTrimsDb,
    fmTrimDb: s.chain.bypass.fm ? computeFmTrim(s, FS).trimDb : 0,
    subTrimDb: s.sub.bypass ? estimateSubTrim(s, FS).trimDb : 0,
  };
}

describe('growl builder safety: offline render through the limiter', () => {
  const rows: string[] = [];

  it('covers every demo preset, each with its A/B block flipped', () => {
    const presets = (Object.keys(DEMO_CONFIGS) as DemoId[]).flatMap(
      demoPresets,
    );
    expect(CASES.length).toBe(presets.length * 2);
  });

  it.each(CASES.map((c) => [c.name, c] as const))(
    '%s stays at or under −1 dBFS, limiter GR ≤ 6 dB',
    (name, c) => {
      const t = trims(c.settings);
      if (c.asLoaded) {
        // gain staging: no bypassed block moves the preset's level by more than the tolerance
        for (const [id, db] of Object.entries(t.bypassTrimsDb ?? {}))
          expect(Math.abs(db), `${name}: ${id} trim`).toBeLessThanOrEqual(
            STAGING_TOLERANCE_DB,
          );
        if (
          c.settings.sub.bypass &&
          c.settings.sub.subLevelDb !== DEFAULT_SUB_DB
        )
          expect(
            Math.abs(t.subTrimDb ?? 0),
            `${name}: sub trim`,
          ).toBeLessThanOrEqual(STAGING_TOLERANCE_DB);
      }
      const renders = [
        renderGrowl({
          sampleRate: FS,
          settings: c.settings,
          events: riffTimeline(2),
          seconds: barSeconds() * 2 + 0.5,
          ...t,
        }),
        ...HELD.map((hz) =>
          renderGrowl({
            sampleRate: FS,
            settings: c.settings,
            events: heldNote(hz, 1.5),
            seconds: 2,
            ...t,
          }),
        ),
      ];
      let pre = -Infinity;
      let gr = 0;
      for (const r of renders) {
        expect(r.nonFiniteSamples, name).toBe(0);
        expect(r.outputPeakDb, name).toBeLessThanOrEqual(
          SAFETY_CEILING_DB + EPS_DB,
        );
        pre = Math.max(pre, r.preLimiterPeakDb);
        gr = Math.min(gr, r.limiterGrDb);
      }
      // (a preset with matching off may be silent when flipped, e.g. "Sub alone" without its sub)
      if (c.settings.matching)
        expect(pre, `${name}: audible`).toBeGreaterThan(-40);
      expect(-gr, `${name}: limiter GR`).toBeLessThanOrEqual(MAX_LIMITER_GR_DB);
      rows.push(
        `${name.padEnd(48)} pre-limiter ${pre.toFixed(1).padStart(6)} dBFS  limiter ${gr.toFixed(1).padStart(5)} dB`,
      );
    },
    60000,
  );

  it('logs every preset', () => {
    console.log(`growl builder presets (offline render):\n${rows.join('\n')}`);
    expect(rows.length).toBe(CASES.length);
  });
});

describe('resampling demo safety', () => {
  const loops = PASS1_PRESETS.map(
    (p) => [p.id, bouncePass1(p.settings, FS)] as const,
  );

  it.each(loops)('pass 1 bounce %s peaks at −3 dBFS', (_id, a) => {
    const r = loopSafety(a, 0, FS);
    expect(r.preLimiterPeakDb).toBeCloseTo(-3, 3);
    expect(r.limiterGrDb).toBe(0);
  });

  const pairs = loops.flatMap(([id, a]) =>
    PASS2_PRESETS.map((p) => [`${id} -> ${p.id}`, a, p] as const),
  );
  it.each(pairs)(
    '%s: matched pass 2 stays at or under −1 dBFS, limiter GR ≤ 6 dB',
    (_name, a, p) => {
      const b = processPass2(a, p.settings, FS);
      const m = matchLoops(a, b, FS);
      const r = loopSafety(b, m.gainDb, FS);
      expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
      expect(-r.limiterGrDb).toBeLessThanOrEqual(MAX_LIMITER_GR_DB);
      expect(r.preLimiterPeakDb).toBeGreaterThan(-30);
      expect(b.every(Number.isFinite)).toBe(true);
    },
    60000,
  );
});
