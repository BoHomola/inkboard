import type { RevisionGroup } from './describe.js';
import { BoardStore, type LocalCommit } from './store.js';
import type { AuthorKind, Doc, Op, Revision } from './types.js';

export interface ConnectOptions {
  /** Base URL of an inkslate server, e.g. `https://boards.example.com` or `/inkslate`. No trailing slash needed. */
  url: string;
  /** Board id. */
  board: string;
  /** Who is editing; recorded on every revision. */
  author?: string;
  kind?: AuthorKind;
  /** Create the board if it does not exist (default true). */
  create?: boolean;
  /** Called when the server rejects a change or the connection has a problem. */
  onError?: (message: string) => void;
  /** Use an existing store instead of a new one. */
  store?: BoardStore;
  /** Extra fetch options (headers, credentials) for hosts that put the server behind auth. */
  fetchInit?: RequestInit;
}

/** What the server tells about a stored image. */
export interface UploadedAsset {
  /** Use as an image shape's `src`. */
  src: string;
  w: number;
  h: number;
}

/** A board on a server, kept live in a BoardStore. */
export interface BoardConnection {
  store: BoardStore;
  board: string;
  title: string;
  /** Resolves once the board is loaded. */
  ready: Promise<void>;
  /** URL for an image `src` (`asset:<id>` becomes a server URL; others pass through). */
  assetUrl(src: string): string | null;
  uploadImage(file: Blob): Promise<UploadedAsset>;
  /** History, oldest first, with bursts of edits grouped. */
  history(limit?: number): Promise<{ head: number; groups: RevisionGroup[] }>;
  revision(rev: number): Promise<Revision>;
  /** The document as it was at a revision. */
  docAt(rev: number): Promise<Doc>;
  /** Bring the board back to a revision (as a new revision; nothing is lost). */
  restore(rev: number): Promise<void>;
  /** URL of a server-rendered PNG of the board. */
  pngUrl(opts?: { rev?: number; ids?: boolean; grid?: boolean; scale?: number }): string;
  close(): void;
}

/**
 * Connect a store to a board on an inkslate server: loads it, streams other people's changes in
 * (server-sent events) and sends local commits out (in order, retried while offline).
 */
export function connectBoard(opts: ConnectOptions): BoardConnection {
  const base = opts.url.replace(/\/+$/, '');
  const api = `${base}/api/boards/${encodeURIComponent(opts.board)}`;
  const store = opts.store ?? new BoardStore();
  const author = opts.author ?? 'someone';
  const kind = opts.kind ?? 'human';
  const init = opts.fetchInit ?? {};
  const queue: LocalCommit[] = [];
  let sending = false;
  let closed = false;
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  store.setStatus('connecting');

  async function call<T>(path: string, body?: unknown, method?: string): Promise<T> {
    const res = await fetch(api + path, {
      ...init,
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { ...(init.headers as Record<string, string> | undefined), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        msg = ((await res.json()) as { error?: string }).error ?? msg;
      } catch { /* not json */ }
      throw Object.assign(new Error(msg), { status: res.status });
    }
    return (await res.json()) as T;
  }

  async function flush(): Promise<void> {
    if (sending || closed) return;
    sending = true;
    while (queue.length && !closed) {
      const c = queue[0];
      try {
        const r = await call<{ rev: number | null }>('/commit', { ops: c.ops, message: c.message, author, kind, commitId: c.id, lenient: true });
        queue.shift();
        store.acknowledge(c.id, r.rev);
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status && status >= 400 && status < 500) {
          queue.shift();
          store.acknowledge(c.id, null);
          opts.onError?.(`Change rejected: ${(e as Error).message}`);
        } else {
          store.setStatus('offline');
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    }
    sending = false;
  }

  store.transport = (commit) => {
    queue.push(commit);
    void flush();
  };

  let resolveReady!: () => void;
  let rejectReady!: (e: Error) => void;
  const ready = new Promise<void>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  ready.catch(() => {});
  const conn: BoardConnection = {
    store,
    board: opts.board,
    title: opts.board,
    ready,
    assetUrl(src) {
      if (src.startsWith('asset:')) return `${api}/assets/${encodeURIComponent(src.slice(6))}`;
      return /^(data:image\/|https?:\/\/)/.test(src) ? src : null;
    },
    async uploadImage(file) {
      const res = await fetch(`${api}/assets`, { ...init, method: 'POST', headers: { ...(init.headers as Record<string, string> | undefined), 'content-type': file.type || 'application/octet-stream' }, body: file });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `upload failed (${res.status})`);
      return (await res.json()) as UploadedAsset;
    },
    history: (limit = 200) => call(`/history?limit=${limit}`),
    revision: (rev) => call(`/revisions/${rev}`),
    docAt: async (rev) => (await call<{ doc: Doc }>(`/doc?rev=${rev}`)).doc,
    restore: async (rev) => {
      await call('/restore', { rev, author, kind });
    },
    pngUrl(o = {}) {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(o)) if (v != null && v !== false) q.set(k, String(v === true ? 1 : v));
      const s = q.toString();
      return `${api}/render.png${s ? '?' + s : ''}`;
    },
    close() {
      closed = true;
      source?.close();
      if (retry) clearTimeout(retry);
      store.transport = null;
      store.setStatus('local');
    },
  };

  function listen(): void {
    if (closed) return;
    source = new EventSource(`${api}/events`, { withCredentials: init.credentials === 'include' });
    source.addEventListener('hello', (ev) => {
      const m = JSON.parse((ev as MessageEvent).data) as { rev: number; doc: Doc; title: string };
      conn.title = m.title;
      store.reset(m.doc, m.rev);
      store.setStatus('live');
      resolveReady();
      void flush();
    });
    source.addEventListener('commit', (ev) => {
      const m = JSON.parse((ev as MessageEvent).data) as { rev: number; ops: Op[]; commitId?: string };
      if (m.rev > store.rev + 1) {
        // Missed something: reload.
        source?.close();
        listen();
        return;
      }
      store.receive(m.rev, m.ops, m.commitId);
    });
    source.onerror = () => {
      store.setStatus('offline');
      if (source && source.readyState === 2 && !closed) {
        if (retry) clearTimeout(retry);
        retry = setTimeout(listen, 2000);
      }
    };
  }

  (async () => {
    try {
      if (opts.create !== false) {
        await fetch(`${base}/api/boards`, { ...init, method: 'POST', headers: { ...(init.headers as Record<string, string> | undefined), 'content-type': 'application/json' }, body: JSON.stringify({ id: opts.board, ifMissing: true }) });
      }
      listen();
    } catch (e) {
      opts.onError?.((e as Error).message);
      rejectReady(e as Error);
    }
  })();

  return conn;
}
