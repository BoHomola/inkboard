import { FONT_PX, STROKE_WIDTH } from './style.js';
import { layoutText } from './text.js';
import type { ArrowShape, Box, BoxShape, Doc, Point, Shape } from './types.js';

export const GEO_PAD = 12;
export const NOTE_PAD = 16;

export const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Shapes bottom to top. */
export function sortedShapes(doc: Doc): Shape[] {
  return Object.values(doc.shapes).sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
}

export const boxCenter = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

export function unionBox(boxes: Box[]): Box | null {
  if (!boxes.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function boxesIntersect(a: Box, b: Box): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}
export function boxContains(outer: Box, inner: Box): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

/** Width available to the label of a box shape. */
export function labelWidth(shape: { type: string; w: number }): number {
  const pad = shape.type === 'note' ? NOTE_PAD : GEO_PAD;
  const k = shape.type === 'ellipse' ? 0.74 : shape.type === 'diamond' ? 0.56 : 1;
  return Math.max(shape.w * k - pad * 2, 16);
}

/** Is `p` inside the shape's outline, grown by `margin`? */
export function pointInShape(shape: BoxShape, p: Point, margin = 0): boolean {
  const cx = shape.x + shape.w / 2;
  const cy = shape.y + shape.h / 2;
  const rx = shape.w / 2 + margin;
  const ry = shape.h / 2 + margin;
  if (rx <= 0 || ry <= 0) return false;
  const dx = Math.abs(p.x - cx);
  const dy = Math.abs(p.y - cy);
  if (shape.type === 'ellipse') return (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) <= 1;
  if (shape.type === 'diamond') return dx / rx + dy / ry <= 1;
  return dx <= rx && dy <= ry;
}

export interface ArrowGeometry {
  /** Visible start point. */
  a: Point;
  /** Visible end point. */
  b: Point;
  /** Control point of the quadratic curve from a to b. */
  c: Point;
  curved: boolean;
  /** The middle of the curve (where the label and the bend handle sit). */
  mid: Point;
}

const quad = (a: Point, c: Point, b: Point, t: number): Point => {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
};

/** The shape an arrow end is bound to, if it exists and can be bound to. */
export function boundShape(doc: Doc, bind: string | undefined): BoxShape | null {
  if (!bind) return null;
  const s = doc.shapes[bind];
  return s && s.type !== 'arrow' ? s : null;
}

/** Where an arrow actually runs, with bound ends resolved to the edges of their shapes. */
export function resolveArrow(arrow: ArrowShape, doc: Doc): ArrowGeometry {
  const sa = boundShape(doc, arrow.from.bind);
  const sb = boundShape(doc, arrow.to.bind);
  const a0: Point = sa ? boxCenter(sa) : { x: arrow.from.x, y: arrow.from.y };
  const b0: Point = sb ? boxCenter(sb) : { x: arrow.to.x, y: arrow.to.y };
  const dx = b0.x - a0.x;
  const dy = b0.y - a0.y;
  const len = Math.hypot(dx, dy) || 1;
  const c0: Point = { x: (a0.x + b0.x) / 2 + (-dy / len) * arrow.bend * 2, y: (a0.y + b0.y) / 2 + (dx / len) * arrow.bend * 2 };
  const gap = 5 + STROKE_WIDTH[arrow.size] / 2;
  let ta = 0;
  let tb = 1;
  const exit = (shape: BoxShape, fromStart: boolean): number => {
    const at = (t: number) => pointInShape(shape, quad(a0, c0, b0, fromStart ? t : 1 - t), gap);
    if (!at(0)) return 0;
    const steps = 32;
    let lo = 0;
    let hi = -1;
    for (let i = 1; i <= steps; i++) {
      if (!at(i / steps)) {
        hi = i / steps;
        break;
      }
      lo = i / steps;
    }
    if (hi < 0) return -1;
    for (let i = 0; i < 14; i++) {
      const m = (lo + hi) / 2;
      if (at(m)) lo = m;
      else hi = m;
    }
    return hi;
  };
  if (sa) ta = exit(sa, true);
  if (sb) {
    const e = exit(sb, false);
    tb = e < 0 ? -1 : 1 - e;
  }
  if (ta < 0 || tb < 0 || ta >= tb) {
    ta = 0;
    tb = 1;
  }
  const a = quad(a0, c0, b0, ta);
  const b = quad(a0, c0, b0, tb);
  const u0 = 1 - ta;
  const u1 = 1 - tb;
  const c: Point = {
    x: u0 * u1 * a0.x + (ta * u1 + tb * u0) * c0.x + ta * tb * b0.x,
    y: u0 * u1 * a0.y + (ta * u1 + tb * u0) * c0.y + ta * tb * b0.y,
  };
  return { a, b, c, curved: arrow.bend !== 0, mid: quad(a, c, b, 0.5) };
}

/** Points along an arrow's curve. */
export function arrowPolyline(g: ArrowGeometry, segments = 20): Point[] {
  if (!g.curved) return [g.a, g.b];
  const out: Point[] = [];
  for (let i = 0; i <= segments; i++) out.push(quad(g.a, g.c, g.b, i / segments));
  return out;
}

/** Size of an arrow's label box (zero when it has no text). */
export function arrowLabelBox(arrow: ArrowShape, g: ArrowGeometry): Box | null {
  if (!arrow.text) return null;
  const l = layoutText(arrow.text, FONT_PX[arrow.fontSize], 240);
  const w = l.width + 12;
  const h = l.height + 6;
  let cx = g.mid.x;
  let cy = g.mid.y;
  // On a short arrow the label would hide the whole line: put it beside the arrow instead.
  const dx = g.b.x - g.a.x;
  const dy = g.b.y - g.a.y;
  const len = Math.hypot(dx, dy);
  if (len > 0 && len < (Math.abs(dx) * w + Math.abs(dy) * h) / len + 44) {
    let nx = -dy / len;
    let ny = dx / len;
    if (nx < 0 || (nx === 0 && ny > 0)) {
      nx = -nx;
      ny = -ny;
    }
    const off = Math.abs(nx) * (w / 2) + Math.abs(ny) * (h / 2) + 6;
    cx += nx * off;
    cy += ny * off;
  }
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** The bounding box of a shape in board coordinates. */
export function shapeBox(shape: Shape, doc: Doc): Box {
  if (shape.type !== 'arrow') return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
  const g = resolveArrow(shape, doc);
  const pts = arrowPolyline(g);
  const boxes: Box[] = pts.map((p) => ({ x: p.x, y: p.y, w: 0, h: 0 }));
  const label = arrowLabelBox(shape, g);
  if (label) boxes.push(label);
  return unionBox(boxes)!;
}

/** Bounding box of the whole board, or of the given shapes. Null when there is nothing. */
export function docBounds(doc: Doc, ids?: Iterable<string>): Box | null {
  const shapes = ids ? [...ids].map((id) => doc.shapes[id]).filter(Boolean) : Object.values(doc.shapes);
  return unionBox(shapes.map((s) => shapeBox(s, doc)));
}

export function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distToPolyline(p: Point, pts: Point[]): number {
  if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, distToSegment(p, pts[i - 1], pts[i]));
  return d;
}

/** 0 = miss, 1 = inside a hollow shape (weak hit), 2 = solid hit. */
export function hitShape(shape: Shape, p: Point, tol: number, doc: Doc): 0 | 1 | 2 {
  if (shape.type === 'arrow') {
    const g = resolveArrow(shape, doc);
    if (distToPolyline(p, arrowPolyline(g)) <= tol + STROKE_WIDTH[shape.size] / 2) return 2;
    const label = arrowLabelBox(shape, g);
    return label && pointInShape({ ...label, type: 'text' } as BoxShape, p, 0) ? 2 : 0;
  }
  if (shape.type === 'draw') {
    if (!pointInShape(shape, p, tol + STROKE_WIDTH[shape.size])) return 0;
    const pts: Point[] = [];
    for (let i = 0; i < shape.points.length; i += 2) pts.push({ x: shape.x + shape.points[i], y: shape.y + shape.points[i + 1] });
    return distToPolyline(p, pts) <= tol + STROKE_WIDTH[shape.size] / 2 ? 2 : 0;
  }
  if (shape.type === 'rect' || shape.type === 'ellipse' || shape.type === 'diamond') {
    if (!pointInShape(shape, p, tol)) return 0;
    if (shape.fill !== 'none') return 2;
    const inset = tol + STROKE_WIDTH[shape.size];
    if (shape.w <= inset * 2 || shape.h <= inset * 2 || !pointInShape(shape, p, -inset)) return 2;
    if (shape.text) {
      const l = layoutText(shape.text, FONT_PX[shape.fontSize], labelWidth(shape));
      const c = boxCenter(shape);
      if (Math.abs(p.x - c.x) <= l.width / 2 + 4 && Math.abs(p.y - c.y) <= l.height / 2 + 2) return 2;
    }
    return 1;
  }
  return pointInShape(shape, p, tol) ? 2 : 0;
}

/** The shape under a point: the topmost solid hit, else the smallest hollow shape around the point. */
export function hitTest(doc: Doc, p: Point, tol = 4, skip?: (s: Shape) => boolean): Shape | null {
  const shapes = sortedShapes(doc);
  let weak: Shape | null = null;
  let weakArea = Infinity;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (skip?.(s)) continue;
    const h = hitShape(s, p, tol, doc);
    if (h === 2) return s;
    if (h === 1) {
      const b = s as BoxShape;
      if (b.w * b.h < weakArea) {
        weak = s;
        weakArea = b.w * b.h;
      }
    }
  }
  return weak;
}

/** Shapes touching a box (`contain`: only those fully inside). */
export function shapesInBox(doc: Doc, box: Box, contain = false): Shape[] {
  return sortedShapes(doc).filter((s) => {
    const b = shapeBox(s, doc);
    return contain ? boxContains(box, b) : boxesIntersect(box, b);
  });
}
