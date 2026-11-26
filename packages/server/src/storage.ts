import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync as Database, StatementSync } from 'node:sqlite';
import {
  InkboardError, applyOps, defaultNextId, diffDocs, emptyDoc, summarizeOps,
  type AuthorKind, type Doc, type Op, type OpInput, type Revision, type ShapeType,
} from '@inkboard/core';
import { probeImage } from './images.js';

// Loaded through require: bundlers and test runners strip the "node:" prefix from imports, and
// this module only exists with it.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

const SNAPSHOT_EVERY = 25;
const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const BOARD_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const BOARD_EXT = '.inkboard';

export interface Author {
  author: string;
  kind: AuthorKind;
}

export interface CommitOptions extends Author {
  /** Why; shown in the history. */
  message?: string;
  /** Skip ops that cannot apply instead of failing (what live clients want). */
  lenient?: boolean;
  /** Client commit id: makes retries idempotent and lets clients recognise their own commits. */
  commitId?: string;
  meta?: Revision['meta'];
}

export interface CommitResult {
  /** The new revision number, or null when nothing changed. */
  rev: number | null;
  /** Head revision after the call. */
  head: number;
  applied: Op[];
  summary: string;
  doc: Doc;
}

export interface BoardInfo {
  id: string;
  title: string;
  rev: number;
  shapes: number;
  /** ISO time of the last change. */
  updated: string;
  path: string;
}

export interface StoredRevision extends Revision {
  commitId?: string;
}

const cleanAuthor = (a: Author): Author => ({
  author: String(a.author || 'unknown').replace(/[\u0000-\u001f]/g, '').slice(0, 60) || 'unknown',
  kind: a.kind === 'human' ? 'human' : 'agent',
});

/**
 * One board = one SQLite file. It holds the current document, every revision (ops + their inverse),
 * periodic snapshots (so any revision can be rebuilt quickly) and the images used on the board.
 * Safe to open from several processes at once (the CLI and the server): every change is one transaction.
 */
export class Board {
  readonly id: string;
  readonly path: string;
  private db: Database;
  private stmts = new Map<string, StatementSync>();
  private cache: { rev: number; doc: Doc } | null = null;

  private constructor(file: string, db: Database) {
    this.path = file;
    this.id = path.basename(file, BOARD_EXT);
    this.db = db;
  }

  /** Open a board file; `create` makes it if missing. */
  static open(file: string, opts: { create?: boolean; title?: string } = {}): Board {
    const exists = fs.existsSync(file);
    if (!exists && !opts.create) throw new InkboardError(`no board at ${file}`);
    if (!exists) fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    const board = new Board(file, db);
    if (!exists) {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS head (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, doc TEXT NOT NULL, updated TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS revisions (
          rev INTEGER PRIMARY KEY, author TEXT NOT NULL, kind TEXT NOT NULL, ts TEXT NOT NULL,
          message TEXT NOT NULL, summary TEXT NOT NULL, ops TEXT NOT NULL, inverse TEXT NOT NULL,
          meta TEXT, cid TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS snapshots (rev INTEGER PRIMARY KEY, doc TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, mime TEXT NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL, data BLOB NOT NULL, created TEXT NOT NULL);
        INSERT OR IGNORE INTO head (id, rev, doc, updated) VALUES (1, 0, '{"shapes":{}}', '${new Date().toISOString()}');
        INSERT OR IGNORE INTO meta (key, value) VALUES ('format', '1');
        COMMIT;`);
      board.setMeta('title', opts.title?.trim() || board.id);
      board.setMeta('created', new Date().toISOString());
    } else {
      try {
        db.prepare('SELECT rev FROM head WHERE id = 1').get();
      } catch {
        db.close();
        throw new InkboardError(`${file} is not an inkboard file`);
      }
    }
    return board;
  }

  close(): void {
    this.stmts.clear();
    try {
      this.db.close();
    } catch { /* already closed */ }
  }

  private q(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) this.stmts.set(sql, (s = this.db.prepare(sql)));
    return s;
  }
  private depth = 0;
  private tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      this.cache = null;
      throw e;
    } finally {
      this.depth--;
    }
  }
  private getMeta(key: string): string | null {
    return (this.q('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }
  private setMeta(key: string, value: string): void {
    this.q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  get title(): string {
    return this.getMeta('title') ?? this.id;
  }
  setTitle(title: string): void {
    this.setMeta('title', title.trim().slice(0, 120) || this.id);
  }

  /** Head revision number. Cheap; also notices changes made by other processes. */
  get rev(): number {
    return (this.q('SELECT rev FROM head WHERE id = 1').get() as { rev: number }).rev;
  }

  /** The current document. */
  head(): { rev: number; doc: Doc } {
    const rev = this.rev;
    if (this.cache?.rev === rev) return this.cache;
    const row = this.q('SELECT rev, doc FROM head WHERE id = 1').get() as { rev: number; doc: string };
    return (this.cache = { rev: row.rev, doc: JSON.parse(row.doc) as Doc });
  }

  info(): BoardInfo {
    const row = this.q('SELECT rev, updated FROM head WHERE id = 1').get() as { rev: number; updated: string };
    return { id: this.id, title: this.title, rev: row.rev, shapes: Object.keys(this.head().doc.shapes).length, updated: row.updated, path: this.path };
  }

  private nextId = (type: ShapeType, doc: Doc): string => {
    // Ids are never reused, even after a shape is deleted: history stays unambiguous.
    const seq = Number(this.getMeta(`seq:${type}`) ?? 0);
    const n = Math.max(seq + 1, Number(defaultNextId(type, doc).slice(type.length)));
    this.setMeta(`seq:${type}`, String(n));
    return `${type}${n}`;
  };

  /**
   * Apply ops as one new revision. Pass a function to compute the ops from the current document
   * inside the write lock: use it whenever the ops depend on what is on the board (a relative
   * move, a placement), so that two writers at once cannot lose each other's change.
   */
  commit(input: readonly OpInput[] | ((head: { rev: number; doc: Doc }) => readonly OpInput[]), opts: CommitOptions): CommitResult {
    const by = cleanAuthor(opts);
    return this.tx(() => {
      const ops = typeof input === 'function' ? input(this.head()) : input;
      if (opts.commitId) {
        const dup = this.q('SELECT rev, ops, summary FROM revisions WHERE cid = ?').get(opts.commitId) as { rev: number; ops: string; summary: string } | undefined;
        if (dup) {
          const h = this.head();
          return { rev: dup.rev, head: h.rev, applied: JSON.parse(dup.ops) as Op[], summary: dup.summary, doc: h.doc };
        }
      }
      const head = this.head();
      const res = applyOps(head.doc, ops, { lenient: opts.lenient, nextId: this.nextId });
      if (!res.applied.length) return { rev: null, head: head.rev, applied: [], summary: 'no change', doc: head.doc };
      // Remember explicit ids like "rect7" so generated ids never collide with them later.
      for (const op of res.applied) {
        if (op.op !== 'create') continue;
        const m = new RegExp(`^${op.shape.type}(\\d+)$`).exec(op.shape.id);
        if (m && Number(m[1]) > Number(this.getMeta(`seq:${op.shape.type}`) ?? 0)) this.setMeta(`seq:${op.shape.type}`, m[1]);
      }
      const rev = head.rev + 1;
      const ts = new Date().toISOString();
      const summary = summarizeOps(res.applied, res.inverse);
      this.q('INSERT INTO revisions (rev, author, kind, ts, message, summary, ops, inverse, meta, cid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        rev, by.author, by.kind, ts, (opts.message ?? '').slice(0, 2000), summary,
        JSON.stringify(res.applied), JSON.stringify(res.inverse), opts.meta ? JSON.stringify(opts.meta) : null, opts.commitId ?? null,
      );
      const json = JSON.stringify(res.doc);
      this.q('UPDATE head SET rev = ?, doc = ?, updated = ? WHERE id = 1').run(rev, json, ts);
      if (rev % SNAPSHOT_EVERY === 0) this.q('INSERT OR REPLACE INTO snapshots (rev, doc) VALUES (?, ?)').run(rev, json);
      this.cache = { rev, doc: res.doc };
      return { rev, head: rev, applied: res.applied, summary, doc: res.doc };
    });
  }

  private toRevision(r: Record<string, unknown>): StoredRevision {
    return {
      rev: r.rev as number,
      author: r.author as string,
      kind: r.kind as AuthorKind,
      ts: r.ts as string,
      message: r.message as string,
      summary: r.summary as string,
      ops: JSON.parse(r.ops as string) as Op[],
      inverse: JSON.parse(r.inverse as string) as Op[],
      ...(r.meta ? { meta: JSON.parse(r.meta as string) as Revision['meta'] } : {}),
      ...(r.cid ? { commitId: r.cid as string } : {}),
    };
  }

  /** Revisions, oldest first. `after`: only newer than this revision. `limit`: the newest n. */
  revisions(opts: { after?: number; limit?: number } = {}): StoredRevision[] {
    const rows = this.q('SELECT * FROM (SELECT * FROM revisions WHERE rev > ? ORDER BY rev DESC LIMIT ?) ORDER BY rev ASC').all(opts.after ?? 0, opts.limit ?? 100000) as Record<string, unknown>[];
    return rows.map((r) => this.toRevision(r));
  }

  revision(rev: number): StoredRevision {
    const r = this.q('SELECT * FROM revisions WHERE rev = ?').get(rev) as Record<string, unknown> | undefined;
    if (!r) throw new InkboardError(`no revision ${rev}; this board has revisions 1…${this.rev}`);
    return this.toRevision(r);
  }

  /** The document as it was after revision `rev` (0 = the empty board). */
  docAt(rev: number): Doc {
    const head = this.head();
    if (!Number.isInteger(rev) || rev < 0 || rev > head.rev) throw new InkboardError(`no revision ${rev}; this board has revisions 0 (empty)…${head.rev}`);
    if (rev === head.rev) return head.doc;
    const snap = this.q('SELECT rev, doc FROM snapshots WHERE rev <= ? ORDER BY rev DESC LIMIT 1').get(rev) as { rev: number; doc: string } | undefined;
    let doc: Doc = snap ? (JSON.parse(snap.doc) as Doc) : emptyDoc();
    const rows = this.q('SELECT ops FROM revisions WHERE rev > ? AND rev <= ? ORDER BY rev ASC').all(snap?.rev ?? 0, rev) as { ops: string }[];
    for (const r of rows) doc = applyOps(doc, JSON.parse(r.ops) as Op[], { lenient: true }).doc;
    return doc;
  }

  /** Bring the board back to how it was at `rev`, as a new revision. Nothing is ever lost. */
  restore(rev: number, opts: CommitOptions): CommitResult {
    return this.tx(() => {
      const ops = diffDocs(this.head().doc, this.docAt(rev));
      return this.commit(ops, { ...opts, message: opts.message || `restore rev ${rev}`, meta: { ...opts.meta, restoreOf: rev } });
    });
  }

  /** The revision whose state `rev` stands for: follows undo/redo revisions back to a real one. */
  private canonical(rev: number): number {
    for (let i = 0; i < 100000 && rev > 0; i++) {
      const row = this.q('SELECT meta FROM revisions WHERE rev = ?').get(rev) as { meta: string | null } | undefined;
      const undo = row?.meta ? (JSON.parse(row.meta) as Revision['meta'])?.undo : undefined;
      if (!undo) return rev;
      rev = undo.ptr;
    }
    return rev;
  }

  /** Step the board back one change (whoever made it). Recorded as a new revision. */
  undo(opts: Author & { message?: string }): CommitResult & { to: number } {
    return this.tx(() => {
      const head = this.head();
      let cur = this.canonical(head.rev);
      const redo = [...((head.rev > 0 ? this.revision(head.rev).meta : undefined)?.undo?.redo ?? [])];
      // Revisions that left the board looking the same (a change and its opposite) are stepped over.
      for (;;) {
        if (cur <= 0) throw new InkboardError('nothing to undo: the board is at its first state');
        const target = this.canonical(cur - 1);
        redo.push(cur);
        const ops = diffDocs(head.doc, this.docAt(target));
        if (ops.length) {
          const res = this.commit(ops, { ...opts, message: opts.message || `undo rev ${cur}`, meta: { undo: { ptr: target, redo } } });
          if (res.rev != null) return { ...res, to: target };
        }
        cur = target;
      }
    });
  }

  /** Step forward again after undo. Only possible until someone makes a new change. */
  redo(opts: Author & { message?: string }): CommitResult & { to: number } {
    return this.tx(() => {
      const head = this.head();
      const undo = head.rev > 0 ? this.revision(head.rev).meta?.undo : undefined;
      const redo = [...(undo?.redo ?? [])];
      for (;;) {
        const target = redo.pop();
        if (target === undefined) throw new InkboardError('nothing to redo: redo only works right after undo');
        const ops = diffDocs(head.doc, this.docAt(target));
        if (!ops.length) continue;
        const res = this.commit(ops, { ...opts, message: opts.message || `redo rev ${target}`, meta: { undo: { ptr: target, redo } } });
        if (res.rev != null) return { ...res, to: target };
      }
    });
  }

  /** Store an image in the board file. Returns the `src` for an image shape and the pixel size. */
  putAsset(data: Buffer): { id: string; src: string; mime: string; w: number; h: number } {
    if (data.length > MAX_ASSET_BYTES) throw new InkboardError(`image is too large (${(data.length / 1048576).toFixed(1)} MB; max ${MAX_ASSET_BYTES / 1048576} MB)`);
    const probe = probeImage(data);
    if (!probe) throw new InkboardError('not a supported image (PNG, JPEG, GIF, WebP or SVG)');
    const id = createHash('sha256').update(data).digest('hex').slice(0, 16);
    this.q('INSERT OR IGNORE INTO assets (id, mime, w, h, data, created) VALUES (?, ?, ?, ?, ?, ?)').run(id, probe.mime, probe.w, probe.h, data, new Date().toISOString());
    return { id, src: `asset:${id}`, ...probe };
  }

  getAsset(id: string): { mime: string; w: number; h: number; data: Buffer } | null {
    const r = this.q('SELECT mime, w, h, data FROM assets WHERE id = ?').get(id) as { mime: string; w: number; h: number; data: Uint8Array } | undefined;
    return r ? { mime: r.mime, w: r.w, h: r.h, data: Buffer.from(r.data) } : null;
  }

  /** Turns `asset:<id>` into a data URL (for headless rendering); other sources pass through unchanged, except remote URLs. */
  resolveAsset = (src: string): string | null => {
    if (src.startsWith('data:image/')) return src;
    if (!src.startsWith('asset:')) return null;
    const a = this.getAsset(src.slice(6));
    // resvg cannot decode WebP: show the placeholder (with the alt text) rather than a blank area.
    return a && a.mime !== 'image/webp' ? `data:${a.mime};base64,${a.data.toString('base64')}` : null;
  };
}

/** A directory of boards. */
export class BoardDir {
  readonly dir: string;
  constructor(dir?: string) {
    this.dir = path.resolve(dir || process.env.INKBOARD_DIR || path.join(os.homedir(), '.inkboard', 'boards'));
  }

  static checkId(id: string): string {
    if (!BOARD_ID.test(id)) throw new InkboardError(`invalid board name ${JSON.stringify(id)}: use lowercase letters, digits, "-" and "_" (max 64)`);
    return id;
  }
  file(id: string): string {
    return path.join(this.dir, BoardDir.checkId(id) + BOARD_EXT);
  }
  exists(id: string): boolean {
    return BOARD_ID.test(id) && fs.existsSync(this.file(id));
  }
  ids(): string[] {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter((f) => f.endsWith(BOARD_EXT) && BOARD_ID.test(f.slice(0, -BOARD_EXT.length))).map((f) => f.slice(0, -BOARD_EXT.length)).sort();
  }
  list(): BoardInfo[] {
    const out: BoardInfo[] = [];
    for (const id of this.ids()) {
      try {
        const b = Board.open(this.file(id));
        out.push(b.info());
        b.close();
      } catch { /* not a board */ }
    }
    return out.sort((a, b) => (a.updated < b.updated ? 1 : -1));
  }
  open(id: string): Board {
    if (!this.exists(id)) {
      const ids = this.ids();
      throw new InkboardError(`no board named "${id}" in ${this.dir}. ${ids.length ? `Boards: ${ids.join(', ')}` : 'There are no boards yet'}. Create one with: inkboard new ${BOARD_ID.test(id) ? id : '<name>'}`);
    }
    return Board.open(this.file(id));
  }
  create(id?: string, title?: string): Board {
    id = id ? BoardDir.checkId(id) : `board-${randomUUID().slice(0, 6)}`;
    if (this.exists(id)) throw new InkboardError(`a board named "${id}" already exists`);
    return Board.open(this.file(id), { create: true, title });
  }
  remove(id: string): void {
    if (!this.exists(id)) throw new InkboardError(`no board named "${id}"`);
    fs.rmSync(this.file(id));
    fs.rmSync(this.file(id) + '-journal', { force: true });
  }
}
