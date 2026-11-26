import { BoardStore, connectBoard, type BoardConnection } from '@inkboard/core';
import { Inkboard, type InkboardHandle } from '@inkboard/react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react';

interface BoardInfo {
  id: string;
  title: string;
  rev: number;
  shapes: number;
  updated: string | null;
}

const mem: Record<string, string> = {};
const recall = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return mem[k] ?? null;
  }
};
const remember = (k: string, v: string): void => {
  mem[k] = v;
  try {
    localStorage.setItem(k, v);
  } catch { /* storage unavailable */ }
};

function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

function useTheme(): 'light' | 'dark' {
  const q = useMemo(() => new URLSearchParams(location.search), []);
  const forced = q.get('theme');
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setDark(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  const theme = forced === 'dark' || forced === 'light' ? forced : dark ? 'dark' : 'light';
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return theme;
}

const ago = (ts: string | null): string => {
  if (!ts) return 'empty';
  const s = Math.max(0, (Date.now() - Date.parse(ts)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

const Logo = (): ReactElement => (
  <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="8" fill="#2f6fed" />
    <path d="M8 22c4-9 6 3 9-5s4-6 7-7" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
  </svg>
);

function BoardList(): ReactElement {
  const [boards, setBoards] = useState<BoardInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const load = useCallback(() => {
    fetch('api/boards')
      .then(async (r) => {
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        setBoards(((await r.json()) as { boards: BoardInfo[] }).boards);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    const title = name.trim();
    const id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    try {
      const r = await fetch('api/boards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(id ? { id, title, ifMissing: true } : {}) });
      const j = (await r.json()) as { id?: string; error?: string };
      if (!r.ok || !j.id) throw new Error(j.error ?? `${r.status}`);
      location.hash = `#/b/${encodeURIComponent(j.id)}`;
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const remove = async (b: BoardInfo) => {
    if (!confirm(`Delete board "${b.title}" and its whole history?`)) return;
    await fetch(`api/boards/${encodeURIComponent(b.id)}`, { method: 'DELETE' });
    load();
  };
  return (
    <div className="app-list">
      <header>
        <Logo />
        <h1>Inkboard</h1>
      </header>
      <form onSubmit={create} className="app-new">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name a new board…" aria-label="New board name" maxLength={60} />
        <button type="submit">Create board</button>
      </form>
      {error && <p className="app-error">Could not reach the server: {error}</p>}
      {boards && !boards.length && <p className="app-hint">No boards yet. Create one above, or let an agent do it: <code>inkboard new my-board</code></p>}
      <ul>
        {boards?.map((b) => (
          <li key={b.id}>
            <a href={`#/b/${encodeURIComponent(b.id)}`}>
              <img src={`api/boards/${encodeURIComponent(b.id)}/render.png?rev=${b.rev}`} alt="" loading="lazy" />
              <span className="app-card-text">
                <b>{b.title || b.id}</b>
                <small>
                  {b.shapes} shape{b.shapes === 1 ? '' : 's'} · rev {b.rev} · {ago(b.updated)}
                </small>
              </span>
            </a>
            <button type="button" className="app-delete" title="Delete board" aria-label={`Delete ${b.title}`} onClick={() => remove(b)}>
              ×
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BoardView({ id, theme }: { id: string; theme: 'light' | 'dark' }): ReactElement {
  const [author, setAuthor] = useState(() => new URLSearchParams(location.search).get('author') ?? recall('inkboard-author') ?? '');
  const [draft, setDraft] = useState('');
  const [conn, setConn] = useState<BoardConnection | null>(null);
  const [title, setTitle] = useState(id);
  const handle = useRef<InkboardHandle>(null);
  const local = id === 'local';
  const localStore = useMemo(() => new BoardStore(), []);
  useEffect(() => {
    if (local || !author) return;
    const c = connectBoard({ url: '.', board: id, author, kind: 'human' });
    setConn(c);
    c.ready.then(() => setTitle(c.title || id)).catch(() => {});
    return () => {
      c.close();
      setConn(null);
    };
  }, [id, author, local]);
  // Changes still on their way to the server would be lost by leaving now.
  useEffect(() => {
    if (!conn) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (conn.store.pendingCount > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [conn]);
  useEffect(() => {
    document.title = `${title} · Inkboard`;
    (window as unknown as Record<string, unknown>).__inkboard = { get store() { return conn?.store ?? localStore; }, connection: conn, handle };
  }, [title, conn, localStore]);

  if (!local && !author) {
    return (
      <div className="app-name">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const n = draft.trim() || 'guest';
            remember('inkboard-author', n);
            setAuthor(n);
          }}
        >
          <Logo />
          <h2>What should we call you?</h2>
          <p>Your name is shown next to your changes in the board history.</p>
          <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Your name" maxLength={40} />
          <button type="submit">Open board</button>
        </form>
      </div>
    );
  }
  return (
    <div className="app-board">
      <header>
        <a href="#/" className="app-back" title="All boards" aria-label="All boards">
          <Logo />
        </a>
        <b className="app-title">{local ? 'Local scratch board' : title}</b>
        {!local && (
          <button
            type="button"
            className="app-author"
            title="Change your name"
            onClick={() => {
              const n = prompt('Your name', author)?.trim();
              if (n) {
                remember('inkboard-author', n);
                setAuthor(n);
              }
            }}
          >
            {author}
          </button>
        )}
      </header>
      <main>{local ? <Inkboard ref={handle} store={localStore} theme={theme} autoFocus /> : conn ? <Inkboard ref={handle} connection={conn} theme={theme} autoFocus /> : null}</main>
    </div>
  );
}

export function App(): ReactElement {
  const hash = useHash();
  const theme = useTheme();
  const m = /^#\/b\/([^/?]+)/.exec(hash);
  return m ? <BoardView key={m[1]} id={decodeURIComponent(m[1])} theme={theme} /> : <BoardList />;
}
