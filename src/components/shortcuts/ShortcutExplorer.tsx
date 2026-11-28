import { useEffect, useMemo, useState } from 'preact/hooks';
import './shortcuts.css';
import {
  SHORTCUT_TASKS,
  SHORTCUT_WINDOWS,
  type ShortcutEntry,
} from '../../data/shortcuts.schema';
import {
  createLearnedStore,
  entriesForKey,
  filterShortcuts,
  formatKeys,
  groupBy,
  normalizeKey,
  usedKeys,
  type LearnedStore,
} from './logic';

const KEYBOARD_ROWS = [
  [
    'Esc',
    'F1',
    'F2',
    'F3',
    'F4',
    'F5',
    'F6',
    'F7',
    'F8',
    'F9',
    'F10',
    'F11',
    'F12',
  ],
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['Tab', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', 'Enter'],
  ['Shift', 'Z', 'X', 'C', 'V', 'B', 'N', 'M'],
  ['Ctrl', 'Alt', 'Space', 'Delete'],
];

interface Props {
  entries: ShortcutEntry[];
}

export default function ShortcutExplorer({ entries }: Props) {
  const [query, setQuery] = useState('');
  const [win, setWin] = useState('');
  const [task, setTask] = useState('');
  const [view, setView] = useState<'window' | 'task'>('window');
  const [key, setKey] = useState<string | null>(null);
  const [learnMode, setLearnMode] = useState(false);
  const [store, setStore] = useState<LearnedStore | null>(null);
  const [, bump] = useState(0);

  // Storage is read after mount so server and client markup agree; failures fall back to memory.
  useEffect(() => {
    const s = createLearnedStore(() => window.localStorage);
    s.subscribe(() => bump((n) => n + 1));
    setStore(s);
  }, []);

  const used = useMemo(() => usedKeys(entries), [entries]);
  const base = key ? entriesForKey(entries, key) : entries;
  const shown = filterShortcuts(base, { query, window: win, task });
  const groups = groupBy(shown, view);
  const printGroups = groupBy(entries, 'window');

  if (entries.length === 0) {
    return (
      <p role="status">
        No shortcuts have been added yet. Entries are only added with a citation
        to the FL Studio online manual.
      </p>
    );
  }

  const row = (e: ShortcutEntry) => {
    const learned = store?.has(e.id) ?? false;
    return (
      <tr key={e.id} class={learned ? 'sc-learned' : undefined}>
        {learnMode && (
          <td>
            <input
              type="checkbox"
              aria-label={`Learned: ${e.action}`}
              checked={learned}
              onChange={() => store?.toggle(e.id)}
            />
          </td>
        )}
        <td>
          {e.mouse ? (
            <kbd>{e.mouse}</kbd>
          ) : (
            e.keys.map((k, i) => (
              <>
                {i > 0 && ' + '}
                <kbd>{k}</kbd>
              </>
            ))
          )}
        </td>
        <td>
          {e.action}
          {e.note && <small> ({e.note})</small>}
        </td>
        <td>{view === 'window' ? e.task : e.window}</td>
        <td>
          <a href={e.source}>manual</a>
        </td>
      </tr>
    );
  };

  return (
    <div class="sc-root">
      <div class="sc-interactive">
        <div class="sc-controls">
          <input
            type="search"
            placeholder="Search shortcuts"
            aria-label="Search shortcuts"
            value={query}
            onInput={(ev) => setQuery(ev.currentTarget.value)}
          />
          <select
            aria-label="Window"
            value={win}
            onChange={(ev) => setWin(ev.currentTarget.value)}
          >
            <option value="">All windows</option>
            {SHORTCUT_WINDOWS.map((w) => (
              <option key={w}>{w}</option>
            ))}
          </select>
          <select
            aria-label="Task"
            value={task}
            onChange={(ev) => setTask(ev.currentTarget.value)}
          >
            <option value="">All tasks</option>
            {SHORTCUT_TASKS.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setView(view === 'window' ? 'task' : 'window')}
          >
            Group by {view === 'window' ? 'task' : 'window'}
          </button>
          <label>
            <input
              type="checkbox"
              checked={learnMode}
              onChange={(ev) => setLearnMode(ev.currentTarget.checked)}
            />{' '}
            Learn mode
          </label>
          {learnMode && store && (
            <span>
              {store.count()} / {entries.length} learned
            </span>
          )}
          <button type="button" onClick={() => window.print()}>
            Print cards
          </button>
        </div>

        <div class="sc-keyboard" role="group" aria-label="Keyboard">
          {KEYBOARD_ROWS.flat().map((k) => (
            <button
              type="button"
              key={k}
              class="sc-key"
              disabled={!used.has(normalizeKey(k))}
              aria-pressed={key === k}
              onClick={() => setKey(key === k ? null : k)}
            >
              {k}
            </button>
          ))}
        </div>
        {key && (
          <p>
            Showing shortcuts that use <kbd>{key}</kbd>.{' '}
            <button type="button" onClick={() => setKey(null)}>
              Clear key
            </button>
          </p>
        )}

        {shown.length === 0 && <p role="status">No shortcuts match.</p>}
        {[...groups].map(([name, list]) => (
          <section class="sc-group" key={name}>
            <h3>{name}</h3>
            <table class="sc-table">
              <tbody>{list.map(row)}</tbody>
            </table>
          </section>
        ))}
      </div>

      <div class="sc-print" aria-hidden="true">
        {[...printGroups].map(([name, list]) => (
          <section class="print-window" key={name}>
            <h2>{name}</h2>
            <table>
              <tbody>
                {list.map((e) => (
                  <tr key={e.id}>
                    <td>{formatKeys(e)}</td>
                    <td>{e.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </div>
  );
}
