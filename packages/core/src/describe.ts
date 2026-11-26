import { docBounds, sortedShapes } from './geometry.js';
import type { ArrowEnd, AuthorKind, Doc, Op, Revision, Shape } from './types.js';

const num = (v: number): string => String(Math.round(v));
const quote = (t: string, max = 48): string => {
  const flat = t.replace(/\n/g, ' ⏎ ');
  return JSON.stringify(flat.length > max ? flat.slice(0, max - 1) + '…' : flat);
};
const endName = (e: ArrowEnd): string => e.bind ?? `(${num(e.x)},${num(e.y)})`;

/** Short name of a shape for summaries: `rect "Ideas" (rect1)`. */
export function shapeName(s: Shape): string {
  if (s.type === 'arrow') return `arrow ${endName(s.from)}→${endName(s.to)}${s.text ? ' ' + quote(s.text, 24) : ''} (${s.id})`;
  const label = s.type === 'image' ? s.alt : s.type === 'draw' ? '' : s.text;
  return `${s.type}${label ? ' ' + quote(label, 24) : ''} (${s.id})`;
}

function styleOf(s: Shape): string {
  const parts: string[] = [s.color];
  if ('fill' in s && s.fill !== 'none') parts.push(s.fill);
  if ('dash' in s && s.dash !== 'solid') parts.push(s.dash);
  if ('size' in s && s.size !== 'm') parts.push(`size ${s.size}`);
  if ('fontSize' in s && s.fontSize !== (s.type === 'arrow' ? 's' : 'm') && (s as { text?: string }).text) parts.push(`font ${s.fontSize}`);
  return parts.join(' ');
}

interface Row {
  id: string;
  type: string;
  where: string;
  size: string;
  style: string;
  detail: string;
}

function row(s: Shape): Row {
  if (s.type === 'arrow') {
    const heads = s.startHead === 'none' && s.endHead === 'none' ? '—' : s.startHead !== 'none' && s.endHead !== 'none' ? '↔' : s.startHead !== 'none' ? '←' : '→';
    return {
      id: s.id,
      type: s.startHead === 'none' && s.endHead === 'none' ? 'line' : 'arrow',
      where: `${endName(s.from)} ${heads} ${endName(s.to)}`,
      size: s.bend ? `bend ${num(s.bend)}` : '',
      style: styleOf(s),
      detail: s.text ? quote(s.text) : '',
    };
  }
  let detail = '';
  if (s.type === 'draw') detail = `${s.points.length / 2} points`;
  else if (s.type === 'image') detail = (s.alt ? quote(s.alt) + ' ' : '') + (s.src.startsWith('data:') ? 'data URL' : s.src.length > 60 ? s.src.slice(0, 59) + '…' : s.src);
  else if (s.text) detail = quote(s.text);
  return { id: s.id, type: s.type, where: `${num(s.x)},${num(s.y)}`, size: `${num(s.w)}×${num(s.h)}`, style: s.type === 'image' ? '' : styleOf(s), detail };
}

function table(rows: string[][]): string {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join('  ').trimEnd()).join('\n');
}

export interface DescribeOptions {
  title?: string;
  rev?: number;
  /** Only these shapes. */
  only?: string[];
}

/**
 * The board as text an agent can read: one line per shape, top to bottom then left to right,
 * with position (x,y of the top-left corner), size, style and text. y grows downwards.
 */
export function describeDoc(doc: Doc, opts: DescribeOptions = {}): string {
  let shapes = sortedShapes(doc);
  if (opts.only) shapes = shapes.filter((s) => opts.only!.includes(s.id));
  const b = docBounds(doc);
  const head =
    (opts.title != null ? `Board ${JSON.stringify(opts.title)}` : 'Board') +
    (opts.rev != null ? ` · rev ${opts.rev}` : '') +
    ` · ${shapes.length} shape${shapes.length === 1 ? '' : 's'}` +
    (b ? ` · content spans x ${num(b.x)}…${num(b.x + b.w)}, y ${num(b.y)}…${num(b.y + b.h)}` : '');
  if (!shapes.length) return head + '\n(empty)';
  const pos = (s: Shape): [number, number] => (s.type === 'arrow' ? [Infinity, 0] : [Math.round(s.y / 40), s.x]);
  shapes.sort((a, c) => {
    const pa = pos(a);
    const pc = pos(c);
    return pa[0] - pc[0] || pa[1] - pc[1];
  });
  const rows = shapes.map(row);
  return head + '\n' + table([['ID', 'TYPE', 'AT (x,y)', 'SIZE', 'STYLE', 'TEXT / DETAILS'], ...rows.map((r) => [r.id, r.type, r.where, r.size, r.style, r.detail])]);
}

const STYLE_KEYS = new Set(['color', 'fill', 'size', 'dash', 'fontSize', 'align', 'startHead', 'endHead', 'type', 'wrap', 'bend']);

function list(names: string[], noun: string, max = 4): string {
  if (names.length <= max) return names.join(', ');
  return `${names.length} ${noun}s (${names.slice(0, max - 1).join(', ')}, +${names.length - max + 1} more)`;
}

/**
 * One line saying what a set of ops did: `added rect "Ideas" (rect1), arrow rect1→rect2 (arrow1); moved note3`.
 * `inverse` (the undo ops) supplies the shapes that were deleted.
 */
export function summarizeOps(ops: readonly Op[], inverse: readonly Op[] = []): string {
  const created = new Map<string, Shape>();
  const deleted = new Map<string, Shape | null>();
  const changed = new Map<string, Set<string>>();
  const gone = new Map<string, Shape>();
  for (const o of inverse) if (o.op === 'create') gone.set(o.shape.id, o.shape);
  for (const o of ops) {
    if (o.op === 'create') {
      if (deleted.has(o.shape.id)) {
        // Deleted and re-created (e.g. an undo of a delete inside a group): treat as changed.
        deleted.delete(o.shape.id);
        changed.set(o.shape.id, new Set(['restored']));
      } else created.set(o.shape.id, o.shape);
    } else if (o.op === 'update') {
      const c = created.get(o.id);
      if (c) created.set(o.id, { ...c, ...o.props } as Shape);
      else {
        const set = changed.get(o.id) ?? new Set<string>();
        for (const k of Object.keys(o.props)) set.add(k);
        changed.set(o.id, set);
      }
    } else if (o.op === 'delete') {
      if (created.has(o.id)) created.delete(o.id);
      else deleted.set(o.id, gone.get(o.id) ?? null);
      changed.delete(o.id);
    }
  }
  const parts: string[] = [];
  if (created.size) parts.push('added ' + list([...created.values()].map(shapeName), 'shape'));
  const moved: string[] = [], resized: string[] = [], text: string[] = [], styled: string[] = [], rewired: string[] = [], order: string[] = [], restored: string[] = [];
  for (const [id, keys] of changed) {
    if (keys.has('restored')) { restored.push(id); continue; }
    const k = [...keys];
    if (keys.has('text') || keys.has('alt')) text.push(id);
    if (keys.has('w') || keys.has('h') || keys.has('points')) resized.push(id);
    else if (keys.has('x') || keys.has('y')) moved.push(id);
    if (keys.has('from') || keys.has('to')) {
      // Arrows that only lost their grip because their shape was deleted are not worth a mention.
      const detachedOnly = ops.some((o) => o.op === 'delete' && deleted.has(o.id)) && k.every((x) => x === 'from' || x === 'to') && !ops.some((o) => o.op === 'update' && o.id === id && ['from', 'to'].some((e) => (o.props[e] as ArrowEnd | undefined)?.bind));
      if (!detachedOnly) rewired.push(id);
    }
    if (k.some((x) => STYLE_KEYS.has(x))) styled.push(id);
    if (k.length === 1 && keys.has('z')) order.push(id);
  }
  if (restored.length) parts.push('brought back ' + list(restored, 'shape'));
  if (moved.length) parts.push('moved ' + list(moved, 'shape'));
  if (resized.length) parts.push('resized ' + list(resized, 'shape'));
  if (text.length) parts.push('edited text of ' + list(text, 'shape'));
  if (styled.length) parts.push('restyled ' + list(styled, 'shape'));
  if (rewired.length) parts.push('re-routed ' + list(rewired, 'arrow'));
  if (order.length) parts.push('reordered ' + list(order, 'shape'));
  if (deleted.size) parts.push('deleted ' + list([...deleted].map(([id, s]) => (s ? shapeName(s) : id)), 'shape'));
  return parts.join('; ') || 'no visible change';
}

const fmt = (v: unknown): string => {
  if (typeof v === 'string') return quote(v, 40);
  if (Array.isArray(v)) return `[${v.length} numbers]`;
  if (v && typeof v === 'object') return 'bind' in v && (v as ArrowEnd).bind ? (v as ArrowEnd).bind! : `(${num((v as ArrowEnd).x)},${num((v as ArrowEnd).y)})`;
  return String(v);
};

/** A line-by-line diff between two documents: `+` added, `-` removed, `~` changed (old → new). */
export function formatDiff(a: Doc, b: Doc): string {
  const lines: string[] = [];
  const rowText = (s: Shape): string => {
    const r = row(s);
    return [r.id, r.type, r.where, r.size, r.style, r.detail].filter(Boolean).join('  ');
  };
  for (const s of sortedShapes(b)) if (!a.shapes[s.id]) lines.push(`+ ${rowText(s)}`);
  for (const s of sortedShapes(a)) if (!b.shapes[s.id]) lines.push(`- ${rowText(s)}`);
  for (const sb of sortedShapes(b)) {
    const sa = a.shapes[sb.id] as unknown as Record<string, unknown> | undefined;
    if (!sa) continue;
    const changes: string[] = [];
    for (const k of Object.keys(sb)) {
      const vb = (sb as unknown as Record<string, unknown>)[k];
      if (k === 'z' || JSON.stringify(sa[k]) === JSON.stringify(vb)) continue;
      if ((sb.type === 'text' || sb.type === 'draw') && (k === 'w' || k === 'h')) continue;
      changes.push(`${k}: ${fmt(sa[k])} → ${fmt(vb)}`);
    }
    if (changes.length) lines.push(`~ ${sb.id}  ${changes.join(', ')}`);
  }
  return lines.length ? lines.join('\n') : '(no differences)';
}

/** Consecutive revisions by one author, shown as one history entry. */
export interface RevisionGroup {
  /** First and last revision of the group (equal for a single revision). */
  from: number;
  to: number;
  author: string;
  kind: AuthorKind;
  /** Time of the last revision. */
  ts: string;
  message: string;
  summary: string;
  count: number;
}

/**
 * Fold a revision list (oldest first) into readable entries: a burst of edits by the same author
 * (a human dragging things around) becomes one entry. Revisions with a message always stand alone.
 */
export function groupRevisions(revs: readonly Revision[], gapMs = 90_000): RevisionGroup[] {
  const groups: (RevisionGroup & { ops: Op[]; inverse: Op[]; sealed: boolean })[] = [];
  for (const r of revs) {
    const last = groups[groups.length - 1];
    const special = !!r.message || !!r.meta?.undo || r.meta?.restoreOf != null;
    if (last && !special && !last.sealed && last.author === r.author && last.kind === r.kind && Date.parse(r.ts) - Date.parse(last.ts) <= gapMs) {
      last.to = r.rev;
      last.ts = r.ts;
      last.count++;
      last.ops.push(...r.ops);
      last.inverse.push(...r.inverse);
      last.summary = summarizeOps(last.ops, last.inverse);
    } else {
      groups.push({ from: r.rev, to: r.rev, author: r.author, kind: r.kind, ts: r.ts, message: r.message, summary: r.summary, count: 1, ops: [...r.ops], inverse: [...r.inverse], sealed: special });
    }
  }
  return groups.map(({ ops: _o, inverse: _i, sealed: _s, ...g }) => g);
}

export function relativeTime(ts: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(ts)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** History as text, newest first: `rev 12-19  human Bo  21:40 (2m ago)  added …`. */
export function formatHistory(groups: readonly RevisionGroup[], now = Date.now()): string {
  if (!groups.length) return '(no history yet)';
  const rows = [...groups].reverse().map((g) => [
    g.from === g.to ? `rev ${g.to}` : `rev ${g.from}-${g.to}`,
    g.author === g.kind ? g.kind : `${g.kind} ${g.author}`,
    `${g.ts.slice(0, 16).replace('T', ' ')}Z (${relativeTime(g.ts, now)})`,
    (g.message && g.message !== g.summary ? `${JSON.stringify(g.message)} — ` : '') + g.summary,
  ]);
  return table(rows);
}
