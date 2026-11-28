import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import './triage.css';
import {
  allItems,
  parseSourceLink,
  parseTricks,
  setStatus,
  type Status,
  type TrickItem,
} from './tricks-md';

export type SaveFn = (id: string, status: Status | null) => Promise<void>;
export type LoadFn = () => Promise<string>;

const STORAGE_KEY = 'fl-tricks-triage-v1';
const FILE_LABEL = 'docs/tricks-candidates.md';

// The endpoint only exists under `astro dev`. Guarding with import.meta.env.DEV lets the
// bundler drop the URL entirely from the production build.
const ENDPOINT: string | null = import.meta.env.DEV ? '/__triage/tricks' : null;

export const defaultSave: SaveFn = async (id, status) => {
  if (!ENDPOINT) throw new Error('no dev endpoint in this build');
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, status }),
  });
  const body = (await res.json()) as { ok?: boolean };
  if (!res.ok || body.ok !== true) throw new Error('save rejected');
};

export const defaultLoad: LoadFn = async () => {
  if (!ENDPOINT) throw new Error('no dev endpoint in this build');
  const res = await fetch(ENDPOINT, { cache: 'no-store' });
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !type.startsWith('text/markdown'))
    throw new Error('load rejected');
  return res.text();
};

type Overrides = Record<string, Status | null>;

function readOverrides(): Overrides {
  try {
    const v = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeOverrides(o: Overrides): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(o));
  } catch {
    /* storage unavailable: the copy/download buttons still work */
  }
}

function applyOverrides(md: string, o: Overrides): string {
  let out = md;
  for (const [id, status] of Object.entries(o)) {
    try {
      out = setStatus(out, id, status);
    } catch {
      /* id no longer exists */
    }
  }
  return out;
}

const LABEL: Record<Status, string> = {
  known: 'Known',
  new: 'New',
  skip: 'Skip',
};
const KEY_TO_STATUS: Record<string, Status> = {
  '1': 'known',
  k: 'known',
  '2': 'new',
  n: 'new',
  '3': 'skip',
  s: 'skip',
};

interface Props {
  /** Build-time contents of docs/tricks-candidates.md. */
  raw: string;
  save?: SaveFn;
  load?: LoadFn;
}

export default function TrickTriage({
  raw,
  save = defaultSave,
  load = defaultLoad,
}: Props) {
  const [md, setMd] = useState(raw);
  const [view, setView] = useState<'card' | 'list'>('card');
  const [category, setCategory] = useState('');
  const [onlyUntriaged, setOnlyUntriaged] = useState(false);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'unsaved'>(
    'idle',
  );
  const [focusNonce, setFocusNonce] = useState(0);
  const overrides = useRef<Overrides>({});
  const touched = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const parsed = useMemo(() => parseTricks(md), [md]);
  const items = useMemo(() => allItems(parsed), [parsed]);
  const categoryOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of parsed.categories)
      for (const i of c.items) m.set(i.id, c.category);
    return m;
  }, [parsed]);

  // Prefer the live file from the dev server; otherwise build-time text plus saved fallbacks.
  useEffect(() => {
    let alive = true;
    load().then(
      (text) => {
        if (alive && !touched.current) setMd(text);
      },
      () => {
        const o = readOverrides();
        overrides.current = o;
        if (alive && !touched.current) setMd(applyOverrides(raw, o));
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  const visible = useMemo(
    () =>
      items.filter(
        (i) =>
          (category === '' || categoryOf.get(i.id) === category) &&
          (!onlyUntriaged || i.status === null),
      ),
    [items, category, onlyUntriaged, categoryOf],
  );
  const index = Math.max(
    0,
    visible.findIndex((i) => i.id === currentId),
  );
  const current: TrickItem | undefined = visible[index];

  const counts = {
    known: items.filter((i) => i.status === 'known').length,
    new: items.filter((i) => i.status === 'new').length,
    skip: items.filter((i) => i.status === 'skip').length,
  };
  const done = counts.known + counts.new + counts.skip;

  function go(delta: number) {
    const next =
      visible[Math.min(Math.max(index + delta, 0), visible.length - 1)];
    if (next) setCurrentId(next.id);
  }

  function mark(status: Status | null) {
    if (!current) return;
    touched.current = true;
    const id = current.id;
    const after =
      visible[index + 1]?.id ??
      (onlyUntriaged ? visible[index - 1]?.id : undefined) ??
      id;
    const nextMd = setStatus(md, id, status);
    setMd(nextMd);
    if (status !== null) setCurrentId(after);
    save(id, status).then(
      () => setSaveState('saved'),
      () => {
        overrides.current = { ...overrides.current, [id]: status };
        writeOverrides(overrides.current);
        setSaveState('unsaved');
      },
    );
  }

  // Latest-handler ref so the single window listener never goes stale.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    if (view !== 'card' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k in KEY_TO_STATUS) mark(KEY_TO_STATUS[k]);
    else if (k === 'u') mark(null);
    else if (k === 'ArrowRight') go(1);
    else if (k === 'ArrowLeft') go(-1);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  useEffect(() => {
    if (focusNonce > 0) heading.current?.focus();
  }, [focusNonce]);

  function jump(id: string) {
    setCurrentId(id);
    setView('card');
    setFocusNonce((n) => n + 1);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      /* clipboard blocked: use Download instead */
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tricks-candidates.md';
    a.click();
    URL.revokeObjectURL(url);
  }

  const link = current ? parseSourceLink(current.source) : null;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;

  return (
    <div class="tt-root">
      <div class="tt-progress">
        <div
          class="tt-bar"
          role="progressbar"
          aria-label="Triage progress"
          aria-valuemin={0}
          aria-valuemax={items.length}
          aria-valuenow={done}
        >
          <div class="tt-bar-fill" style={{ width: `${pct}%` }} />
        </div>
        <p class="tt-counts">
          <strong>{`${done} / ${items.length} triaged`}</strong>
          <span class="tt-pill tt-known">{`Known ${counts.known}`}</span>
          <span class="tt-pill tt-new">{`New ${counts.new}`}</span>
          <span class="tt-pill tt-skip">{`Skip ${counts.skip}`}</span>
        </p>
      </div>

      <div class="tt-controls">
        <label>
          Category
          <select
            value={category}
            onChange={(e) => setCategory(e.currentTarget.value)}
          >
            <option value="">All categories</option>
            {parsed.categories.map((c) => (
              <option key={c.category} value={c.category}>
                {c.category}
              </option>
            ))}
          </select>
        </label>
        <label class="tt-check">
          <input
            type="checkbox"
            checked={onlyUntriaged}
            onChange={(e) => setOnlyUntriaged(e.currentTarget.checked)}
          />
          Show only untriaged
        </label>
        <div class="tt-toggle" role="group" aria-label="View">
          <button
            type="button"
            aria-pressed={view === 'card'}
            onClick={() => setView('card')}
          >
            Card view
          </button>
          <button
            type="button"
            aria-pressed={view === 'list'}
            onClick={() => setView('list')}
          >
            List view
          </button>
        </div>
      </div>

      <p class="tt-save" role="status" aria-live="polite">
        {saveState === 'saved' && `Saved to ${FILE_LABEL}`}
        {saveState === 'unsaved' && 'Not saved to file — dev server only'}
      </p>
      {saveState === 'unsaved' && (
        <div class="tt-export">
          <button type="button" onClick={copy}>
            Copy markdown
          </button>
          <button type="button" onClick={download}>
            Download tricks-candidates.md
          </button>
          <span>
            Marks are kept in this browser. Paste or save the markdown over{' '}
            <code>{FILE_LABEL}</code> to keep them.
          </span>
        </div>
      )}

      {visible.length === 0 && (
        <p class="tt-empty">Nothing to show with these filters.</p>
      )}

      {view === 'card' && current && (
        <article class="tt-card" aria-label="Trick card">
          <p class="tt-meta">
            {categoryOf.get(current.id)} ·{' '}
            <span>{`Card ${index + 1} of ${visible.length}`}</span>
            {current.status && (
              <span class={`tt-pill tt-${current.status}`}>
                {LABEL[current.status]}
              </span>
            )}
          </p>
          <h3 ref={heading} tabIndex={-1}>
            {current.name}
          </h3>
          <p class="tt-desc">{current.description}</p>
          <p class="tt-source">
            {link ? (
              <a href={link.url} target="_blank" rel="noopener noreferrer">
                {link.text} (opens in a new tab)
              </a>
            ) : (
              <span class="tt-flag">No source yet (TODO-source)</span>
            )}
          </p>
          <div class="tt-actions">
            {(['known', 'new', 'skip'] as const).map((s, i) => (
              <button
                key={s}
                type="button"
                class={`tt-big tt-${s}`}
                aria-pressed={current.status === s}
                onClick={() => mark(s)}
              >
                {LABEL[s]} <kbd>{i + 1}</kbd>
              </button>
            ))}
          </div>
          <div class="tt-nav">
            <button type="button" onClick={() => go(-1)} disabled={index === 0}>
              ← Previous
            </button>
            <button type="button" onClick={() => mark(null)}>
              Clear <kbd>U</kbd>
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              disabled={index >= visible.length - 1}
            >
              Next →
            </button>
          </div>
          <p class="tt-keys">
            Keys: 1 or K = Known, 2 or N = New, 3 or S = Skip, ← → move, U
            clears.
          </p>
        </article>
      )}

      {view === 'list' && visible.length > 0 && (
        <div class="tt-table-wrap">
          <table class="tt-table">
            <thead>
              <tr>
                <th scope="col">Trick</th>
                <th scope="col">Category</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((i) => (
                <tr key={i.id}>
                  <td>
                    <button
                      type="button"
                      class="tt-link"
                      aria-label={`Open ${i.name}`}
                      onClick={() => jump(i.id)}
                    >
                      {i.name}
                    </button>
                    {i.todoSource && (
                      <span class="tt-flag" title="No source yet">
                        {' '}
                        no source
                      </span>
                    )}
                  </td>
                  <td>{categoryOf.get(i.id)}</td>
                  <td>
                    <span class={`tt-pill ${i.status ? `tt-${i.status}` : ''}`}>
                      {i.status ?? 'untriaged'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
