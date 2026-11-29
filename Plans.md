# FL Production and Audio Engineering for Dummy (Me): Plans.md

Created: 2026-11-28 · Product contract: [spec.md](spec.md)

Priority key: **Required**, the agreed first slice (Phases 1–6) · **Recommended** (Phases 7–9) · **Optional** (Phases 10–12)

GitHub repo: `fl-manual` (private) · Site title: "FL Production and Audio Engineering for Dummy (Me)"

### Model and effort routing (owner instruction, 2026-11-28)

The goal is to conserve tokens: **Sonnet by default, Opus only for complex work.** Each task carries `[model:…]` and
`[effort:…]` tags, and the orchestrator passes them explicitly when it spawns a worker.

| Tier | When | Count |
|---|---|---|
| `sonnet` + `low` | Mechanical: housekeeping, repo push, release toggle | 3 |
| `sonnet` + `medium` | Default: scaffolding, tooling, UI primitives, wiring, review fixes | 13 |
| `sonnet` + `high` | Careful but well-defined: stem prep script, research, manual-sourced tool guides, comparisons | 8 |
| `opus` + `medium` | Explanatory writing that needs judgment but no DSP: trick cards | 1 |
| `opus` + `high` | Correctness-critical DSP (engine, compressor, crossovers, chain DSP) and flagship teaching lessons | 11 |
| `owner` | Owner action, no model | 1 |

- **Independent reviews** (harness-review) use `sonnet` + `medium`. Escalate to Opus only if a review finds a DSP correctness issue.
- **Orchestrator:** run the coordinating session on Sonnet (`claude --model sonnet`). Opus is spent only inside the tagged worker spawns.
- **Escalation rule:** if a Sonnet task fails its done-check twice, re-run it once on Opus and note this in the task row.

---

## Phase 1: Repo and site foundation (Required)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 1.1 | `[model:sonnet]` `[effort:low]` `[lane:fast]` `[tdd:skip:housekeeping]` `git init`; `.gitignore` covering `data/`, `node_modules/`, build output; move `FL-STUDIO-*.md` to `docs/archive/`; README stub | `git check-ignore data/audio/kick_140bpm_4onfloor_8bars.wav` exits 0; archive files exist; initial commit made | - | cc:done [6995400] |
| 1.2 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:skip:scaffold]` Scaffold a static docs site (Astro + Starlight, exact pinned versions) with the site title, and sections for Concepts, Tool guides, Comparisons, Tricks and Reference | `npm run build` exits 0; the 5 section index pages are in the build output | 1.1 | cc:done [2da8c7c] |
| 1.3 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:skip:tooling]` Lint, format and test baseline (lint+format tool, Vitest), plus a CI workflow running lint, format check, test and build | `npm run lint`, `npm run format:check`, `npm test` and `npm run build` all exit 0 locally | 1.2 | cc:done [9070762] |
| 1.4 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:required]` Content schemas for the 5 content types (spec §3). Tool guides require `pluginVersion`, `sources` and `verifiedInFL`; a sample page for each type | A test fixture of a tool guide missing `pluginVersion` fails the build; all 5 sample pages build | 1.2 | cc:done [647a6c8] |
| 1.5 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:required]` Glossary collection plus a hover-card component usable in any page | Hovering or focusing a glossary term shows its definition (component test); a missing glossary term fails the build | 1.4 | cc:done [1f310ad] |
| 1.6 | `[model:sonnet]` `[effort:low]` `[lane:release]` `[tdd:skip:infra]` Create a private GitHub repo and push; add the Pages deploy workflow, disabled until public | CI goes green on GitHub for the pushed commit; the deploy workflow file is present and gated (manual trigger or disabled) | 1.3 | cc:done [ee0cf5f] |

## Phase 2: Audio pipeline and interactive core (Required)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 2.1 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:skip:research]` Inspect the stems: confirm each stem's tempo, its bar-1 alignment, and which song it comes from (see open question Q1) | `docs/audio-inventory.md` lists each stem's bpm, bars, start offset, dry/wet, source song and level; ambiguous items are marked `unknown` | 1.1 | cc:done [ca92e5e] |
| 2.2 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:required]` Stem prep script (no external dependencies): trim to exact bars, wrap the tail into the loop start, set a level target, write web loops and `manifest.json` | Tests on synthetic WAVs: output length = bars×beats×60/bpm×sr samples (±0); output peak ≤ target; loop seam discontinuity below threshold; manifest validates | 2.1 | cc:done [8a69a48] |
| 2.3 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:required]` Audio engine: start only on user gesture, synced stem playback and looping, loudness-matched A/B bypass, output safety limiter (−1 dBFS ceiling) and master volume | Unit tests for the loudness-match gain and the limiter ceiling pass; a demo page plays, loops and A/Bs in a browser (owner check) | 1.3, 2.2 | cc:done [c353d1b] (owner browser check pending: /dev/engine) |
| 2.4 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:required]` UI primitives: keyboard-accessible knob/slider, peak/RMS meter, gain-reduction meter, before/after waveform scope, transfer-curve plot | Component tests for value mapping and keyboard control pass; all primitives are shown on a dev page | 1.3 | cc:done [c31acec] |
| 2.5 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:required]` Teaching compressor (AudioWorklet): threshold, ratio, knee, attack, release, makeup, lookahead, peak/RMS detection, external sidechain. Pure, tested functions shared with the worklet | Gain-computer and envelope tests match reference formulas (Giannoulis et al., JAES 2012) within 0.01 dB; the worklet imports the same functions | 2.3 | cc:done [0decb0b] |

## Phase 3: Compression lesson, the first flagship (Required)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 3.1 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Lesson text and structure: dynamic range → threshold → ratio → transfer curve → attack/release → knee → makeup gain and the loudness trap → detection → lookahead → sidechain/ducking → parallel → limiting as extreme compression → compressor types (VCA/FET/opto/vari-mu, mapped to the owner's plugins) → playground | Every section has one demo, at least one "try this" and glossary links; deep-dive boxes are collapsed by default; build passes | 2.4, 2.5, 1.5 | cc:done [d6b1360] |
| 3.2 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:skip:content]` Wire the demos to the stems (kick, drums, bass, dry lead vocal), plus "break it" presets | Every demo plays owner audio; every "break it" preset stays ≤ −1 dBFS (automated check) | 3.1, 2.2 | cc:done [e2243cb] |
| 3.3 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:skip:review]` Owner review, then fixes | Owner marks the lesson approved in Plans.md | 3.2 | cc:done (owner approved 2026-11-29) |

## Phase 4: Trick discovery (Required; runs in parallel with Phases 2–3)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 4.1 | `[model:sonnet]` `[effort:high]` `[lane:fast]` `[tdd:skip:research]` Research and draft a candidate trick list: vocals, low end, space, width, drums, mastering, FL-specific | `docs/tricks-candidates.md` has ≥ 40 one-line items, each with a source link and known/new/skip checkboxes | 1.1 | cc:done [ffc57d7] |
| 4.2 | `[model:owner]` `[lane:fast]` `[tdd:skip:owner-action]` Owner triage | Every item in 4.1 is ticked known, new or skip | 4.1 | cc:done (owner triaged 2026-11-29: 22 known, 37 new, 2 skip) |
| 4.3 | `[model:opus]` `[effort:medium]` `[lane:gate]` `[tdd:skip:content]` Write the first batch of trick cards (5–8 "new" items, ducked reverb/delay included if marked new) | Each card has every trick-card section from spec §3; build passes | 4.2, 1.4 | cc:done [e96baac] |

## Phase 5: Multiband and the Maximus guide (Required)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 5.1 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:required]` Band splitter (Linkwitz-Riley crossovers) with solo and mute per band | Test: the summed bands' magnitude response is flat within ±0.1 dB from 20 Hz to 20 kHz | 2.5 | cc:done [6995424] |
| 5.2 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Multiband compression concept lesson | Same DoD as 3.1, applied to this lesson | 5.1, 3.3 | cc:done [7bde870] |
| 5.3 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Maximus tool guide: concepts mapped to Maximus controls, sourced from the Image-Line manual, `pluginVersion: FL 26.1.3` | Every control in the manual's Maximus control list is covered; `sources` filled in; owner sets `verifiedInFL` | 5.2 | cc:done [74f747b] (owner verifiedInFL pending) |

## Phase 6: Vocal chain guide (Required)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 6.1 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:required]` Demo DSP for the chain: EQ (biquad), de-esser (split-band compressor), saturation, send reverb/delay with ducking | Unit tests for the de-esser band detection and saturation transfer pass | 2.5, 5.1 | cc:done [348addf] |
| 6.2 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Vocal chain concept guide: the stages, why the order matters, and a reorderable chain demo using the dry lead vocal | Every stage has an explanation and an audible toggle; chain order can be changed; build passes | 6.1, 3.3 | cc:done [c3dd0c1] |
| 6.3 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:skip:review]` Owner review, then fixes | Owner approval recorded | 6.2 | cc:TODO |

## Phase 7: Comparison guides (Recommended)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 7.1 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Compressor selection guide (types map → owner's compressors → decision guide) | Every compressor the owner listed is placed on the map; links to the compression lesson | 3.3 | cc:done [b9a73cd] |
| 7.2 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Melodyne Studio 5.4 vs Auto-Tune Pro 11, including "correct the sustain, keep the slides" in both tools | The workflow is cited from both vendors' manuals; owner verifies it in FL | 1.4 | cc:done [f7a977c] (owner FL verification pending; Auto-Tune cited from Pro X 10.1 guide, Pro 11 manual unread) |
| 7.3 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Further comparisons: limiters, reverbs, delays, saturation, Vital vs Serum 2 | One page per comparison meeting the comparison contract | 7.1 | cc:done [ca56d2d, 8c81101] |

## Phase 8: Tool guides for the focus plugins (Recommended)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 8.1 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:required]` EQ concept lesson plus EQ playground (filter types, Q, dynamic EQ band) | Biquad response tests pass; lesson DoD as in 3.1 | 2.4 | cc:done [3e5641d] (owner listening check pending) |
| 8.2 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Tool guides: Pro-Q 4, Pro-L 2, Fruity Multiband Compressor, Ozone 11 | Tool-guide schema valid; sources filled in; owner verification pending | 8.1, 5.2 | cc:done [0b5857b] (owner verifiedInFL pending) |
| 8.3 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:required]` Convolution concept lesson plus the Fruity Convolver guide | Impulse-response demo works; tool-guide DoD | 2.3 | cc:done [2dca9f9] (owner verifiedInFL pending) |
| 8.4 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:required]` Synthesis concept lesson (live browser synth) plus Vital and Serum 2 guides | Synth demo tests pass; every concept is mapped to its location in both synths | 2.4 | cc:done [5ac552f] (guide tables completed in 13.3; Vital from third-party manual; owner verifiedInFL deferred) |
| 8.5 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Melodyne Studio 5.4 and Auto-Tune Pro 11 graph-mode guides | Tool-guide DoD | 7.2 | cc:done [853b4c3] (owner verifiedInFL pending; Auto-Tune cited from Pro X 10.1 guide, Pro 11 manual unread) |

## Phase 9: Reference (Recommended)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 9.1 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:required]` Shortcut cheat sheet: structured data with a source for each entry, task view and window view, mouse modifiers, search, learn mode (per-browser storage, works without it), clickable keyboard view, printable cards | The data file validates against its schema; search and filter tests pass; the print stylesheet renders one window per page | 1.4 | cc:done [ce9cddd] |

## Phase 10–12: Optional

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 10.1 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:required]` Ear-training mini-games (which band was boosted, compressed or not) | Game logic tests pass | 5.1, 8.1 | cc:done [3e1e953] (owner browser check pending) |
| 10.2 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:required]` Piano Roll scripts, only if cheap: chord labels as markers, velocity tools | Script logic tested outside FL; runs in FL 26 (owner check) | - | cc:done [ba65238] (owner FL check pending) |
| 10.3 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:required]` Orchestral humanizer Piano Roll script (low priority) | Same as 10.2 | 10.2 | cc:done [c1bb654] (owner FL check pending) |
| 11.1 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:skip:planning]` Genre-focused theory and composition lessons, to be planned separately. Owner 2026-11-29: first topic is chord progressions and basic functional harmony; needs a discussion before planning | Separate plan approved | Phase 8 | cc:TODO |
| 12.1 | `[model:sonnet]` `[effort:low]` `[lane:release]` `[tdd:skip:release]` Go public: choose a licence, get the owner's OK for each stem, enable Pages | Owner approvals recorded; the public site loads | Phase 6 | cc:done [c7ec3c4] (owner 2026-11-29: MIT code + CC BY 4.0 content, all stems published as FLAC; repo public; Pages live at https://donkeytf.github.io/fl-manual/) |

## Phase 13: Owner feedback fixes (Required, added 2026-11-28)

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 13.1 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:required]` Fix "audio doesn't play" (`Cannot read properties of undefined (reading 'addModule')`: `audioWorklet` only exists in secure contexts). Engine detects a missing `audioWorklet` and fails with a clear, actionable on-page message in every demo family; add an HTTPS dev/preview option for LAN access; confirm vocal stems are 8 bars (`barsConfirmed: true`) | Unit test: insecure-context start rejects with the named error and the UI shows the message; `npm run dev:lan` serves HTTPS; a headless browser on the HTTPS LAN URL plays a demo with no console errors | - | cc:done [bb94edc] |
| 13.2 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:required]` Trick triage UI: an interactive page for reading and marking `docs/tricks-candidates.md` (cards, filter by category, keyboard shortcuts, progress), saved straight back to the markdown file by a dev-only endpoint, with a copy/download fallback | Parse/serialize round-trip tests; marking an item in the dev server updates the .md file; the page builds; no write endpoint in the production build | - | cc:done [b2f120b] |
| 13.3 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Finish 8.4's guide tables from the owner-supplied manuals in `data/manuals/` (Serum 2 User Guide, official; Vital user manual, third-party, labelled as such) | Every concept row in both guides has a location citing a manual page, or "not in manual"; the third-party source is labelled | - | cc:done [5ac552f] |

## Phase 14: Advanced sound design (Required, added 2026-11-29)

Owner feedback: the synthesis lesson covers only basics. Add the powerful parts: dubstep growls and basses, and glitchy "botanica" ear candy (owner's definition: a genre with very glitchy synths used as background ear candy, often granular processing layered on dubstep-style sound design). Structure, chosen by the owner: keep the basics lesson, add advanced concept lessons with live demos, plus step-by-step sound recipes.

**Serum 2 context (owner, 2026-11-29):** everything in this phase is written in the context of Serum 2, the typical synth for these genres. Every concept section says where it lives in Serum 2: oscillator type and warp modes, filter types, mod matrix, LFO modes, effects, granular/spectral/sample oscillators, the arpeggiator and clip sequencer, and so on. Each location is cited to a page of the Serum 2 User Guide v2.0.18 (data/manuals/, never committed). Concepts the guide doesn't cover are marked "not in manual". FL tools appear only where Serum 2 can't do the job, chiefly resampling into audio and FL-side glitch processing.

| Task | Content | DoD | Depends | Status |
|------|---------|-----|---------|--------|
| 14.1 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:required]` Bass sound-design DSP: FM/phase-mod operator pair, distortion as a sound source (soft/hard clip, wavefolder, bitcrush/downsample), formant (vowel) filter, comb filter; pure tested functions plus graph nodes. All demos go through the limiter. | Unit tests for each transfer function and filter response; offline renders of every preset stay ≤ −1 dBFS | 8.4 | cc:done [ff449c7] |
| 14.2 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Concept lesson "Bass sound design": FM, distortion and wavefolding as tone generators, formant/vowel movement ("talking" basses), comb filtering, tempo-synced modulation (wobble rates), resampling as a workflow, keeping the sub clean (split low end, mono). Every section maps to its Serum 2 controls. Live "growl builder" demo. | Lesson DoD as in 3.1; every section has a Serum 2 location with a manual page; growl builder can get from a sine to a talking growl with presets | 14.1, 3.3 | cc:done [fa9f779] |
| 14.3 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:required]` Glitch DSP: stutter/retrigger (tempo-synced), reverse, tape-stop, slice-shuffle, granular engine (grain size, density, position, spray, pitch, window), sample-rate/bit reduction; pure tested functions. | Unit tests for grain scheduling, slice maths and tempo sync; preset renders ≤ −1 dBFS | 14.1 | cc:done [8086012] |
| 14.4 | `[model:opus]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Concept lesson "Glitch and granular ear candy" (botanica-style): granular on resampled bass, stutters and gates, micro-edits, pitch and time artefacts, placing ear candy in a mix (level, width, density). The genre description is sourced or attributed to the owner. Built around Serum 2's own tools: granular oscillator, LFO and mod tricks, arpeggiator and clip sequencer, effects. FL's Gross Beat, Granulizer and Slicex appear only where Serum 2 can't do it. Live demo that runs Song A's resampled synths through the glitch and granular chain. | Lesson DoD as in 3.1; every section has a Serum 2 location with a manual page | 14.3, 14.2 | cc:done [dcb82fa] |
| 14.5 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Sound recipes: a "Sound recipe" content type in spec §3 and the schema (target sound → concepts → patch steps → modulation → FX chain → resampling → variations). All recipes are built in Serum 2. First batch: talking growl, reese, neuro bass, FM screech, granular ear-candy texture, and glitch stutter fill (Serum 2 patch, then resample in FL where needed). Every Serum 2 control is cited to a User Guide page. | Each recipe has every section; sources filled in; build passes | 14.2, 14.4 | cc:done [004e098] (owner verifiedInFL pending) |
| 14.6 | `[model:sonnet]` `[effort:high]` `[lane:gate]` `[tdd:skip:content]` Extend the Serum 2 tool guide (tool-guides/serum-2.mdx) with the advanced controls the new lessons use (warp modes, granular/spectral oscillators, mod matrix depth, LFO modes, FX), plus short FL guides only for the resampling and glitch helpers the recipes need (Edison resampling, Gross Beat). Harmor is dropped. | Tool-guide DoD; owner verification pending | 14.4 | cc:done [a0a38ac] (owner verifiedInFL pending) |
| 14.7 | `[model:sonnet]` `[effort:medium]` `[lane:gate]` `[tdd:skip:review]` Owner review of 14.2 and 14.4, then fixes | Owner approval recorded | 14.2, 14.4 | cc:TODO |

## Rejected (decided 2026-11-28)

Template map, template linter, project diff, FLP generator, preset tooling, organization systems,
"explain my chain", and MIDI controller scripts (parked at low priority, not planned).

## Resolved

- **Q1 (2026-11-28):** the vocals are from a 150 bpm song (files renamed); drums, bass, kick and synths are from a different 140 bpm song. `kick_150bpm_1bar.wav` is repeated to 8 bars. See spec §6.

## Deferred

- **Owner FL verifications (2026-11-28, owner):** `verifiedInFL` sign-offs, the 7.2 workflow check, and the 10.2/10.3 Piano roll script checks are deferred. Work proceeds; these stay pending.

- **150 bpm instrumental stem** (needed by Phase 6 vocal-over-backing demos): the owner will export one later. Until then, use the synthesized 150 bpm fallback. Check its status before starting 6.2.
