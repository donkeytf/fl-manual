# Product Spec: "FL Production and Audio Engineering for Dummy (Me)"

Status: draft for approval — 2026-11-28
Precedence: `spec.md` > sub-specs > `Plans.md`

## 1. Purpose

A personal, interactive music-production handbook, written for one FL Studio producer (the owner) and possibly
open-sourced as-is later. Its job is to **teach things the owner doesn't already know** and to **explain why**,
not just list settings.

Out of scope (decided 2026-11-28): template map/linter/diff, project generator, preset tooling, organization
systems, "explain my chain", MIDI controller scripts (low priority, not planned).

## 2. Reader

- Comfortable in FL Studio 26 on Windows; wants first-principles explanations.
- Math is optional: kept in collapsible "deep dive" boxes.
- Desktop-first layout; must remain readable on a phone.

## 3. Content types

| Type | Contract |
|---|---|
| **Concept lesson** | Interactive, in the style of GMTK's Platformer Toolkit: one idea or control per section, with a live demo, at least one "try this" prompt, and an ending playground. Generic audio processing, not plugin emulations. |
| **Tool guide** | Maps concepts onto one plugin's controls. Links to concept lessons instead of re-explaining them. Must record `pluginVersion`, `sources` (official manual links) and `verifiedInFL` (owner sign-off). |
| **Comparison / selection guide** | A map of the tool categories → the owner's plugins placed on it → a "which one when" decision guide → where the choice matters and where it doesn't. |
| **Trick card** | Problem → concept → signal flow → steps in FL → starting values with reasons → how to hear it → variations and mistakes. Only tricks the owner marked "new" in triage. |
| **Sound recipe** | Target sound → concepts used (linked lessons, not re-explained) → patch steps in Serum 2 (every control named, with a "Serum 2 User Guide v2.0.18, p. N" citation; starting values labelled as rules of thumb) → modulation → FX chain → resampling (FL Studio only where Serum 2 can't do the job; states that Serum's "Resample to" makes a wavetable and flattens movement) → variations and mistakes. Every recipe is built in Serum 2; where the User Guide is silent the page says "not in manual". Records `sources` (User Guide, plus the Image-Line manual for any FL step) and `verifiedInFL` (owner sign-off). |
| **Reference** | Glossary (every term defined once; hover cards in all pages) and the shortcut cheat sheet. |

Every page includes: a short "why this matters", glossary links, and sources for factual claims about third-party tools.

## 4. Owner environment (facts for tool guides)

| Item | Version | Source |
|---|---|---|
| FL Studio | 26.1.3.5570 | FLP header |
| Maximus, Fruity Multiband Compressor, Fruity Convolver | bundled with FL 26.1.3 | assumed bundled |
| Ozone | 11 | plugin name |
| FabFilter Pro-Q / Pro-L | 4 / 2 | plugin name |
| Serum | 2, current | owner |
| Vital | unknown (version rarely matters) | — |
| Melodyne | Studio 5.4.1.004 | owner |
| Auto-Tune Pro | 11.0.0 (x650) | owner |

`data/plugins.csv` may be inaccurate (it lists Serum 1, not Serum 2). Owner statements override it.

## 5. Interactive demos

- **Audio:** the owner's stems are the default. Synthesized audio may fill gaps. Bring-your-own (drag and drop) is secondary.
- **Safety (required):** audio starts only on a user gesture. Every demo passes through an output safety limiter
  (ceiling −1 dBFS) and a master volume control. "Break it" presets must not exceed that ceiling.
- **A/B honesty (required):** the bypass toggle is loudness-matched by default, with a visible "matched" indicator.
- **Correctness:** DSP maths (gain computer, envelope, crossovers) lives in pure, unit-tested functions shared with
  the AudioWorklet code.

## 6. Audio assets

- Raw stems live in `data/audio/` (git-ignored).
- A prep script produces web loops in the site's public folder (`public/audio/`, FLAC: lossless and gapless, so loops stay sample-exact), plus a manifest (bpm, bars, dry/wet, source song).
- Loops are trimmed to exact bar length; reverb tails are wrapped into the loop start so loops are seamless.
- The audio is the owner's own music. The owner approved publishing all stems on 2026-11-29. The FLAC loops are committed and published under CC BY 4.0 (see `LICENSE-CONTENT.md`); the raw stems and WAV intermediates stay git-ignored.
- Stems come from **two different songs at different tempos. They must never play together in one demo.**
  - Song A, 140 bpm: `drums`, `bass`, `synths` (wet) and `kick_140bpm_4onfloor` (dry).
  - Song B, 150 bpm: all `vocals_*` (lead, quiet double and wide doubles dry; one wet full vocal mix, with tails)
    and `kick_150bpm_1bar` (four-on-the-floor; the prep script repeats it to 8 bars).
  - Vocal demos that need a backing use Song B's kick, or synthesized 150 bpm parts.

## 7. Platform

- Static site, served from GitHub Pages at https://donkeytf.github.io/fl-manual/ (`site`/`base` set in `astro.config.mjs`).
- Licences (owner decision 2026-11-29): MIT for code (`LICENSE`), CC BY 4.0 for written content and audio stems (`LICENSE-CONTENT.md`).
- The deploy workflow runs on push to main and is gated by the repository variable `PAGES_ENABLED=true`.
- Lint, format, unit tests and production build must pass in CI.
- `data/` (FLP files, sample-pack samples, raw stems) is never committed.

## 8. Accuracy rules

- Never invent plugin parameters or UI details. Third-party claims cite official manuals or vendor documentation.
- A tool guide is "draft" until the owner sets `verifiedInFL: true`.
- Unknown facts are written as unknown; they are never guessed.
