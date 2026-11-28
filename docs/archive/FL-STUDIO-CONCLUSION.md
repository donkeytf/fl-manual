# FL Studio Tools: Conclusion and Recommended Roadmap

**Decision date:** November 28, 2026  
**Research detail:** [FL Studio Tools: Feasibility Research](FL-STUDIO-RESEARCH.md)

## Recommendation

Build a small set of tools around one clear purpose: make FL Studio workflows easier to look up, understand, and reuse. Do not start with a generator. A current `flpdiff` CLI successfully read both project files saved by FL Studio 26.1.3.5570; its comparison found a concrete portability issue in their stored Windows paths. Validate those parser findings in FL Studio before changing or generating projects.

## Prioritized order

1. **Searchable shortcut reference — first deliverable.** Make an HTML page with search, application-area filters, and Windows/macOS key differences. Keep the context note and source links because Image-Line says shortcuts can vary by window or plugin and that its list is incomplete. [Official shortcut reference](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/basics_shortcuts.htm)
2. **Read-only portability report — first personalized utility.** `flpdiff` 0.1.2 reports the project data path changing from `C:\Users\donk\Documents\Image-Line\FL Studio\Projects\Templates\donk3\` to `C:\A\ALL OF THE MUSICS\projects\templates\donk\`, plus the same path change for all four sample files. Check that the supplied projects resolve their samples from this workspace in FL Studio; then make the report flag absolute paths and missing assets. The workspace already has a `Samples/` folder beside each project.
3. **Advanced routing guides — next documentation project.** Start with Channel Rack, Playlist, and Mixer roles, then show channel assignment, sends, sidechains, and submixes. Image-Line's Mixer manual documents those actions. [Mixer routing](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/mixer_mixermenu.htm)
4. **Template audit and routing map — flagship utility.** `flpdiff 0.1.2 info <project.flp> --format json` exports the template's channels, Mixer, Playlist tracks, patterns, and metadata, so the first audit can reuse an existing parser. The export reports 44 named Playlist tracks among 500 (all empty), one empty pattern, and 52 named Mixer inserts among 129 records with 27 populated effect slots. Confirm these values in FL Studio, especially the empty routing fields, before making recommendations. The named tracks form a broad scaffold for drums, bass, chords, leads, vocals, and effects; offer a smaller template only if that scaffold feels like overhead in actual use.
5. **Template generator and preset packs — later.** Build from a verified template and validate generated projects in FL Studio. FL Studio supports channel presets as FST files and saved Mixer track states, so preset distribution is practical once plugin requirements are documented. [Channel presets](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/chansettings.htm) · [Mixer states](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/mixer_mixermenu.htm)

## First release scope

- A concise, searchable shortcut reference with source and version notes.
- A read-only portability check that confirms whether the projects resolve their sample paths from this workspace in FL Studio.
- No automatic changes to the user's FLP files until parser summaries are confirmed in FL Studio and generated files pass a native open/save check.

For project handoff, keep the sample dependencies with the project or use FL Studio's zipped project format; `.flp` alone does not contain the project's samples. [Project File Formats](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_project.htm)

## What remains unknown

The parser reports the project version, tempo, time signature, channel types, plugins, sample names, and a path-only diff for these two files. The JSON's channel assignments are null and Mixer `routes_to` fields are empty, which does not establish that the actual FL Studio routing is empty. Confirm the summary and routing in FL Studio, especially the 52 named Mixer inserts and 44 named empty Playlist tracks, and test whether samples resolve from the workspace. Specific routing or arrangement recommendations should follow that inspection.

**Bottom line:** ship the shortcut reference for a quick win, address the absolute sample paths in a read-only portability report, and use a native FL Studio check to guide the deeper audit, generator, routing documentation, and presets.
