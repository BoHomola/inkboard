import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InkslateError, describeDoc, diffDocs, formatDiff, formatHistory, groupRevisions, renderSvg, summarizeOps, type AuthorKind, type OpInput, type RenderOptions } from '@inkslate/core';
import { renderPng } from './png.js';
import { Board, BoardDir, type StoredRevision } from './storage.js';

export interface ServeOptions {
  /** Directory with the board files. Default: $INKSLATE_DIR or ~/.inkslate/boards. */
  dir?: string;
  port?: number;
  /** Default 127.0.0.1. The server has no authentication: put it behind your app or a proxy before exposing it. */
  host?: string;
  /** Directory with the built web UI. Default: the one shipped with the package. */
  publicDir?: string | null;
  /** Value for Access-Control-Allow-Origin, when the UI is served from another origin. */
  cors?: string;
  /** How often to look for changes made by other processes (the CLI), in ms. Default 200. */
  pollMs?: number;
}

interface Live {
  board: Board;
  /** Inode of the file: tells when the board was deleted and made again under the same name. */
  ino: number;
  clients: Set<ServerResponse>;
  lastRev: number;
  idleSince: number;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
};

function inode(file: string): number {
  try {
    return fs.statSync(file).ino;
  } catch {
    return -1;
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, `request body too large (max ${Math.round(limit / 1048576)} MB)`));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBody(req, 40 * 1048576);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'request body must be a JSON object');
  }
}

const who = (b: Record<string, unknown>): { author: string; kind: AuthorKind } => ({
  author: typeof b.author === 'string' && b.author ? b.author : 'api',
  kind: b.kind === 'human' ? 'human' : 'agent',
});

/** Rendering options from URL query parameters (shared by the PNG and SVG endpoints). */
export function renderOptionsFromQuery(q: URLSearchParams): RenderOptions {
  const flag = (k: string) => q.has(k) && !['0', 'false', 'no'].includes(q.get(k)!);
  const numOf = (k: string): number | undefined => {
    if (!q.has(k)) return undefined;
    const n = Number(q.get(k));
    if (!Number.isFinite(n)) throw new HttpError(400, `${k} must be a number`);
    return n;
  };
  const o: RenderOptions = { ids: flag('ids'), grid: flag('grid') };
  if (q.get('theme') === 'dark' || flag('dark')) o.theme = 'dark';
  const scale = numOf('scale');
  if (scale != null) o.scale = Math.min(8, Math.max(0.1, scale));
  const padding = numOf('padding');
  if (padding != null) o.padding = Math.min(2000, Math.max(0, padding));
  if (q.get('only')) o.only = q.get('only')!.split(',').filter(Boolean);
  if (flag('transparent')) o.background = false;
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map(numOf);
  if (x != null && y != null && w != null && h != null && w > 0 && h > 0) {
    const lim = (v: number, max: number) => Math.min(max, Math.max(-max, v));
    o.bounds = { x: lim(x, 1e7), y: lim(y, 1e7), w: Math.min(w, 100000), h: Math.min(h, 100000) };
  }
  return o;
}

export interface InkslateServer {
  server: http.Server;
  boards: BoardDir;
  /** The request handler, for mounting in another Node HTTP server. */
  handler: (req: IncomingMessage, res: ServerResponse) => void;
  listen(): Promise<{ port: number; host: string }>;
  close(): Promise<void>;
}

/** The HTTP + live-sync server: REST API under /api, server-sent events per board, and the web UI. */
export function createServer(opts: ServeOptions = {}): InkslateServer {
  const boards = new BoardDir(opts.dir);
  const live = new Map<string, Live>();
  const here = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = opts.publicDir === null ? null : opts.publicDir ?? [path.join(here, '../public'), path.join(here, '../../public')].find((d) => fs.existsSync(d)) ?? null;

  function entry(id: string): Live {
    let e = live.get(id);
    if (e && inode(e.board.path) !== e.ino) {
      drop(id);
      e = undefined;
    }
    if (!e) {
      if (!boards.exists(id)) throw new HttpError(404, `no board named "${id}"`);
      const board = boards.open(id);
      e = { board, ino: inode(board.path), clients: new Set(), lastRev: board.rev, idleSince: Date.now() };
      live.set(id, e);
    }
    e.idleSince = Date.now();
    return e;
  }
  function drop(id: string): void {
    const e = live.get(id);
    if (!e) return;
    for (const c of e.clients) c.end();
    e.board.close();
    live.delete(id);
  }

  const send = (res: ServerResponse, event: string, data: unknown): void => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const hello = (e: Live, res: ServerResponse): void => {
    const h = e.board.head();
    send(res, 'hello', { rev: h.rev, doc: h.doc, title: e.board.title });
  };
  const commitEvent = (r: StoredRevision) => ({ rev: r.rev, author: r.author, kind: r.kind, ts: r.ts, message: r.message, summary: r.summary, ops: r.ops, commitId: r.commitId });

  /** Send every revision the clients have not seen yet (made here or by another process). */
  function pump(e: Live): void {
    let rev: number;
    try {
      rev = e.board.rev;
    } catch {
      return;
    }
    if (rev === e.lastRev) return;
    if (rev < e.lastRev) {
      for (const c of e.clients) hello(e, c);
    } else if (e.clients.size) {
      for (const r of e.board.revisions({ after: e.lastRev })) for (const c of e.clients) send(c, 'commit', commitEvent(r));
    }
    e.lastRev = rev;
  }

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [id, e] of live) {
      if (inode(e.board.path) !== e.ino) {
        // Gone or replaced: clients reconnect and load whatever is there now.
        drop(id);
        continue;
      }
      if (e.clients.size) {
        e.idleSince = now;
        pump(e);
      } else if (now - e.idleSince > 30_000) drop(id);
    }
  }, opts.pollMs ?? 200);
  timer.unref();
  const heartbeat = setInterval(() => {
    for (const e of live.values()) for (const c of e.clients) c.write(': ping\n\n');
  }, 20_000);
  heartbeat.unref();

  function json(res: ServerResponse, status: number, body: unknown): void {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(data);
  }
  function text(res: ServerResponse, body: string): void {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body + '\n');
  }

  function docFor(e: Live, q: URLSearchParams) {
    const head = e.board.head();
    if (!q.has('rev')) return head;
    const rev = Number(q.get('rev'));
    return { rev, doc: e.board.docAt(rev) };
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    const method = req.method ?? 'GET';
    const q = url.searchParams;
    if (parts[0] !== 'boards') throw new HttpError(404, 'unknown endpoint');

    if (parts.length === 1) {
      if (method === 'GET') return json(res, 200, { boards: boards.list().map(({ path: _p, ...b }) => b) });
      if (method === 'POST') {
        const body = await readJson(req);
        const id = typeof body.id === 'string' && body.id ? body.id : undefined;
        if (id && boards.exists(id)) {
          if (!body.ifMissing) throw new HttpError(409, `a board named "${id}" already exists`);
          const e = entry(id);
          return json(res, 200, { id, title: e.board.title, rev: e.board.rev, created: false });
        }
        const b = boards.create(id, typeof body.title === 'string' ? body.title : undefined);
        const out = { id: b.id, title: b.title, rev: 0, created: true };
        b.close();
        return json(res, 201, out);
      }
      throw new HttpError(405, 'use GET or POST');
    }

    const id = parts[1];
    const action = parts[2] ?? '';
    if (!action && method === 'DELETE') {
      if (!boards.exists(id)) throw new HttpError(404, `no board named "${id}"`);
      drop(id);
      boards.remove(id);
      return json(res, 200, { deleted: id });
    }
    const e = entry(id);
    const board = e.board;

    if (!action && method === 'GET') {
      const h = board.head();
      return json(res, 200, { id, title: board.title, rev: h.rev, doc: h.doc });
    }
    if (!action && (method === 'PATCH' || method === 'PUT')) {
      const body = await readJson(req);
      if (typeof body.title === 'string') board.setTitle(body.title);
      return json(res, 200, { id, title: board.title });
    }

    if (action === 'events' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write('retry: 1500\n\n');
      pump(e);
      hello(e, res);
      e.clients.add(res);
      req.on('close', () => e.clients.delete(res));
      return;
    }

    if (action === 'commit' && method === 'POST') {
      const body = await readJson(req);
      if (!Array.isArray(body.ops)) throw new HttpError(400, 'commit needs "ops": a list of {op: "create"|"update"|"delete", …}');
      const r = board.commit(body.ops as OpInput[], { ...who(body), message: typeof body.message === 'string' ? body.message : '', lenient: body.lenient === true, commitId: typeof body.commitId === 'string' ? body.commitId.slice(0, 80) : undefined });
      pump(e);
      return json(res, 200, { rev: r.rev, head: r.head, applied: r.applied, summary: r.summary });
    }
    if ((action === 'restore' || action === 'undo' || action === 'redo') && method === 'POST') {
      const body = await readJson(req);
      const by = { ...who(body), message: typeof body.message === 'string' ? body.message : '' };
      if (action === 'restore' && !Number.isInteger(body.rev)) throw new HttpError(400, 'restore needs "rev": a revision number');
      const r = action === 'restore' ? board.restore(Number(body.rev), by) : action === 'undo' ? board.undo(by) : board.redo(by);
      pump(e);
      return json(res, 200, { rev: r.rev, head: r.head, summary: r.summary });
    }

    if (action === 'doc' && method === 'GET') return json(res, 200, docFor(e, q));
    if (action === 'describe' && method === 'GET') {
      const d = docFor(e, q);
      return text(res, describeDoc(d.doc, { title: board.title, rev: d.rev }));
    }
    if (action === 'history' && method === 'GET') {
      const limit = Math.min(5000, Math.max(1, Number(q.get('limit')) || 200));
      const revs = board.revisions({ limit });
      const groups = q.has('all') ? groupRevisions(revs, -1) : groupRevisions(revs);
      if (q.get('format') === 'text') return text(res, formatHistory(groups));
      return json(res, 200, { head: board.rev, groups });
    }
    if (action === 'revisions' && method === 'GET') {
      if (parts[3]) return json(res, 200, board.revision(Number(parts[3])));
      return json(res, 200, { revisions: board.revisions({ after: Number(q.get('after')) || 0, limit: Math.min(1000, Number(q.get('limit')) || 100) }) });
    }
    if (action === 'diff' && method === 'GET') {
      const from = Number(q.get('from'));
      const to = q.has('to') ? Number(q.get('to')) : board.rev;
      const a = board.docAt(from);
      const b = board.docAt(to);
      const ops = diffDocs(a, b);
      return json(res, 200, { from, to, summary: summarizeOps(ops, diffDocs(b, a)), text: formatDiff(a, b), ops });
    }
    if ((action === 'render.png' || action === 'render.svg') && method === 'GET') {
      const d = docFor(e, q);
      const ro = { ...renderOptionsFromQuery(q), resolveAsset: board.resolveAsset };
      if (action === 'render.svg') {
        const r = renderSvg(d.doc, ro);
        res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'" });
        return void res.end(r.svg);
      }
      const r = renderPng(d.doc, ro);
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-inkslate-rev': String(d.rev), 'x-inkslate-bounds': JSON.stringify(r.bounds) });
      return void res.end(r.png);
    }
    if (action === 'assets') {
      if (method === 'POST' && !parts[3]) {
        const a = board.putAsset(await readBody(req, 21 * 1048576));
        return json(res, 201, { id: a.id, src: a.src, mime: a.mime, w: a.w, h: a.h });
      }
      if (method === 'GET' && parts[3]) {
        const a = board.getAsset(parts[3]);
        if (!a) throw new HttpError(404, 'no such image');
        res.writeHead(200, {
          'content-type': a.mime, 'content-length': a.data.length, 'cache-control': 'public, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        });
        return void res.end(a.data);
      }
    }
    throw new HttpError(404, `unknown endpoint ${method} ${url.pathname}`);
  }

  function serveStatic(res: ServerResponse, pathname: string): void {
    if (!publicDir) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return void res.end('inkslate server is running (the web UI is not built). API: /api/boards\n');
    }
    let file = path.join(publicDir, path.normalize(decodeURIComponent(pathname)).replace(/^([/\\]|\.\.)+/, ''));
    if (!file.startsWith(publicDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(publicDir, 'index.html');
    const ext = path.extname(file);
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
    fs.createReadStream(file).pipe(res);
  }

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    try {
      route(req, res);
    } catch (err) {
      fail(res, err);
    }
  };
  const fail = (res: ServerResponse, err: unknown): void => {
    const status = err instanceof HttpError ? err.status : err instanceof InkslateError ? (/^no (board|revision)/.test(err.message) ? 404 : 400) : err instanceof URIError ? 400 : 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return void res.end();
    json(res, status, { error: status === 500 ? 'internal error' : err instanceof URIError ? 'malformed URL' : (err as Error).message });
  };
  const route = (req: IncomingMessage, res: ServerResponse): void => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (opts.cors) {
      res.setHeader('access-control-allow-origin', opts.cors);
      res.setHeader('access-control-allow-headers', 'content-type, authorization');
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return void res.end();
      }
    }
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/api') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        return void res.end();
      }
      return serveStatic(res, url.pathname);
    }
    api(req, res, url).catch((err: unknown) => fail(res, err));
  };

  const server = http.createServer(handler);
  return {
    server,
    boards,
    handler,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(opts.port ?? 4517, opts.host ?? '127.0.0.1', () => {
          const a = server.address();
          resolve({ port: typeof a === 'object' && a ? a.port : opts.port ?? 4517, host: opts.host ?? '127.0.0.1' });
        });
      }),
    close: () =>
      new Promise((resolve) => {
        clearInterval(timer);
        clearInterval(heartbeat);
        for (const id of [...live.keys()]) drop(id);
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
