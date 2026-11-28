// Schema for src/data/shortcuts.json (FL Studio 26.1.3 on Windows).
// Every entry must cite the Image-Line online manual page it came from (spec.md section 8).
import { z } from 'astro/zod';

export const MANUAL_BASE =
  'https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/';

export const SHORTCUT_WINDOWS = [
  'Global',
  'Window Navigation',
  'File',
  'Pattern Selector',
  'Channel Rack & Step Sequencer',
  'Playlist',
  'Piano roll',
  'Mixer',
  'Browser',
  'Record/Playback/Transport',
  'Miscellaneous',
] as const;

export const SHORTCUT_TASKS = [
  'editing',
  'navigation',
  'recording',
  'playback',
  'view',
  'file',
  'mixing',
] as const;

export const shortcutEntrySchema = z
  .object({
    id: z.string().min(1),
    /** Key tokens using Windows names, e.g. ["Ctrl", "Shift", "S"]. May be empty for mouse-only. */
    keys: z.array(z.string().min(1)),
    /** Optional mouse modifier, e.g. "Alt + drag". */
    mouse: z.string().min(1).optional(),
    action: z.string().min(1),
    window: z.enum(SHORTCUT_WINDOWS),
    task: z.enum(SHORTCUT_TASKS),
    /** Online manual page this entry was taken from. */
    source: z.url().refine((u) => u.startsWith(MANUAL_BASE), {
      message:
        'source must be a page of the Image-Line FL Studio online manual',
    }),
    note: z.string().min(1).optional(),
    /** The key text exactly as written on the manual page (Ctrl/Cmd and Alt/Opt forms). */
    raw: z.string().min(1).optional(),
  })
  .refine((v) => v.keys.length > 0 || v.mouse !== undefined, {
    message: 'an entry needs keys or a mouse modifier',
  });

export const shortcutsFileSchema = z
  .object({ entries: z.array(shortcutEntrySchema) })
  .refine(
    (f) => new Set(f.entries.map((x) => x.id)).size === f.entries.length,
    {
      message: 'entry ids must be unique',
    },
  );

export type ShortcutEntry = z.infer<typeof shortcutEntrySchema>;
export type ShortcutWindow = ShortcutEntry['window'];
export type ShortcutTask = ShortcutEntry['task'];
