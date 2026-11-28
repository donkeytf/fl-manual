# Audio inventory (raw stems)

Source: `/home/donk/claude/fl-tools/data/audio/` (git-ignored). Generated with `python3 -I scripts/inspect-stems.py` (stdlib only). Level figures are from the 16-bit samples; RMS/peak use a stereo mono-mix for RMS and the max absolute sample for peak.

All 9 files: PCM 16-bit, 44100 Hz, 2 channels (confirmed with ffprobe).

Song assignment follows spec.md section 6 (Q1 resolved): Song A = 140 bpm, Song B = 150 bpm. One bar = 4 x 60 / bpm s (140 bpm: 75600 samples; 150 bpm: 70560 samples).

## Table

| Stem | Song | bpm | Bars (declared) | Samples | Seconds | Expected (declared bars) | Diff (samples) | Peak dBFS | RMS dBFS | Lead offset (first > -60 dBFS) | Dry/wet | Rings past bar boundary |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bass_140bpm_8bars | A | 140 | 8 | 875503 | 19.853 | 604800 | +270703 (+6.14 s) | -5.92 | -20.37 | 12 samples | unknown (no `_wet` suffix; has a tail) | yes, > -60 dBFS until 731386 (2.87 s after bar 8) |
| drums_140bpm_8bars | A | 140 | 8 | 696347 | 15.790 | 604800 | +91547 (+2.08 s) | -5.95 | -17.44 | 9 samples | unknown (no `_wet` suffix; has a tail) | yes, > -60 dBFS until 646307 (0.94 s after bar 8) |
| kick_140bpm_4onfloor_8bars | A | 140 | 8 | 696347 | 15.790 | 604800 | +91547 (+2.08 s) | -7.32 | -17.33 | 9 samples | dry (per spec.md) but has a tail | yes, > -60 dBFS until 646324 (0.94 s after bar 8) |
| synths_140bpm_8bars_wet | A | 140 | 8 | 958584 | 21.737 | 604800 | +353784 (+8.02 s) | -6.04 | -23.63 | 8 samples | wet | yes, > -60 dBFS until 761451 (3.55 s after bar 8) |
| kick_150bpm_1bar | B | 150 | 1 | 70744 | 1.604 | 70560 | +184 (+4.2 ms) | -5.85 | -16.44 | 8 samples | dry (per spec.md) | no; the extra 184 samples are at about -94 dBFS, last > -60 dBFS at 61617 |
| vocals_150bpm_wet | B | 150 | unknown | 842625 | 19.107 | unknown | unknown | -11.00 | -25.45 | 2 samples | wet | yes, > -60 dBFS until 785094; main content ends near 608147 (see notes), so about 4.0 s of tail |
| vocals_lead_150bpm_dry | B | 150 | unknown | 608147 | 13.790 | unknown | unknown | -14.22 | -28.35 | 1 sample | dry | not applicable; file ends mid-signal (last 100 ms RMS -37 dBFS, words at about -19 dBFS in the last 250 ms) |
| vocals_quiet_double_150bpm_dry | B | 150 | unknown | 604997 | 13.719 | unknown | unknown | -51.72 | -65.78 | 49 samples | dry | not applicable; file ends mid-signal (about -66 dBFS) |
| vocals_wide_doubles_150bpm_dry | B | 150 | unknown | 608147 | 13.790 | unknown | unknown | -35.41 | -56.89 | 13 samples | dry | not applicable; file ends mid-signal (about -64 dBFS) |

First sample above -30 dBFS (first strong transient): bass 22, drums 15, kick_140 15, synths 11, kick_150 27, vocals_wet 44, vocals_lead 9; quiet_double and wide_doubles never reach -30 dBFS.

## Bar-1 alignment

Every stem has signal above -60 dBFS within the first 50 samples (about 1 ms), and the Song A stems and kick_150 reach -30 dBFS within 27 samples. So bar 1 starts at sample ~0 for all files; no leading silence needs trimming. Nothing was measured about grid alignment beyond onset position (no tempo-grid fit was done).

## Notes and surprises

1. **The 140 bpm files are not 8 bars long.** They are 8 bars of material plus a decaying tail: per-bar RMS is steady for bars 1-8 (bass -18 to -19.6 dB, drums -16.2 to -17.6, kick -16.2 to -17.4, synths -21 to -22) and then drops sharply in bar 9. Durations are 11.6 (bass), 9.2 (drums, kick), 12.7 (synths) bars. The 8-bar count is confirmed by the per-bar level profile, not by the duration. The prep script must trim to 8 x 75600 = 604800 samples, and for the wet/ringing stems wrap the tail into the loop start (spec.md section 6).
2. **drums and kick_140 are the same length (696347) and nearly identical in level shape**, and both show a decaying tail (about 0.94 s above -60 dBFS) past bar 8 even though the kick is described as dry. The envelope decays smoothly across the bar-8 boundary with no new hit at bar 9, so it reads as a ring-out, not a downbeat. Whether this is reverb, release or a render-tail setting is unknown.
3. **bass has a long tail** (2.87 s above -60 dBFS, still at -34 dBFS RMS in bar 9) and is not labelled wet. Dry/wet status is therefore unknown; it is not guessed.
4. **kick_150bpm_1bar is 184 samples (4.2 ms) longer than one 150 bpm bar.** The extra samples are near silence (about -94 dBFS), so trimming to 70560 is safe. Repeating it to 8 bars needs a trim to 70560 first, otherwise the loop drifts 184 samples per repeat. It is also notable that the first sample above -30 dBFS is at 27, later than the other Song A stems.
5. **The vocal stems have no bar count in the filename and their length is not a whole number of bars.** The three long dry/wet files share a content length of 608147 samples (13.790 s = 8.619 bars at 150 bpm). vocals_150bpm_wet loud material ends at about 608147 as well (250 ms envelope) and then rings out for about 4 s; the dry files end abruptly at 608147 with signal still present. quiet_double is 604997 (3150 samples = 71 ms shorter). The bar count is therefore **unknown**: 8 or 9 bars are both plausible (8 bars = 564480, 9 bars = 635040 samples) and the dry files look cut short at 13.79 s. This needs the owner's input or the source project.
6. **Level differences between vocal stems are very large.** vocals_lead peaks at -14.2 dBFS, wide_doubles at -35.4 and quiet_double at -51.7 dBFS (RMS -65.8). The quiet double is close to inaudible without gain; any demo that plays it needs level matching (not done here). vocals_150bpm_wet peaks at -11.0 dBFS.
7. Peak levels of the Song A stems are all about -6 dBFS, so there is headroom and no clipping (nothing is at 0 dBFS).
8. Source song is taken from spec.md section 6 and the filename bpm; it was not independently verified from the audio (no tempo detection was run). Tempo of each stem is as in the filename: unverified from the audio.
