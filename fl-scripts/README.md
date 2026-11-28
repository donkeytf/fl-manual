# FL Studio Piano roll scripts

Three self-contained scripts (only `flpianoroll` and the Python stdlib are used):

- `pianoroll/Chord labels as markers.pyscript` - names chords among the selected
  notes (all notes if none are selected) and adds a marker per chord. Chord
  qualities: major, m, dim, aug, sus2, sus4, 7, maj7, m7, m7b5, dim7; inversions
  appear as slash chords (e.g. `C/E`). Grouping: onset (with a tick tolerance),
  per beat or per bar. Markers are named `Chord: <name>`; the "Clear earlier
  chord markers" option deletes only markers with that prefix.
- `pianoroll/Velocity tools.pyscript` - scale (%), compress/expand toward a
  centre, randomise +-N (seeded), ramp (crescendo/decrescendo by time) and
  accent by beat position. Velocity is a 0-1 float in the API; results are
  clamped to 0-1.
- `pianoroll/Orchestral humanizer.pyscript` - humanizes selected notes (all if
  none selected) for orchestral MIDI. Timing: seeded +-N ticks, optional
  section lag (lower pitches later) and per-chord-group offsets so chord tones
  stay together; time never goes below 0. Velocity: seeded +-N% (clamped 0-1)
  and an optional phrase arc (phrases split at gaps > X beats). Length: legato
  overlap (N ticks into the next note of the same voice, voices guessed by
  nearest pitch) or staccato shorten %; length is never below 1 tick.
  Deterministic for a given seed. Owner check pending: runs in FL 26.

## Install and run

1. Copy the `.pyscript` files into FL Studio's "Piano roll scripts" folder
   inside the User data folder (Settings > Piano roll scripts shows it). The
   absolute path is not documented and depends on the install, so look it up
   in FL. A subfolder becomes a category in the Scripts menu.
2. In the Piano roll, select notes (or none, to use all), open the Scripts
   menu, pick the script, set the dialog options and press OK.

## Tests (outside FL)

`npm run test:py` (also part of `npm test`) loads each script with a stub
`flpianoroll` module built from the API notes. The pure logic (chord naming,
grouping, velocity transforms) is plain functions at the top of each script;
the FL glue is `createDialog()` / `apply(form)`.

## Known API uncertainties

- Method casing: the manual uses `addInputKnob` / `getInputValue`, the API
  stubs use `AddInputKnob` / `GetInputValue`. The scripts try both.
- `AddInputKnobInt` has an unresolved extra `reserved` argument, so the scripts
  use `AddInputKnob` and round instead.
- Note numbering: stubs say 60 is middle C, the manual table says 48 = C4.
  Chord naming uses pitch classes only, so it is unaffected.
- `apply` may be re-run on every control change (live preview). Randomness is
  seeded for that reason; chord markers can be cleared on each run.
- Marker has no tag field, so chord markers are recognised by the `Chord: `
  name prefix. Whether the `Marker` constructor and `mode` behave as in the
  stubs is untested in FL.
- Sources were fetched through a summarising proxy, not the verbatim manual;
  check `Piano roll script reference.txt` in FL's factory script folder.

## Status

Owner check pending: runs in FL 26.

Note: chord names in these scripts use sharps only (C#, not Db).
