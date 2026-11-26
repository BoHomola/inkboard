import { applyOps, deepEqual } from './ops.js';
import { emptyDoc, type Doc, type Op, type OpInput } from './types.js';

export interface LocalCommit {
  /** Unique id of this commit; the server echoes it back so the client can match it. */
  id: string;
  ops: Op[];
  message: string;
}

interface UndoEntry {
  /** Id of the commit this entry undoes. */
  id: string;
  inverse: Op[];
  forward: Op[];
}

export type StoreStatus = 'local' | 'connecting' | 'live' | 'offline';

let counter = 0;
/** A short random id. */
export function randomId(prefix = ''): string {
  const r = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return prefix + r + (counter++ % 36).toString(36);
}

/**
 * The live state of one board in a client: the document, optimistic local changes, a transient
 * preview (what a drag in progress looks like) and the undo/redo stacks.
 *
 * Standalone it is a complete in-memory board. With a transport attached (`connectBoard`), local
 * commits are sent to the server and remote commits are merged in; the document always converges on
 * the server's order of events.
 */
export class BoardStore {
  /** State confirmed by the server (or simply the state, when local). */
  private base: Doc;
  private pending: (LocalCommit & { ackRev?: number })[] = [];
  private previewOps: readonly OpInput[] | null = null;
  private visible: Doc | null = null;
  private committed: Doc | null = null;
  private listeners = new Set<() => void>();
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  /** Set by a transport: receives every local commit. Without it, commits apply directly. */
  transport: ((commit: LocalCommit) => void) | null = null;
  /** Revision number of the confirmed state (0 when local). */
  rev = 0;
  status: StoreStatus = 'local';
  /** When true, commits are refused (e.g. while looking at an old revision). */
  readOnly = false;

  constructor(doc: Doc = emptyDoc()) {
    this.base = doc;
  }

  /** The document to show: confirmed state + local commits not yet confirmed + preview. */
  get doc(): Doc {
    if (!this.visible) {
      const c = this.committedDoc;
      this.visible = this.previewOps ? applyOps(c, this.previewOps, { lenient: true }).doc : c;
    }
    return this.visible;
  }

  /** The document without the preview. */
  get committedDoc(): Doc {
    if (!this.committed) {
      let d = this.base;
      for (const p of this.pending) d = applyOps(d, p.ops, { lenient: true }).doc;
      this.committed = d;
    }
    return this.committed;
  }

  /** For React's useSyncExternalStore. */
  getSnapshot = (): Doc => this.doc;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  /** Increases on every notification (document, status or history change). */
  version = 0;
  private changed(): void {
    this.version++;
    this.visible = null;
    this.committed = null;
    for (const fn of [...this.listeners]) fn();
  }

  /**
   * Show ops without committing them (a drag in progress). Each call replaces the previous preview;
   * pass null to clear. Invalid ops are skipped.
   */
  preview(ops: readonly OpInput[] | null): void {
    if (!ops && !this.previewOps) return;
    this.previewOps = ops && ops.length ? ops : null;
    this.visible = null;
    this.version++;
    for (const fn of [...this.listeners]) fn();
  }

  /**
   * Make a change. Clears the preview, records undo, and (with a transport) sends it to the server.
   * Returns the ops that really applied (empty if nothing changed).
   */
  commit(ops: readonly OpInput[], opts: { message?: string; history?: 'normal' | 'undo' | 'redo' | 'none' } = {}): Op[] {
    this.previewOps = null;
    if (this.readOnly) {
      this.changed();
      return [];
    }
    const before = this.committedDoc;
    const res = applyOps(before, ops, { lenient: true, nextId: (type, doc) => {
      let id: string;
      do id = randomId(type + '_');
      while (doc.shapes[id]);
      return id;
    } });
    if (!res.applied.length) {
      this.changed();
      return [];
    }
    const history = opts.history ?? 'normal';
    const commit: LocalCommit = { id: randomId('c'), ops: res.applied, message: opts.message ?? '' };
    const entry: UndoEntry = { id: commit.id, inverse: res.inverse, forward: res.applied };
    if (history === 'normal') {
      this.undoStack.push(entry);
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack = [];
    } else if (history === 'undo') this.redoStack.push(entry);
    else if (history === 'redo') this.undoStack.push(entry);
    if (this.transport) {
      this.pending.push(commit);
      this.changed();
      this.transport(commit);
    } else {
      this.base = res.doc;
      this.rev++;
      this.changed();
    }
    return res.applied;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  /** Undo this client's last change (other people's changes are left alone). */
  undo(): boolean {
    const e = this.undoStack.pop();
    if (!e) return false;
    this.commit(this.stillOurs(e), { history: 'undo' });
    return true;
  }
  redo(): boolean {
    const e = this.redoStack.pop();
    if (!e) return false;
    this.commit(this.stillOurs(e), { history: 'redo' });
    return true;
  }
  /**
   * The inverse ops of an entry, minus the properties someone else has changed since: undo takes
   * back what this client did, it does not overwrite other people's later work.
   */
  private stillOurs(e: UndoEntry): Op[] {
    const doc = this.committedDoc;
    const mine = new Map<string, Record<string, unknown>>();
    for (const f of e.forward) if (f.op === 'update') mine.set(f.id, { ...mine.get(f.id), ...f.props });
    const out: Op[] = [];
    for (const op of e.inverse) {
      if (op.op !== 'update') {
        out.push(op);
        continue;
      }
      const now = doc.shapes[op.id] as unknown as Record<string, unknown> | undefined;
      const set = mine.get(op.id);
      if (!now || !set) {
        out.push(op);
        continue;
      }
      const props: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(op.props)) if (!(k in set) || deepEqual(now[k], set[k])) props[k] = v;
      if (Object.keys(props).length) out.push({ op: 'update', id: op.id, props });
    }
    return out;
  }

  // ── transport side ───────────────────────────────────────────────────────

  /** Replace the confirmed state (first load, reconnect). Local commits the server has not seen stay pending. */
  reset(doc: Doc, rev: number): void {
    this.base = doc;
    this.rev = rev;
    this.pending = this.pending.filter((p) => p.ackRev == null || p.ackRev > rev);
    this.changed();
  }

  /** A commit confirmed by the server, ours (matched by commit id) or someone else's. */
  receive(rev: number, ops: readonly Op[], commitId?: string | null): void {
    if (rev <= this.rev) return;
    const res = applyOps(this.base, ops, { lenient: true });
    if (commitId) {
      // Our own commit, now in its final place in the order: what it really replaced is what undo must bring back.
      const entry = this.undoStack.find((e) => e.id === commitId) ?? this.redoStack.find((e) => e.id === commitId);
      if (entry && res.applied.length) {
        entry.inverse = res.inverse;
        entry.forward = res.applied;
      }
    }
    this.base = res.doc;
    this.rev = rev;
    if (commitId) this.pending = this.pending.filter((p) => p.id !== commitId);
    this.pending = this.pending.filter((p) => p.ackRev == null || p.ackRev > rev);
    this.changed();
  }

  /** The server answered a commit: `rev` is its revision, or null if it changed nothing or was rejected. */
  acknowledge(commitId: string, rev: number | null): void {
    const p = this.pending.find((x) => x.id === commitId);
    if (!p) return;
    if (rev == null || rev <= this.rev) {
      this.pending = this.pending.filter((x) => x !== p);
      this.changed();
    } else p.ackRev = rev;
  }

  setStatus(status: StoreStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.version++;
    for (const fn of [...this.listeners]) fn();
  }

  /** Local commits not yet confirmed by the server. */
  get pendingCount(): number {
    return this.pending.length;
  }
}
