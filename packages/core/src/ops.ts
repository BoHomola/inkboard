import { GEO_PAD, NOTE_PAD, boundShape, docBounds, labelWidth, r2, resolveArrow } from './geometry.js';
import { FONT_PX, isHex } from './style.js';
import { layoutText } from './text.js';
import {
  ALIGNS, COLOR_NAMES, DASHES, FILLS, HEADS, SHAPE_TYPES, SIZES,
  type ArrowEnd, type ArrowShape, type Doc, type Op, type OpInput, type Shape, type ShapeInput, type ShapeType,
} from './types.js';

/** A problem with what the caller asked for. The message says what to do instead. */
export class InkboardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InkboardError';
  }
}
const fail = (msg: string): never => {
  throw new InkboardError(msg);
};

const MAX_TEXT = 20000;
const MAX_POINTS = 40000;
const MAX_COORD = 1e7;

/** Settable properties of each shape type (beyond `id`, `type`, `z`). */
export const SHAPE_PROPS: Record<ShapeType, readonly string[]> = {
  rect: ['x', 'y', 'w', 'h', 'color', 'fill', 'size', 'dash', 'text', 'fontSize', 'align'],
  ellipse: ['x', 'y', 'w', 'h', 'color', 'fill', 'size', 'dash', 'text', 'fontSize', 'align'],
  diamond: ['x', 'y', 'w', 'h', 'color', 'fill', 'size', 'dash', 'text', 'fontSize', 'align'],
  text: ['x', 'y', 'text', 'color', 'fontSize', 'align', 'wrap'],
  note: ['x', 'y', 'w', 'h', 'text', 'color', 'fontSize', 'align'],
  arrow: ['from', 'to', 'bend', 'color', 'size', 'dash', 'startHead', 'endHead', 'text', 'fontSize'],
  draw: ['x', 'y', 'points', 'pressure', 'color', 'size'],
  image: ['x', 'y', 'w', 'h', 'src', 'alt'],
};

const DEFAULTS: Record<ShapeType, Record<string, unknown>> = {
  rect: { w: 160, h: 80, color: 'black', fill: 'none', size: 'm', dash: 'solid', text: '', fontSize: 'm', align: 'center' },
  ellipse: { w: 160, h: 100, color: 'black', fill: 'none', size: 'm', dash: 'solid', text: '', fontSize: 'm', align: 'center' },
  diamond: { w: 180, h: 120, color: 'black', fill: 'none', size: 'm', dash: 'solid', text: '', fontSize: 'm', align: 'center' },
  text: { text: '', color: 'black', fontSize: 'm', align: 'left', wrap: null },
  note: { w: 180, h: 180, text: '', color: 'yellow', fontSize: 'm', align: 'center' },
  arrow: { bend: 0, color: 'black', size: 'm', dash: 'solid', startHead: 'none', endHead: 'arrow', text: '', fontSize: 's' },
  draw: { color: 'black', size: 'm' },
  image: { alt: '' },
};

function num(v: unknown, name: string, min = -MAX_COORD, max = MAX_COORD): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return fail(`${name} must be a number, got ${JSON.stringify(v)}`);
  return r2(Math.min(max, Math.max(min, n)));
}
function oneOf<T extends string>(v: unknown, options: readonly T[], name: string): T {
  if (typeof v === 'string' && (options as readonly string[]).includes(v)) return v as T;
  return fail(`${name} must be one of ${options.join(', ')}; got ${JSON.stringify(v)}`);
}
function color(v: unknown): Shape['color'] {
  if (isHex(v)) return v.toLowerCase() as Shape['color'];
  if (typeof v === 'string' && (COLOR_NAMES as readonly string[]).includes(v)) return v as Shape['color'];
  return fail(`color must be one of ${COLOR_NAMES.join(', ')} or a #rrggbb hex; got ${JSON.stringify(v)}`);
}
function text(v: unknown, name = 'text'): string {
  if (typeof v === 'number') v = String(v);
  if (typeof v !== 'string') return fail(`${name} must be a string`);
  if (v.length > MAX_TEXT) return fail(`${name} is too long (max ${MAX_TEXT} characters)`);
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
}
function end(v: unknown, name: string): ArrowEnd {
  if (typeof v === 'string') return { x: 0, y: 0, bind: v };
  if (Array.isArray(v) && v.length === 2) return { x: num(v[0], `${name}.x`), y: num(v[1], `${name}.y`) };
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const out: ArrowEnd = { x: o.x == null ? 0 : num(o.x, `${name}.x`), y: o.y == null ? 0 : num(o.y, `${name}.y`) };
    if (o.bind != null && o.bind !== '') {
      if (typeof o.bind !== 'string') return fail(`${name}.bind must be a shape id`);
      out.bind = o.bind;
    } else if (o.x == null || o.y == null) {
      return fail(`${name} needs x and y, or a shape id to attach to`);
    }
    return out;
  }
  return fail(`${name} must be a shape id (to attach to it) or a point {x, y}`);
}
function src(v: unknown): string {
  if (typeof v !== 'string' || !v) return fail('image src must be a string');
  if (/^asset:[\w-]{1,80}$/.test(v) || /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(v) || /^https?:\/\/[^\s"'<>]+$/.test(v)) return v;
  return fail('image src must be asset:<id>, a data:image/…;base64 URL or an http(s) URL');
}
function points(v: unknown): number[] {
  if (!Array.isArray(v)) return fail('points must be a list of numbers x0,y0,x1,y1,… or of [x,y] pairs');
  const flat = (Array.isArray(v[0]) ? v.flat() : v) as unknown[];
  if (flat.length < 2 || flat.length % 2) return fail('points needs an even count of numbers, at least one point');
  if (flat.length > MAX_POINTS) return fail(`a stroke can have at most ${MAX_POINTS / 2} points`);
  return flat.map((n, i) => Math.round(num(n, `points[${i}]`) * 10) / 10);
}

const ID_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;
export const isValidId = (id: unknown): id is string => typeof id === 'string' && ID_RE.test(id);

/** Validate one property value. Throws InkboardError with a helpful message. */
function prop(type: ShapeType, key: string, v: unknown): unknown {
  switch (key) {
    case 'x':
    case 'y':
    case 'bend':
      return num(v, key);
    case 'w':
    case 'h':
      return num(v, key, 1, 100000);
    case 'color':
      return color(v);
    case 'fill':
      return oneOf(v, FILLS, 'fill');
    case 'size':
      return oneOf(v, SIZES, 'size');
    case 'fontSize':
      return oneOf(v, SIZES, 'fontSize');
    case 'dash':
      return oneOf(v, DASHES, 'dash');
    case 'align':
      return oneOf(v, ALIGNS, 'align');
    case 'startHead':
    case 'endHead':
      return oneOf(v, HEADS, key);
    case 'text':
    case 'alt':
      return text(v, key);
    case 'wrap':
      return v == null || v === '' || v === 0 ? null : num(v, 'wrap', 20, 100000);
    case 'from':
    case 'to':
      return end(v, key);
    case 'points':
      return points(v);
    case 'pressure': {
      if (v == null) return undefined;
      if (!Array.isArray(v) || v.length > MAX_POINTS / 2) return fail('pressure must be a list of numbers 0…1, one per point');
      return v.map((p, i) => Math.round(num(p, `pressure[${i}]`, 0, 1) * 100) / 100);
    }
    case 'src':
      return src(v);
  }
  return fail(`unknown property "${key}" for ${type}`);
}

function checkKeys(type: ShapeType, props: Record<string, unknown>, extra: string[] = []): void {
  for (const k of Object.keys(props)) {
    if (!SHAPE_PROPS[type].includes(k) && !extra.includes(k)) {
      fail(`"${k}" is not a property of ${type}. Its properties: ${SHAPE_PROPS[type].join(', ')}`);
    }
  }
}

/** Recompute everything that is derived from other properties (text size, stroke bounds, minimum sizes). */
export function normalizeShape<S extends Shape>(shape: S): S {
  const s = shape as Shape;
  if (s.type === 'text') {
    const l = layoutText(s.text, FONT_PX[s.fontSize], s.wrap);
    const w = r2(s.wrap ?? Math.max(l.width, 4));
    const h = r2(l.height);
    return (s.w === w && s.h === h ? s : { ...s, w, h }) as S;
  }
  if (s.type === 'note' || s.type === 'rect' || s.type === 'ellipse' || s.type === 'diamond') {
    if (!s.text) return shape;
    const pad = s.type === 'note' ? NOTE_PAD : GEO_PAD;
    const l = layoutText(s.text, FONT_PX[s.fontSize], labelWidth(s));
    const k = s.type === 'ellipse' ? 0.74 : s.type === 'diamond' ? 0.56 : 1;
    const need = r2((l.height + pad * 2) / k);
    return (s.h >= need ? s : { ...s, h: need }) as S;
  }
  if (s.type === 'draw') {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < s.points.length; i += 2) {
      x0 = Math.min(x0, s.points[i]);
      x1 = Math.max(x1, s.points[i]);
      y0 = Math.min(y0, s.points[i + 1]);
      y1 = Math.max(y1, s.points[i + 1]);
    }
    const w = r2(x1 - x0);
    const h = r2(y1 - y0);
    const badPressure = s.pressure !== undefined && s.pressure.length !== s.points.length / 2;
    if (x0 === 0 && y0 === 0 && s.w === w && s.h === h && !badPressure) return shape;
    const pts = s.points.map((v, i) => Math.round((v - (i % 2 ? y0 : x0)) * 10) / 10);
    const out = { ...s, x: r2(s.x + x0), y: r2(s.y + y0), w, h, points: pts };
    // Pressure that no longer matches the points (they were replaced) is dropped.
    if (badPressure) delete out.pressure;
    return out as S;
  }
  return shape;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}
export { deepEqual };

function maxZ(doc: Doc): number {
  let z = 0;
  for (const s of Object.values(doc.shapes)) z = Math.max(z, s.z);
  return z;
}

/** A free spot for a new shape: right of the content while the board is narrow, then below it. */
function freeSpot(doc: Doc, w: number, h: number): { x: number; y: number } {
  const b = docBounds(doc);
  if (!b) return { x: 0, y: 0 };
  void w;
  void h;
  if (b.w < 1000) return { x: r2(b.x + b.w + 40), y: r2(b.y) };
  return { x: r2(b.x), y: r2(b.y + b.h + 40) };
}

function buildShape(input: ShapeInput, doc: Doc, id: string, z: number): Shape {
  const type = oneOf(input.type, SHAPE_TYPES, 'type');
  const { id: _id, type: _t, z: zIn, ...rest } = input as Record<string, unknown>;
  void _id;
  void _t;
  checkKeys(type, rest, type === 'text' || type === 'draw' ? ['w', 'h'] : []);
  const merged: Record<string, unknown> = { ...DEFAULTS[type] };
  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined) continue;
    if ((type === 'text' || type === 'draw') && (k === 'w' || k === 'h')) continue;
    merged[k] = prop(type, k, v);
    if (merged[k] === undefined) delete merged[k];
  }
  if (type === 'arrow') {
    if (merged.from == null || merged.to == null) fail('an arrow needs "from" and "to": each a shape id or a point {x, y}');
  } else {
    if (type === 'draw') {
      if (merged.points == null) fail('a draw shape needs "points"');
      if (merged.x == null) merged.x = 0;
      if (merged.y == null) merged.y = 0;
      merged.w = 0;
      merged.h = 0;
    }
    if (type === 'image' && merged.src == null) fail('an image needs "src"');
    if (type === 'image') {
      if (merged.w == null) merged.w = 240;
      if (merged.h == null) merged.h = 180;
    }
    if (type === 'text') {
      merged.w = 0;
      merged.h = 0;
    }
    if (merged.x == null || merged.y == null) {
      const probe = normalizeShape({ ...merged, id, type, z, x: 0, y: 0 } as Shape) as { w: number; h: number };
      const spot = freeSpot(doc, probe.w, probe.h);
      if (merged.x == null) merged.x = spot.x;
      if (merged.y == null) merged.y = spot.y;
    }
  }
  return normalizeShape({ id, type, z: zIn == null ? z : num(zIn, 'z'), ...merged } as Shape);
}

export interface ApplyOptions {
  /**
   * Strict (default): an op that cannot apply (unknown id, duplicate id, missing arrow target) throws.
   * Lenient: such ops are skipped, which is what replicas want when edits race.
   */
  lenient?: boolean;
  /** Supplies ids for created shapes that have none. Default: `<type><n>` with the first free n. */
  nextId?: (type: ShapeType, doc: Doc) => string;
}

export interface ApplyResult {
  doc: Doc;
  /** What actually changed, complete (ids and defaults filled in, no-ops dropped). */
  applied: Op[];
  /** Ops that undo `applied`. */
  inverse: Op[];
}

export function defaultNextId(type: ShapeType, doc: Doc): string {
  let n = 1;
  const re = new RegExp(`^${type}(\\d+)$`);
  for (const id of Object.keys(doc.shapes)) {
    const m = re.exec(id);
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  return `${type}${n}`;
}

/**
 * Apply operations to a document. Pure: returns a new document (unchanged shapes keep their identity),
 * the ops that really applied, and their inverse. Validates everything; throws InkboardError on bad input.
 */
export function applyOps(doc: Doc, ops: readonly OpInput[], opts: ApplyOptions = {}): ApplyResult {
  const shapes: Record<string, Shape> = { ...doc.shapes };
  const cur: Doc = { shapes };
  const applied: Op[] = [];
  const inverse: Op[] = [];
  const touchedArrows = new Set<string>();
  const strict = !opts.lenient;
  if (!Array.isArray(ops)) fail('ops must be a list');

  for (const op of ops) {
    if (!op || typeof op !== 'object') fail('each op must be an object with an "op" field');
    if (op.op === 'create') {
      if (!op.shape || typeof op.shape !== 'object') fail('create needs a "shape"');
      const type = oneOf(op.shape.type, SHAPE_TYPES, 'shape type');
      let id = op.shape.id;
      if (id == null || id === '') id = (opts.nextId ?? defaultNextId)(type, cur);
      if (!isValidId(id)) fail(`invalid id ${JSON.stringify(id)}: use letters, digits, "-", "_" or "." (max 64)`);
      if (shapes[id]) {
        if (strict) fail(`a shape with id "${id}" already exists`);
        continue;
      }
      const shape = buildShape(op.shape as ShapeInput, cur, id, maxZ(cur) + 1);
      shapes[id] = shape;
      if (shape.type === 'arrow') touchedArrows.add(id);
      applied.push({ op: 'create', shape });
      inverse.push({ op: 'delete', id });
    } else if (op.op === 'update') {
      const old = shapes[op.id];
      if (!old) {
        if (strict) fail(`no shape with id "${op.id}"${suggest(op.id, cur)}`);
        continue;
      }
      if (!op.props || typeof op.props !== 'object') fail('update needs "props"');
      let type: ShapeType = old.type;
      const props = { ...op.props };
      if (props.type !== undefined) {
        const geo = ['rect', 'ellipse', 'diamond'];
        if (props.type !== old.type && !(geo.includes(old.type) && geo.includes(props.type as string))) {
          fail(`cannot change a ${old.type} into ${JSON.stringify(props.type)}; only rect, ellipse and diamond convert into each other`);
        }
        type = props.type as ShapeType;
        delete props.type;
      }
      const zIn = props.z;
      delete props.z;
      checkKeys(type, props, type === 'text' || type === 'draw' ? ['w', 'h'] : []);
      const next: Record<string, unknown> = { ...old, type };
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined) continue;
        if ((type === 'text' || type === 'draw') && (k === 'w' || k === 'h')) {
          if (strict) fail(`${k} of a ${type} is derived from its content and cannot be set`);
          continue;
        }
        next[k] = prop(type, k, v);
        if (next[k] === undefined) delete next[k];
      }
      if (zIn !== undefined) next.z = num(zIn, 'z');
      const shape = normalizeShape(next as unknown as Shape);
      const changed: Record<string, unknown> = {};
      const before: Record<string, unknown> = {};
      for (const k of new Set([...Object.keys(shape), ...Object.keys(old)]) as Set<keyof Shape>) {
        if (!deepEqual(shape[k], old[k])) {
          // null stands for "not set" (only optional properties can be absent).
          changed[k] = shape[k] ?? null;
          before[k] = old[k] ?? null;
        }
      }
      if (type === 'text' || type === 'draw') {
        // Derived; every replica recomputes them.
        for (const k of ['w', 'h']) {
          delete changed[k];
          delete before[k];
        }
      }
      if (!Object.keys(changed).length) continue;
      shapes[op.id] = shape;
      if (shape.type === 'arrow') touchedArrows.add(op.id);
      applied.push({ op: 'update', id: op.id, props: changed });
      inverse.push({ op: 'update', id: op.id, props: before });
    } else if (op.op === 'delete') {
      const old = shapes[op.id];
      if (!old) {
        if (strict) fail(`no shape with id "${op.id}"${suggest(op.id, cur)}`);
        continue;
      }
      // Arrows attached to it stay where they are, detached.
      for (const s of Object.values(shapes)) {
        if (s.type !== 'arrow' || (s.from.bind !== op.id && s.to.bind !== op.id)) continue;
        const g = resolveArrow(s, cur);
        const props: Record<string, unknown> = {};
        const before: Record<string, unknown> = {};
        if (s.from.bind === op.id) {
          props.from = { x: r2(g.a.x), y: r2(g.a.y) };
          before.from = s.from;
        }
        if (s.to.bind === op.id) {
          props.to = { x: r2(g.b.x), y: r2(g.b.y) };
          before.to = s.to;
        }
        shapes[s.id] = { ...s, ...props } as ArrowShape;
        applied.push({ op: 'update', id: s.id, props });
        inverse.push({ op: 'update', id: s.id, props: before });
      }
      delete shapes[op.id];
      touchedArrows.delete(op.id);
      applied.push({ op: 'delete', id: op.id });
      inverse.push({ op: 'create', shape: old });
    } else {
      fail(`unknown op ${JSON.stringify((op as { op?: unknown }).op)}; use create, update or delete`);
    }
  }

  // Arrow ends must point at existing, non-arrow shapes.
  for (const id of touchedArrows) {
    const a = shapes[id] as ArrowShape | undefined;
    if (!a || a.type !== 'arrow') continue;
    let fixed: ArrowShape = a;
    for (const key of ['from', 'to'] as const) {
      const e = a[key];
      if (!e.bind) continue;
      if (e.bind === id || !boundShape(cur, e.bind)) {
        if (strict) {
          const target = shapes[e.bind];
          fail(target ? `an arrow cannot attach to ${target.type === 'arrow' ? 'another arrow' : 'itself'} ("${e.bind}")` : `arrow "${id}": no shape with id "${e.bind}" to attach to${suggest(e.bind, cur)}`);
        }
        fixed = { ...fixed, [key]: { x: e.x, y: e.y } };
      }
    }
    if (fixed !== a) {
      shapes[id] = fixed;
      for (const o of applied) {
        if (o.op === 'create' && o.shape.id === id) o.shape = fixed;
        else if (o.op === 'update' && o.id === id) {
          if (o.props.from) o.props.from = fixed.from;
          if (o.props.to) o.props.to = fixed.to;
        }
      }
    }
  }
  inverse.reverse();
  return { doc: applied.length ? cur : doc, applied, inverse };
}

function suggest(id: string, doc: Doc): string {
  const ids = Object.keys(doc.shapes);
  if (!ids.length) return ' (the board is empty)';
  const near = ids.filter((x) => x.toLowerCase().includes(String(id).toLowerCase()) || String(id).toLowerCase().includes(x.toLowerCase()));
  const list = (near.length ? near : ids).slice(0, 8).join(', ');
  return near.length ? `. Did you mean: ${list}?` : `. Existing ids: ${list}${ids.length > 8 ? ', …' : ''}`;
}

/** The ops that turn document `a` into document `b`. */
export function diffDocs(a: Doc, b: Doc): Op[] {
  const geo = ['rect', 'ellipse', 'diamond'];
  const sameKind = (x: Shape, y: Shape): boolean => x.type === y.type || (geo.includes(x.type) && geo.includes(y.type));
  const ops: Op[] = [];
  // An id that now names a different kind of shape is deleted and created anew.
  const replaced = new Set<string>();
  for (const [id, sa] of Object.entries(a.shapes)) {
    const sb = b.shapes[id];
    if (!sb) ops.push({ op: 'delete', id });
    else if (!sameKind(sa, sb)) {
      replaced.add(id);
      ops.push({ op: 'delete', id });
    }
  }
  const created = Object.values(b.shapes).filter((s) => !a.shapes[s.id] || replaced.has(s.id));
  created.sort((x, y) => Number(x.type === 'arrow') - Number(y.type === 'arrow') || x.z - y.z);
  for (const shape of created) ops.push({ op: 'create', shape });
  for (const [id, sb] of Object.entries(b.shapes)) {
    const sa = a.shapes[id];
    if (!sa || replaced.has(id)) continue;
    const props: Record<string, unknown> = {};
    if (sa !== sb) {
      for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)]) as Set<keyof Shape>) {
        if (!deepEqual(sa[k], sb[k])) props[k] = sb[k] ?? null;
      }
    }
    if (sb.type === 'text' || sb.type === 'draw') {
      delete props.w;
      delete props.h;
    }
    if (sb.type === 'arrow') {
      // Deleting a shape detaches its arrows: say again where they attach.
      if (sb.from.bind && replaced.has(sb.from.bind)) props.from = sb.from;
      if (sb.to.bind && replaced.has(sb.to.bind)) props.to = sb.to;
    }
    if (Object.keys(props).length) ops.push({ op: 'update', id, props });
  }
  return ops;
}

/** Ops that move shapes by a distance. Bound arrow ends follow their shapes, free ends move. */
export function moveOps(doc: Doc, ids: Iterable<string>, dx: number, dy: number): OpInput[] {
  const ops: OpInput[] = [];
  for (const id of ids) {
    const s = doc.shapes[id];
    if (!s) continue;
    if (s.type === 'arrow') {
      const shift = (e: ArrowEnd): ArrowEnd => (e.bind ? e : { x: r2(e.x + dx), y: r2(e.y + dy) });
      if (!s.from.bind || !s.to.bind) ops.push({ op: 'update', id, props: { from: shift(s.from), to: shift(s.to) } });
    } else {
      ops.push({ op: 'update', id, props: { x: r2(s.x + dx), y: r2(s.y + dy) } });
    }
  }
  return ops;
}
