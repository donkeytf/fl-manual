// Safety check for every compression demo preset (spec.md section 5: "Break it" presets must
// not exceed the -1 dBFS ceiling) plus the stem/song rules (spec.md section 6).
//
// Every preset of every demo, "normal" and "break it", is rendered OFFLINE through the real
// compressor core, makeup, parallel mix, stem gain, loudness match and limiter core, in the
// order the engine chain uses (see safety-render.ts), and the output sample peak must be
// <= -1 dBFS.
//
// Two input sources:
//  - synthetic (always runs, so CI covers it): worst-case full-scale noise bursts and square
//    waves scaled to each stem's peak level from public/audio/manifest.json, for every source
//    the demo offers. The WAV loops are git-ignored, so CI never has them.
//  - real (runs only when public/audio/*.flac exist and ffmpeg is on PATH):
//    the owner's actual loops, for each preset's effective stem(s).
//
// Scope: the render models a single stem (or a main/sidechain-source pair), NOT several
// stems summed on the bus. Sidechain demos play their own sources at unity gain
// (session.ts `ownSources`), so they are rendered with stemGainDb 0 and keyGainDb 0.
//
// The PRE-limiter peak of every break-it preset is logged as a table (and asserted to be a
// finite number) so it is visible which presets lean on the limiter.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Manifest } from '../../audio/manifest';
import { DEMO_CONFIGS, type DemoId } from './demos';
import {
  DEFAULT_SETTINGS,
  STEMS,
  type CompressionPreset,
  type DemoSettings,
  type SourceChoice,
  applySettings,
  parseSourceId,
} from './model';
import {
  CEILING_LINEAR,
  type Channels,
  parseWav16,
  renderChain,
  syntheticStem,
} from './safety-render';

const root = resolve(__dirname, '../../..');
const audioDir = resolve(root, 'public/audio');
const manifest = JSON.parse(
  readFileSync(resolve(audioDir, 'manifest.json'), 'utf8'),
) as Manifest;
const stemInfo = (id: string) => {
  const s = manifest.stems.find((x) => x.id === id);
  if (!s) throw new Error(`stem ${id} missing from the manifest`);
  return s;
};

const demoIds = Object.keys(DEMO_CONFIGS) as DemoId[];

interface Case {
  name: string;
  demo: DemoId;
  breakIt: boolean;
  settings: DemoSettings;
  /** Source the preset plays (its own stem, else the demo default). */
  effective: SourceChoice;
  /** Every source the reader could switch to while this preset is active. */
  sources: SourceChoice[];
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const demo of demoIds) {
    const cfg = DEMO_CONFIGS[demo];
    const base = applySettings({ ...DEFAULT_SETTINGS }, cfg.initial);
    const def: SourceChoice = cfg.keyStem
      ? { stem: cfg.stem, keyStem: cfg.keyStem }
      : { stem: cfg.stem };
    const sources = (cfg.sources ?? [])
      .map((s) => parseSourceId(s))
      .concat([def]);
    const entries: [string, CompressionPreset | null][] = [
      ['(initial)', null],
      ...cfg.presets.map((p): [string, CompressionPreset] => [p.id, p]),
    ];
    for (const [id, p] of entries) {
      out.push({
        name: `${demo} / ${id}`,
        demo,
        breakIt: p?.kind === 'break-it',
        settings: p ? applySettings(base, p.settings) : base,
        effective: p?.stem ? { stem: p.stem } : def,
        sources: p?.stem ? [{ stem: p.stem }, ...sources] : sources,
      });
    }
  }
  return out;
}

const ALL = cases();

function run(
  c: Case,
  s: SourceChoice,
  load: (id: string) => { sampleRate: number; channels: Channels },
) {
  const m = load(s.stem);
  const key = s.keyStem ? load(s.keyStem) : undefined;
  return renderChain({
    sampleRate: m.sampleRate,
    settings: c.settings,
    main: m.channels,
    key: key?.channels,
    // session.ts: a demo with its own sources (main + sidechain) plays them at unity gain
    // and skips per-stem gain; every other demo plays the engine stem with its manifest gain.
    stemGainDb: s.keyStem ? 0 : stemInfo(s.stem).gainDb,
    keyGainDb: 0,
  });
}

function synth(id: string) {
  const info = stemInfo(id);
  return {
    sampleRate: info.sampleRate,
    channels: syntheticStem(info.peakDbfs, info.sampleRate, 3, id.length),
  };
}

const wavPath = (id: string) => resolve(audioDir, stemInfo(id).file);
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const realAvailable =
  hasFfmpeg && Object.keys(STEMS).every((id) => existsSync(wavPath(id)));
// The published loops are FLAC; decode to WAV bytes with ffmpeg (lossless) for the 16-bit parser.
function loadWavBytes(path: string): Uint8Array {
  if (!path.endsWith('.flac')) return new Uint8Array(readFileSync(path));
  const r = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', path, '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'],
    { maxBuffer: 1 << 28 },
  );
  if (r.status !== 0) throw new Error(`ffmpeg failed on ${path}`);
  return new Uint8Array(r.stdout);
}
const realCache = new Map<string, ReturnType<typeof parseWav16>>();
function real(id: string) {
  let w = realCache.get(id);
  if (!w) {
    w = parseWav16(loadWavBytes(wavPath(id)));
    realCache.set(id, w);
  }
  return w;
}

const breakItPre = new Map<string, number>();
// Set SAFETY_REPORT=/path/file.txt to also write the pre-limiter table to a file.
const reportFile = process.env.SAFETY_REPORT;
const note = (line: string) => {
  console.info(line);
  if (reportFile) appendFileSync(reportFile, `${line}\n`);
};

describe('demo stems follow the song rule and the owner-stem rule', () => {
  it('has all 14 demos', () => expect(demoIds).toHaveLength(14));

  it.each(demoIds)('%s plays only owner stems from one song', (demo) => {
    const cfg = DEMO_CONFIGS[demo];
    const used = new Set<string>([cfg.stem]);
    if (cfg.keyStem) used.add(cfg.keyStem);
    for (const p of cfg.presets) if (p.stem) used.add(p.stem);
    for (const s of cfg.sources ?? []) {
      const parsed = parseSourceId(s); // throws on unknown stems or mixed songs
      used.add(parsed.stem);
      if (parsed.keyStem) used.add(parsed.keyStem);
      // a vocal source never has a key stem: vocal demos use Song B only
      if (STEMS[parsed.stem].song === 'B')
        expect(parsed.keyStem).toBeUndefined();
    }
    for (const id of used) {
      expect(Object.hasOwn(STEMS, id), `${id} is a known stem`).toBe(true);
      const info = stemInfo(id); // in the manifest, so the owner's loop
      expect(info.song).toBe(STEMS[id as keyof typeof STEMS].song);
    }
    if (cfg.keyStem) expect(STEMS[cfg.keyStem].song).toBe(STEMS[cfg.stem].song);
    if (cfg.sources) expect(cfg.sources).toContain(cfg.stem);
  });

  it('every break-it preset has a "what you will hear" caption', () => {
    for (const demo of demoIds)
      for (const p of DEMO_CONFIGS[demo].presets)
        if (p.kind === 'break-it')
          expect(p.listenFor, `${demo}/${p.id}`).toMatch(/\S{3,}/);
  });

  it('every teaching failure has a break-it preset', () => {
    const presets = (d: DemoId) => DEMO_CONFIGS[d].presets;
    const ids = (d: DemoId) => presets(d).map((p) => p.id);
    expect(ids('attack-release')).toEqual(
      expect.arrayContaining(['flat-kick', 'pump', 'stuck']),
    );
    expect(ids('makeup')).toContain('crushed');
    expect(ids('lookahead')).toContain('pre-duck');
    expect(ids('sidechain')).toEqual(
      expect.arrayContaining(['pump', 'over-duck']),
    );
    const flat = presets('attack-release').find((p) => p.id === 'flat-kick');
    expect(flat?.settings.attackMs).toBe(0.1);
    expect(flat?.stem).toBe('kick_140');
    const pump = presets('attack-release').find((p) => p.id === 'pump');
    expect(pump?.stem).toBe('bass_140');
  });
});

describe('every preset stays at or under -1 dBFS (synthetic worst-case stems)', () => {
  it.each(ALL.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    let worstPre = -Infinity;
    for (const s of c.sources) {
      const r = run(c, s, synth);
      expect(r.outputPeak, `${c.name} on ${s.stem}`).toBeLessThanOrEqual(
        CEILING_LINEAR,
      );
      expect(r.limiterPreClampPeakDb).toBeLessThanOrEqual(-1 + 1e-6);
      worstPre = Math.max(
        worstPre,
        r.preLimiterPeakDb,
        r.bypassPreLimiterPeakDb,
      );
    }
    expect(Number.isFinite(worstPre)).toBe(true);
    if (c.breakIt) breakItPre.set(c.name, worstPre);
  });

  it('survives the extreme corner of every control (makeup +24, no compression)', () => {
    for (const id of Object.keys(STEMS)) {
      const settings = applySettings(
        { ...DEFAULT_SETTINGS },
        { ratio: 1, makeupDb: 24, matching: false, mix: 1 },
      );
      const m = synth(id);
      const r = renderChain({
        sampleRate: m.sampleRate,
        settings,
        main: m.channels,
      });
      expect(r.outputPeak).toBeLessThanOrEqual(CEILING_LINEAR);
      expect(r.preLimiterPeakDb).toBeGreaterThan(-1); // the limiter is doing the work
      expect(r.limiterGrDb).toBeLessThan(-1);
    }
  });

  describe('loudness-match worst case (+24 dB)', () => {
    const rates = [44100, 48000];
    it.each(rates)(
      '+24 dB match alone stays <= -1 dBFS at %i Hz',
      (sampleRate) => {
        for (const id of Object.keys(STEMS)) {
          const info = stemInfo(id);
          const channels = syntheticStem(
            info.peakDbfs,
            sampleRate,
            3,
            id.length,
          );
          const r = renderChain({
            sampleRate,
            settings: applySettings(
              { ...DEFAULT_SETTINGS },
              { ratio: 1, makeupDb: 0, matching: false, mix: 1 },
            ),
            main: channels,
            stemGainDb: info.gainDb,
            matchOverrideDb: 24,
          });
          expect(r.matchGainDb).toBe(24);
          expect(r.outputPeak, id).toBeLessThanOrEqual(CEILING_LINEAR);
          expect(r.outputPeakDb).toBeLessThanOrEqual(-1 + 1e-6);
          expect(r.limiterPreClampPeakDb).toBeLessThanOrEqual(-1 + 1e-6);
          note(
            `match +24 dB alone @${sampleRate} ${id.padEnd(20)} pre-clamp ${r.limiterPreClampPeakDb.toFixed(2)} dBFS, out ${r.outputPeakDb.toFixed(2)} dBFS`,
          );
        }
      },
    );

    it.each(rates)(
      '+24 dB match with max makeup, mix 1 and a full-scale transient stays <= -1 dBFS at %i Hz',
      (sampleRate) => {
        for (const id of Object.keys(STEMS)) {
          // full-scale (0 dBFS) transients, on top of the manifest stem gain
          const channels = syntheticStem(0, sampleRate, 3, id.length);
          const r = renderChain({
            sampleRate,
            settings: applySettings(
              { ...DEFAULT_SETTINGS },
              { ratio: 1, makeupDb: 24, matching: false, mix: 1 },
            ),
            main: channels,
            stemGainDb: stemInfo(id).gainDb,
            matchOverrideDb: 24,
          });
          expect(r.outputPeak, id).toBeLessThanOrEqual(CEILING_LINEAR);
          expect(r.outputPeakDb).toBeLessThanOrEqual(-1 + 1e-6);
          expect(r.limiterPreClampPeakDb).toBeLessThanOrEqual(-1 + 1e-6);
          expect(r.preLimiterPeakDb).toBeGreaterThan(20); // the limiter is the only guard
          note(
            `match +24 dB + makeup +24 @${sampleRate} ${id.padEnd(20)} pre-limiter ${r.preLimiterPeakDb.toFixed(1)} dBFS, pre-clamp ${r.limiterPreClampPeakDb.toFixed(2)} dBFS, out ${r.outputPeakDb.toFixed(2)} dBFS`,
          );
        }
      },
    );
  });

  it('reports the pre-limiter level of the break-it presets', () => {
    expect(breakItPre.size).toBeGreaterThanOrEqual(10);
    const rows = [...breakItPre].map(
      ([n, v]) => `${n.padEnd(36)} ${v.toFixed(1)} dBFS`,
    );
    note(
      `Max pre-limiter peak per break-it preset (synthetic worst case):\n${rows.join('\n')}`,
    );
    // the +24 dB makeup preset exists to show the limiter acting
    expect(breakItPre.get('makeup / crushed')).toBeGreaterThan(-1);
  });
});

describe.runIf(realAvailable)(
  'every preset stays at or under -1 dBFS (the real loops in public/audio)',
  () => {
    it.each(ALL.map((c) => [c.name, c] as const))('%s', (_n, c) => {
      const r = run(c, c.effective, real);
      expect(r.outputPeak, c.name).toBeLessThanOrEqual(CEILING_LINEAR);
      if (c.breakIt)
        note(
          `real ${c.name.padEnd(36)} ${c.effective.stem.padEnd(20)} pre-limiter ${r.preLimiterPeakDb.toFixed(1)} dBFS, limiter GR ${r.limiterGrDb.toFixed(1)} dB`,
        );
    });
  },
);
