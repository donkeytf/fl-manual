# FL Studio Tools: Feasibility Research

**Reviewed:** November 28, 2026  
**Workspace:** `fl-tools`  
**Related decision:** [FL Studio Tools: Conclusion and Recommended Roadmap](FL-STUDIO-CONCLUSION.md)

## Executive findings

The ideas are feasible, but they have different costs and depend on different kinds of work:

- A searchable shortcut reference is the quickest deliverable. It should add context, search, and platform filtering rather than reproduce the entire manual.
- Advanced routing guides can be useful with little software work. The key concept to teach is that Playlist tracks and Mixer tracks are not automatically the same thing.
- A read-only project and template audit is the strongest personalized utility. The `flpdiff` CLI has now parsed both supplied FL Studio 26 projects and reported project metadata, channels, plugins, samples, and a semantic comparison.
- Project generation should wait until parser summaries and generated files are validated against the actual FL Studio version used to save the template.
- Presets are feasible through FL Studio's own channel, effect, and mixer-state save mechanisms; their usefulness depends on the plugins and workflow they target.

The workspace has two FLP files and their sample folders. `flpdiff` successfully parsed both files, which identify as saved by FL Studio **26.1.3.5570**. Its comparison reported five changes, all involving the project data path and four sampler paths. Those absolute Windows paths are a concrete portability concern to verify in FL Studio.

## Workspace inventory

The workspace currently contains project assets rather than a tool or documentation implementation. No root `README.md` or `AGENTS.md` was present during this inspection.

| Path | Observation |
|---|---|
| `data/donk-template/donk3.flp` | FLP file, 2,430,143 bytes |
| `data/donk-project/donk.flp` | FLP file, 2,429,912 bytes |
| `data/donk-project/Backup/donk (overwritten on 28 November at 12h13).flp` | Backup project file |
| Both `Samples/` directories | Contain the same four named WAV files: `kick digi ✬ factory!.wav`, `snr hard ✬ bubbles!.wav`, `clap ✬ moons.wav`, and `hh ✬ invite.wav` |
| `data/donk-template/Backup/` | Directory present; no backup file appeared in the inventory |

The FLP headers identify version `26.1.3.5570`. The template file SHA-256 is `ba8522d9c1d4e9f6bd5eee05d64ddbf2040e8e96a808c016568536e1a9e716e5`; the project file SHA-256 is `402b8ae71494f683782419cf971d8acbe64936d333f50ea98d038fad808884d0`.

The matching sample directories are a useful starting point for portability. The file listing did not reveal `.fst` preset files or implementation code. The parser summary below provides a first inventory, but its Mixer and Playlist counts still need validation in FL Studio before treating them as template-design findings.

### Parser-reported project summary

`flpdiff info` returned the same summary for both files:

```text
FL Studio 26.1.3.5570 | 150.0 BPM | 4/4 | PPQ 96
Channels: 11 (4 automations, 3 instruments, 4 samplers)
Patterns: 1
Mixer: 129 active inserts, 27 effect slots
Arrangements: 1 (500 tracks, 0 clips)
Samples: kick digi ✬ factory!.wav, snr hard ✬ bubbles!.wav,
         clap ✬ moons.wav, hh ✬ invite.wav
```

The output also listed plugins. The JSON export for the template was 428,014 bytes and included `metadata`, `channels`, `mixer`, `arrangements`, `patterns`, and `opaque_events`. It reports 44 named Playlist tracks among 500, all with zero items; one `main` pattern with zero notes; 129 Mixer insert records, 52 named; and 27 populated effect slots. The named Playlist and Mixer lanes outline drums, bass, chords, leads, vocals, effects, ambience, and foley. The channel list contains 4 samplers, 3 instruments, and 4 automation channels.

Several plugin slots name third-party products, including Vital, Ozone 11, and Arturia Comp DIODE-609. The JSON also lists `target_insert: null` for each channel and empty `routes_to` arrays on Mixer inserts. Those empty fields do not prove that FL Studio has no effective routing; treat the parser's routing representation as unverified until checked in the native application.

## Project and preset format feasibility

### FLP projects and sample portability

Image-Line describes `.flp` as FL Studio's native project format. An FLP retains project data but does not include the samples used by the project. Image-Line's zipped project format packages the project with its samples and presets; the manual notes that the bundled sample collection covers Sampler Channels and Audio Clips, with exceptions for samples used inside third-party plugins. See [Project File Formats](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_project.htm).

This means a project inspector can be valuable even without editing anything: it can report sample paths and dependencies, flag missing assets, and explain whether a project folder or zipped project is ready to move to another machine.

### Channel presets and mixer states

Image-Line documents channel state presets as `.fst` files in [Channel Settings](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/chansettings.htm). Effect presets can also be saved as `.fst` files through an effect slot's menu, as documented in [Effects Slots](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/mixer_plugin.htm).

A saved Mixer track state is a separate operation: the Mixer menu saves the selected track's settings and plugin filters and can restore them later. See [Mixer Menu](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/mixer_mixermenu.htm). A useful preset collection could therefore include channel presets, effect presets, and whole mixer-track states, while clearly stating plugin and FL Studio requirements.

### Parsing the provided FLP files

There are third-party FLP parsers, and programmatic inspection of these files has been demonstrated:

1. I installed PyFLP 2.2.1 into a disposable directory and attempted to parse `data/donk-template/donk3.flp` with the package's `pyflp.parse(...)` API.
2. The attempt failed on Python 3.14.4 with `TypeError: <enum 'EventEnum'> has no members`.
3. PyPI lists PyFLP 2.2.1 as released on June 5, 2023, under GPLv3, with Python classifiers through 3.11. Its documentation provides `parse` and `save` APIs and says to keep a backup before saving. Independently, any generated or modified file should be reopened in FL Studio for validation. See [PyPI](https://pypi.org/project/pyflp/) and [PyFLP documentation](https://pyflp.readthedocs.io/en/stable/reference.html).
4. I ran `flpdiff` 0.1.2's `info` and `info --format json` commands on the template and its `info` command on the working project. It returned summaries for both FL 26.1.3.5570 files and a 428,014-byte JSON structure for the template. Its public compatibility table lists tests through FL Studio 25, so this is direct evidence for these two files, not a general FL 26 compatibility guarantee. The README says JSON output emits the full project structure. See the [`flpdiff` README](https://github.com/dawhubapp/flpdiff).
5. The semantic comparison returned exit code 1 and reported `5 changes (1 metadata, 4 channels)`: one data-path change and four sampler sample-path changes. The README documents exit code 1 for projects with differences and code 2 for parse or I/O errors.

The PyFLP failure does **not** prove that FL Studio 26 files are inherently unreadable; the runtime or parser may be responsible. `flpdiff` did successfully read these specific FL 26 files and produced useful metadata and a semantic diff. Native validation is still needed before trusting every parsed field or writing project files.

The read-only audit can use `flpdiff info <project.flp> --format json` rather than implementing a new FLP parser. The next validation step is to compare the reported version, tempo, channel counts, sample paths, Mixer state, and Playlist counts with the same projects open in FL Studio. In particular, verify the empty routing fields and the 500-track/zero-clip report. Do not write back to either source project until round-trip behavior is independently verified.

### Concrete portability finding

The semantic diff reports these stored paths:

- Project data path changes from `C:\Users\donk\Documents\Image-Line\FL Studio\Projects\Templates\donk3\` to `C:\A\ALL OF THE MUSICS\projects\templates\donk\`.
- Each of the four sampler paths changes from the template's absolute Windows path to the corresponding absolute path under `C:\A\ALL OF THE MUSICS\projects\templates\donk\Samples\`.

The diff output contained only those five path changes. The workspace contains matching `Samples/` folders under both `data/donk-template/` and `data/donk-project/`, but the project metadata points outside this workspace. A copied project may therefore depend on FL Studio's sample search behavior. Verify the files resolve when opened from this directory; for handoff, use a zipped project or another tested relative-path workflow. Image-Line documents that `.flp` does not include samples and that a zipped project bundles the FLP with samples, subject to third-party plugin sample exceptions: [Project File Formats](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_project.htm).

## Shortcut reference feasibility

Image-Line's own [Keyboard & Mouse Shortcuts](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/basics_shortcuts.htm) page includes Windows and macOS equivalents, but it explicitly notes that shortcut behavior depends on the active window or plugin and that its list is incomplete.

That makes a small interactive reference feasible and useful if it improves retrieval rather than merely copying the manual:

- Search by action, key, or application area.
- Filter by Playlist, Piano roll, Channel Rack, Mixer, Browser, and global actions.
- Show Windows/macOS key differences.
- Include context notes, such as single-key shortcuts being affected by Typing keyboard to piano.
- Link each item to its official source and record the FL Studio version/date checked.

The main maintenance cost is keeping shortcut data current and preserving context. A structured shortcut list with one source link per entry is easier to update than a hand-authored page with shortcuts embedded in markup.

## Routing and power-user documentation

Image-Line's Mixer manual explains Channel Rack-to-Mixer routing, Playlist tracks in Instrument or Audio Track mode, sends, sidechains, and submixes. These actions provide a practical outline for a routing guide; see [Mixer Menu](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/mixer_mixermenu.htm).

High-value guide topics:

1. Channel Rack versus Playlist versus Mixer: what each track represents.
2. Route one or many channels to Mixer inserts.
3. Sends and submixes versus sidechain routing.
4. A sample-based project template with a labeled routing map.
5. Portable projects: samples, presets, plugin dependencies, backups, and zipped project export.

These should use small, concrete example projects and diagrams. A "power-user features" guide without a specific task is too broad to prioritize.

## Idea comparison

Effort estimates are relative, not time guarantees.

| Idea | Relative effort | Potential value | Main dependency or risk |
|---|---|---|---|
| Searchable shortcut sheet | Low | Medium to high for frequent lookup | Version and context maintenance |
| Advanced routing guides | Low to medium | High for users who need specific workflows | Examples must match current FL Studio behavior |
| Read-only template/project audit | Medium | Very high and personalized | Parser summaries still need native-app validation |
| Template/project generator | Medium to high | High after the template structure is understood | Writing valid FLP files and validating in FL Studio |
| Channel, effect, and mixer presets | Low software effort; medium authoring effort | Medium to high for a defined workflow | Plugin availability, versions, and taste |

The order that minimizes risk is to validate parser summaries and sample-path resolution in FL Studio, then build a read-only audit over `flpdiff`'s JSON output. A quick shortcut page can ship independently while that comparison is done. Consider a smaller "lite" template only if the 44 named empty Playlist tracks and 52 named Mixer inserts prove cumbersome in actual use.

## Additional opportunities

- **Project readiness and portability report:** missing samples, external plugin requirements, duplicate assets, and whether dependencies are bundled.
- **Routing map:** render channel-to-insert routing, sends, sidechains, and submixes as a readable graph.
- **Template comparison:** compare the starter template with a working project and summarize what changed. The first `flpdiff` comparison reported only a data-path change and four sampler-path changes, making a tailored portability report an immediate candidate.
- **Workflow-specific starter packs:** small, clearly named templates and matching mixer/channel presets for a defined task, with required plugins listed.
- **Render and handoff checklist:** stem naming, sample collection, backup, and project packaging steps.

The current Image-Line manual documents Gopher as an experimental assistant that can inspect projects and manipulate some channel and Mixer controls. That reduces the value of a generic FL Studio chatbot; a focused offline reference, portability report, or specialized routing guide would complement it better. See [Gopher Control](https://cluster.image-line.com/fl-studio-learning/fl-studio-online-manual/html/gopher/gopher_control.htm).

## Sources and evidence

### Local evidence

- Workspace file inventory of `data/`.
- FLP header bytes identifying `26.1.3.5570`.
- SHA-256 hashes and file sizes recorded above.
- Isolated PyFLP 2.2.1 parse attempt and its exact Python exception.
- Successful `flpdiff 0.1.2 info` output for both projects and a semantic diff showing five path-related changes (exit 1 because differences were found).
- Successful 428,014-byte `flpdiff info <template.flp> --format json` export and structural inspection of channels, tracks, Mixer records, plugin slots, and routing fields.
- No implementation files, README, or root `AGENTS.md` found at inspection time.

### External references

- [Image-Line: Keyboard & Mouse Shortcuts](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/basics_shortcuts.htm)
- [Image-Line: Project File Formats](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_project.htm)
- [Image-Line: Mixer Menu](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/mixer_mixermenu.htm)
- [Image-Line: Channel Settings](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/chansettings.htm)
- [Image-Line: Effects Slots](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/mixer_plugin.htm)
- [Image-Line: Gopher Control](https://cluster.image-line.com/fl-studio-learning/fl-studio-online-manual/html/gopher/gopher_control.htm)
- [PyFLP on PyPI](https://pypi.org/project/pyflp/)
- [PyFLP documentation](https://pyflp.readthedocs.io/en/stable/reference.html)
- [`flpdiff` project and compatibility table](https://github.com/dawhubapp/flpdiff)
