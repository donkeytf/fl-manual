// Safety check for every growl-builder preset (spec.md section 5: no demo may exceed the −1 dBFS
// ceiling), modelled on vocal-chain-safety.test.ts and src/audio/bass-safety.test.ts.
//
// Every preset of every demo, and the same preset with that demo's A/B block flipped (one click
// away), is rendered OFFLINE through the real cores in the order the graph plays them
// (render.ts): FM -> distortion -> formant -> comb -> low-pass -> level -> FM trim -> sub split
// -> BrickwallLimiter, over two bars of the riff and over held notes from E1 to E2 (the play
// buttons' range). Matched bypass is included for the compared block only (every other bypass is
// unity): a bypassed chain stage at the trim the graph would settle on (bass-render.ts's
// measureStageTrimDb), a bypassed FM source at its offline trim, a bypassed sub split at its
// estimated trim.
//
// The output sample peak must be <= −1 dBFS, no sample may be NaN or infinite, and no preset may
// lean on the limiter by more than MAX_LIMITER_GR_DB: what you hear must be the preset, not the
// safety limiter. Every preset's pre-limiter peak and limiter gain reduction is logged. The
// resampling demo's loops are checked the same way.
import { describe, expect, it } from 'vitest';
import { measureStageTrimDb } from '../../audio/bass-render';
import { SAFETY_CEILING_DB } from '../../audio/limiter-core';
import { midiToHz } from '../../audio/synth-core';
import { DEMO_CONFIGS, type DemoId, demoPresets } from './demos';
import { computeFmTrim, estimateSubTrim } from './match';
import {
  BLOCK_IDS,
  type BlockId,
  type GrowlSettings,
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
const MAX_LIMITER_GR_DB = 6;
const EPS_DB = 1e-6;
const HELD = [28, 33, 40].map((m) => midiToHz(m));

interface Case {
  name: string;
  settings: GrowlSettings;
}

/**
 * Every preset of every demo as loaded, and with the compared block flipped (one click away).
 * In the playground any block you toggle becomes the compared one, so there every block is
 * flipped in turn.
 */
const CASES: Case[] = (Object.keys(DEMO_CONFIGS) as DemoId[]).flatMap(
  (demo) => {
    const cfg = DEMO_CONFIGS[demo];
    const targets: readonly BlockId[] = cfg.advanced
      ? BLOCK_IDS
      : [cfg.compare];
    return demoPresets(demo).flatMap((p) => [
      {
        name: `${demo} / ${p.id}`,
        settings: { ...p.settings, compare: cfg.advanced ? null : cfg.compare },
      },
      ...targets.map((t) => ({
        name: `${demo} / ${p.id} (${t} flipped)`,
        settings: applySettings(
          { ...p.settings, compare: t },
          bypassPatch(t, !isBypassed(p.settings, t)),
        ),
      })),
    ]);
  },
);

/**
 * The matched-bypass trim the live graph would apply: only the compared block is matched (every
 * other bypass is unity), and only while it is bypassed.
 */
function trims(
  s: GrowlSettings,
): Pick<GrowlRenderInput, 'bypassTrimsDb' | 'fmTrimDb' | 'subTrimDb'> {
  const t = s.compare;
  if (!t || !s.matching || !isBypassed(s, t)) return {};
  if (t === 'fm') return { fmTrimDb: computeFmTrim(s, FS).trimDb };
  if (t === 'sub') return { subTrimDb: estimateSubTrim(s, FS).trimDb };
  return {
    bypassTrimsDb: {
      [t]:
        measureStageTrimDb(
          {
            sampleRate: FS,
            chain: s.chain,
            noteHz: midiToHz(33),
            holdSeconds: 3,
            tailSeconds: 0,
          },
          t,
        ) ?? 0,
    },
  };
}

describe('growl builder safety: offline render through the limiter', () => {
  const rows: string[] = [];

  it('covers every demo preset, each with its compared block flipped', () => {
    const n = (Object.keys(DEMO_CONFIGS) as DemoId[]).reduce(
      (sum, d) =>
        sum +
        demoPresets(d).length *
          (1 + (DEMO_CONFIGS[d].advanced ? BLOCK_IDS.length : 1)),
      0,
    );
    expect(CASES.length).toBe(n);
  });

  it.each(CASES.map((c) => [c.name, c] as const))(
    '%s stays at or under −1 dBFS, limiter GR ≤ 6 dB',
    (name, c) => {
      const t = trims(c.settings);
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
