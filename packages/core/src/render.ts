import { GEO_PAD, NOTE_PAD, arrowLabelBox, docBounds, labelWidth, resolveArrow, shapeBox, sortedShapes } from './geometry.js';
import { FONT_FAMILY, FONT_PX, FONT_WEIGHT, STROKE_WIDTH, THEMES, dashArray, mix, noteColor, strokeColor, textOn, tintColor, type Theme, type ThemeName } from './style.js';
import { layoutText, measureText } from './text.js';
import type { ArrowShape, Box, Doc, DrawShape, GeoShape, Head, ImageShape, NoteShape, Point, Shape, TextShape } from './types.js';

export interface ShapeRenderContext {
  doc: Doc;
  theme: Theme;
  /** Turn an image `src` into something the renderer can load (a data: or http URL), or null for a placeholder. */
  resolveAsset?: (src: string) => string | null;
}

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const n = (v: number): string => (Math.round(v * 100) / 100).toString();

const FONT_ATTRS = `font-family="${esc(FONT_FAMILY)}" font-weight="${FONT_WEIGHT}" style="font-kerning:none;white-space:pre"`;

/** A small deterministic random generator: the same shape always wobbles the same way, everywhere. */
function seeded(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A hand-drawn edge from the current point to `b`: a curve that bows a little off the straight line. */
function wobble(a: Point, b: Point, rnd: () => number, strength = 1): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const amp = Math.min(3.2, 0.6 + len * 0.012) * strength;
  const nx = -dy / len;
  const ny = dx / len;
  const o1 = (rnd() - 0.5) * 2 * amp;
  const o2 = (rnd() - 0.5) * 2 * amp;
  return `C${n(a.x + dx * 0.33 + nx * o1)} ${n(a.y + dy * 0.33 + ny * o1)} ${n(a.x + dx * 0.67 + nx * o2)} ${n(a.y + dy * 0.67 + ny * o2)} ${n(b.x)} ${n(b.y)}`;
}

/** A closed, smooth, slightly irregular loop through points (Catmull-Rom as cubic curves). */
function closedLoop(pts: Point[]): string {
  const k = pts.length;
  let d = `M${n(pts[0].x)} ${n(pts[0].y)}`;
  for (let i = 0; i < k; i++) {
    const p0 = pts[(i - 1 + k) % k];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % k];
    const p3 = pts[(i + 2) % k];
    d += `C${n(p1.x + (p2.x - p0.x) / 6)} ${n(p1.y + (p2.y - p0.y) / 6)} ${n(p2.x - (p3.x - p1.x) / 6)} ${n(p2.y - (p3.y - p1.y) / 6)} ${n(p2.x)} ${n(p2.y)}`;
  }
  return d + 'Z';
}

function textLines(lines: string[], x: number, top: number, baseline: number, lineHeight: number, fontPx: number, fill: string, anchor: 'start' | 'middle' | 'end'): string {
  let out = `<g ${FONT_ATTRS} font-size="${n(fontPx)}" fill="${fill}" text-anchor="${anchor}">`;
  lines.forEach((line, i) => {
    if (line) out += `<text x="${n(x)}" y="${n(top + baseline + i * lineHeight)}" xml:space="preserve">${esc(line)}</text>`;
  });
  return out + '</g>';
}

function boxLabel(s: GeoShape | NoteShape, pad: number, fill: string): string {
  if (!s.text) return '';
  const fontPx = FONT_PX[s.fontSize];
  const avail = labelWidth(s);
  const l = layoutText(s.text, fontPx, avail);
  const cx = s.x + s.w / 2;
  const x = s.align === 'left' ? cx - avail / 2 : s.align === 'right' ? cx + avail / 2 : cx;
  void pad;
  return textLines(l.lines, x, s.y + s.h / 2 - l.height / 2, l.baseline, l.lineHeight, fontPx, fill, s.align === 'left' ? 'start' : s.align === 'right' ? 'end' : 'middle');
}

function geo(s: GeoShape, ctx: ShapeRenderContext): string {
  const stroke = strokeColor(s.color, ctx.theme);
  const sw = STROKE_WIDTH[s.size];
  const fill = s.fill === 'none' ? 'none' : s.fill === 'tint' ? tintColor(s.color, ctx.theme) : stroke;
  const dash = dashArray(s.dash, sw);
  const paint = `fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ''}`;
  const rnd = seeded(s.id);
  const jit = (v: number, amount = 1.2) => v + (rnd() - 0.5) * 2 * amount;
  let d: string;
  if (s.type === 'ellipse') {
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    const count = 12;
    const start = rnd() * Math.PI * 2;
    const pts: Point[] = [];
    for (let i = 0; i < count; i++) {
      const t = start + (i / count) * Math.PI * 2;
      const k = 1 + (rnd() - 0.5) * 0.035;
      pts.push({ x: cx + Math.cos(t) * (s.w / 2) * k, y: cy + Math.sin(t) * (s.h / 2) * k });
    }
    d = closedLoop(pts);
  } else if (s.type === 'diamond') {
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    const c: Point[] = [{ x: jit(cx), y: s.y }, { x: s.x + s.w, y: jit(cy) }, { x: jit(cx), y: s.y + s.h }, { x: s.x, y: jit(cy) }];
    d = `M${n(c[0].x)} ${n(c[0].y)}`;
    for (let i = 0; i < 4; i++) d += wobble(c[i], c[(i + 1) % 4], rnd);
    d += 'Z';
  } else {
    const r = Math.min(9, s.w / 4, s.h / 4);
    const x0 = s.x, y0 = s.y, x1 = s.x + s.w, y1 = s.y + s.h;
    // Corners: where each side starts and ends, with the corner point between them.
    const sides: [Point, Point, Point][] = [
      [{ x: x0 + r, y: jit(y0, 0.8) }, { x: x1 - r, y: jit(y0, 0.8) }, { x: x1, y: y0 }],
      [{ x: jit(x1, 0.8), y: y0 + r }, { x: jit(x1, 0.8), y: y1 - r }, { x: x1, y: y1 }],
      [{ x: x1 - r, y: jit(y1, 0.8) }, { x: x0 + r, y: jit(y1, 0.8) }, { x: x0, y: y1 }],
      [{ x: jit(x0, 0.8), y: y1 - r }, { x: jit(x0, 0.8), y: y0 + r }, { x: x0, y: y0 }],
    ];
    d = `M${n(sides[0][0].x)} ${n(sides[0][0].y)}`;
    sides.forEach(([from, to, corner], i) => {
      const next = sides[(i + 1) % 4][0];
      d += wobble(from, to, rnd) + `Q${n(corner.x)} ${n(corner.y)} ${n(next.x)} ${n(next.y)}`;
    });
    d += 'Z';
  }
  const body = `<path d="${d}" ${paint}/>`;
  return body + boxLabel(s, GEO_PAD, s.fill === 'solid' ? textOn(stroke) : stroke);
}

function note(s: NoteShape, ctx: ShapeRenderContext): string {
  const bg = noteColor(s.color, ctx.theme);
  const edge = mix(bg, '#000000', 0.86);
  return (
    `<rect x="${n(s.x + 1)}" y="${n(s.y + 3)}" width="${n(s.w - 2)}" height="${n(s.h)}" rx="5" fill="#000000" opacity="0.13"/>` +
    `<rect x="${n(s.x)}" y="${n(s.y)}" width="${n(s.w)}" height="${n(s.h)}" rx="4" fill="${bg}" stroke="${edge}" stroke-width="1"/>` +
    boxLabel(s, NOTE_PAD, textOn(bg))
  );
}

function textShape(s: TextShape, ctx: ShapeRenderContext): string {
  const fontPx = FONT_PX[s.fontSize];
  const l = layoutText(s.text, fontPx, s.wrap);
  const x = s.align === 'left' ? s.x : s.align === 'right' ? s.x + s.w : s.x + s.w / 2;
  return textLines(l.lines, x, s.y, l.baseline, l.lineHeight, fontPx, strokeColor(s.color, ctx.theme), s.align === 'left' ? 'start' : s.align === 'right' ? 'end' : 'middle');
}

function head(kind: Head, tip: Point, dir: Point, sw: number, color: string, rnd: () => number): string {
  if (kind === 'none') return '';
  if (kind === 'dot') return `<circle cx="${n(tip.x)}" cy="${n(tip.y)}" r="${n(sw * 1.3 + 2)}" fill="${color}"/>`;
  // Two quick strokes, like a hand-drawn arrowhead.
  const len = 9 + sw * 2.8;
  const wing = (side: number): string => {
    const spread = 0.5 + (rnd() - 0.5) * 0.12;
    const l = len * (1 + (rnd() - 0.5) * 0.16);
    const bx = tip.x - dir.x * l;
    const by = tip.y - dir.y * l;
    return `${n(bx - dir.y * l * spread * side)} ${n(by + dir.x * l * spread * side)}`;
  };
  return `<path d="M${wing(1)}L${n(tip.x)} ${n(tip.y)}L${wing(-1)}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function unit(from: Point, to: Point): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const l = Math.hypot(dx, dy) || 1;
  return { x: dx / l, y: dy / l };
}

function arrow(s: ArrowShape, ctx: ShapeRenderContext): string {
  const g = resolveArrow(s, ctx.doc);
  const color = strokeColor(s.color, ctx.theme);
  const sw = STROKE_WIDTH[s.size];
  const dash = dashArray(s.dash, sw);
  const dirEnd = unit(g.curved ? g.c : g.a, g.b);
  const dirStart = unit(g.curved ? g.c : g.b, g.a);
  const rnd = seeded(s.id);
  const d = g.curved ? `M${n(g.a.x)} ${n(g.a.y)}Q${n(g.c.x)} ${n(g.c.y)} ${n(g.b.x)} ${n(g.b.y)}` : `M${n(g.a.x)} ${n(g.a.y)}` + wobble(g.a, g.b, rnd, 0.8);
  let out = `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  out += head(s.startHead, g.a, dirStart, sw, color, rnd) + head(s.endHead, g.b, dirEnd, sw, color, rnd);
  const label = arrowLabelBox(s, g);
  if (label) {
    const fontPx = FONT_PX[s.fontSize];
    const l = layoutText(s.text, fontPx, 240);
    out += `<rect x="${n(label.x)}" y="${n(label.y)}" width="${n(label.w)}" height="${n(label.h)}" rx="5" fill="${ctx.theme.background}"/>`;
    out += textLines(l.lines, label.x + label.w / 2, label.y + 3, l.baseline, l.lineHeight, fontPx, color, 'middle');
  }
  return out;
}

/** Path data of a freehand stroke, smoothed through the midpoints. */
export function strokePath(points: number[], ox = 0, oy = 0): string {
  const px = (i: number) => ox + points[i * 2];
  const py = (i: number) => oy + points[i * 2 + 1];
  const count = points.length / 2;
  let d = `M${n(px(0))} ${n(py(0))}`;
  if (count === 2) return d + `L${n(px(1))} ${n(py(1))}`;
  for (let i = 1; i < count - 1; i++) {
    d += `Q${n(px(i))} ${n(py(i))} ${n((px(i) + px(i + 1)) / 2)} ${n((py(i) + py(i + 1)) / 2)}`;
  }
  return d + `L${n(px(count - 1))} ${n(py(count - 1))}`;
}

/** Pressure per point when none was recorded: closer points (slower hand) press harder. */
function estimatePressure(points: number[]): number[] {
  const count = points.length / 2;
  const gaps: number[] = [];
  for (let i = 1; i < count; i++) gaps.push(Math.hypot(points[i * 2] - points[i * 2 - 2], points[i * 2 + 1] - points[i * 2 - 1]));
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 1;
  const out: number[] = [];
  let p = 0.6;
  for (let i = 0; i < count; i++) {
    const gap = gaps[Math.min(i, gaps.length - 1)] ?? median;
    const target = Math.max(0.3, Math.min(0.85, 0.6 - 0.25 * (gap / median - 1)));
    p += (target - p) * 0.5;
    out.push(p);
  }
  return out;
}

/**
 * The outline of a pen stroke as SVG path data: a filled shape whose thickness follows the pressure
 * along the line, with round ends. `width` is the thickness at medium pressure.
 */
export function inkPath(points: number[], pressure: number[] | undefined, width: number, ox = 0, oy = 0): string {
  const count = points.length / 2;
  const pr = pressure && pressure.length === count ? pressure : estimatePressure(points);
  const radius = (p: number): number => (width / 2) * (0.42 + 1.05 * p);
  const P = (i: number): Point => ({ x: ox + points[i * 2], y: oy + points[i * 2 + 1] });
  if (count === 1) {
    const c = P(0);
    const r = radius(pr[0]);
    return `M${n(c.x - r)} ${n(c.y)}A${n(r)} ${n(r)} 0 1 0 ${n(c.x + r)} ${n(c.y)}A${n(r)} ${n(r)} 0 1 0 ${n(c.x - r)} ${n(c.y)}Z`;
  }
  // Sample the smoothed centre line (through the midpoints), carrying the radius along.
  const pts: (Point & { r: number })[] = [{ ...P(0), r: radius(pr[0]) }];
  if (count === 2) pts.push({ ...P(1), r: radius(pr[1]) });
  else {
    let from = P(0);
    let rFrom = radius(pr[0]);
    for (let i = 1; i < count - 1; i++) {
      const c = P(i);
      const nx = P(i + 1);
      const to = { x: (c.x + nx.x) / 2, y: (c.y + nx.y) / 2 };
      const rTo = (radius(pr[i]) + radius(pr[i + 1])) / 2;
      const steps = Math.max(1, Math.min(8, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / 4)));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const u = 1 - t;
        pts.push({ x: u * u * from.x + 2 * u * t * c.x + t * t * to.x, y: u * u * from.y + 2 * u * t * c.y + t * t * to.y, r: rFrom + (rTo - rFrom) * t });
      }
      from = to;
      rFrom = rTo;
    }
    pts.push({ ...P(count - 1), r: radius(pr[count - 1]) });
  }
  // Even the radius out a little so the edge has no steps.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < pts.length - 1; i++) pts[i].r = (pts[i - 1].r + pts[i].r * 2 + pts[i + 1].r) / 4;
  }
  const left: string[] = [];
  const right: string[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const hx = (-(b.y - a.y) / l) * pts[i].r;
    const hy = ((b.x - a.x) / l) * pts[i].r;
    left.push(`${n(pts[i].x + hx)} ${n(pts[i].y + hy)}`);
    right.push(`${n(pts[i].x - hx)} ${n(pts[i].y - hy)}`);
  }
  const r0 = n(pts[0].r);
  const r1 = n(pts[pts.length - 1].r);
  right.reverse();
  // Up one side, a half circle around the end, back the other side, a half circle around the start.
  return `M${left.join('L')}A${r1} ${r1} 0 0 0 ${right[0]}L${right.slice(1).join('L')}A${r0} ${r0} 0 0 0 ${left[0]}Z`;
}

function draw(s: DrawShape, ctx: ShapeRenderContext): string {
  const color = strokeColor(s.color, ctx.theme);
  const width = STROKE_WIDTH[s.size] * 1.9;
  // The thin stroke rounds off the corners of the outline at sharp turns.
  return `<path d="${inkPath(s.points, s.pressure, width, s.x, s.y)}" fill="${color}" stroke="${color}" stroke-width="${n(width * 0.18)}" stroke-linejoin="round"/>`;
}

/** Thickness of a pen stroke at medium pressure, for a stroke size. */
export const inkWidth = (size: DrawShape['size']): number => STROKE_WIDTH[size] * 1.9;

function image(s: ImageShape, ctx: ShapeRenderContext): string {
  const href = ctx.resolveAsset ? ctx.resolveAsset(s.src) : /^(data:image\/|https?:\/\/)/.test(s.src) ? s.src : null;
  if (href) {
    return `<image x="${n(s.x)}" y="${n(s.y)}" width="${n(s.w)}" height="${n(s.h)}" preserveAspectRatio="xMidYMid meet" href="${esc(href)}"/>`;
  }
  const c = ctx.theme.colors.gray;
  const label = s.alt || 'image';
  const fontPx = 13;
  const l = layoutText(label, fontPx, Math.max(s.w - 16, 20));
  return (
    `<rect x="${n(s.x)}" y="${n(s.y)}" width="${n(s.w)}" height="${n(s.h)}" rx="6" fill="${mix(c, ctx.theme.background, 0.14)}" stroke="${c}" stroke-width="1.5" stroke-dasharray="6 5"/>` +
    textLines(l.lines.slice(0, 3), s.x + s.w / 2, s.y + s.h / 2 - Math.min(l.height, l.lineHeight * 3) / 2, l.baseline, l.lineHeight, fontPx, c, 'middle')
  );
}

/** SVG markup of one shape, in board coordinates. The same markup is used on screen, in exports and in screenshots. */
export function shapeSvg(shape: Shape, ctx: ShapeRenderContext): string {
  switch (shape.type) {
    case 'rect':
    case 'ellipse':
    case 'diamond':
      return geo(shape, ctx);
    case 'note':
      return note(shape, ctx);
    case 'text':
      return textShape(shape, ctx);
    case 'arrow':
      return arrow(shape, ctx);
    case 'draw':
      return draw(shape, ctx);
    case 'image':
      return image(shape, ctx);
  }
}

export interface RenderOptions {
  theme?: ThemeName;
  /** Paint the background (default true). Pass a color to override, false for transparent. */
  background?: boolean | string;
  /** Space around the content, in board units (default 32). */
  padding?: number;
  /** Region of the board to render. Default: everything. */
  bounds?: Box;
  /** Only render these shapes. */
  only?: string[];
  /** Label every shape with its id: lets an agent match the picture to the shape list. */
  ids?: boolean;
  /** Draw a coordinate grid with axis labels: lets an agent read positions off the picture. */
  grid?: boolean;
  /** Output pixels per board unit (default 1). */
  scale?: number;
  resolveAsset?: (src: string) => string | null;
}

export interface RenderResult {
  svg: string;
  /** Output size in pixels. */
  width: number;
  height: number;
  /** The board region shown. */
  bounds: Box;
}

function gridLayer(view: Box, theme: Theme): string {
  const target = Math.max(view.w, view.h) / 12;
  const pow = 10 ** Math.floor(Math.log10(Math.max(target, 1)));
  const step = Math.max(10, [1, 2, 5, 10].map((k) => k * pow).find((s) => s >= target) ?? pow * 10);
  const label = mix(theme.ink, theme.background, 0.5);
  let out = `<g stroke="${theme.grid}" stroke-width="1" font-size="10" ${FONT_ATTRS} fill="${label}">`;
  for (let x = Math.ceil(view.x / step) * step; x <= view.x + view.w; x += step) {
    out += `<path d="M${x} ${n(view.y)}V${n(view.y + view.h)}"${x === 0 ? ` stroke="${mix(theme.ink, theme.background, 0.3)}"` : ''}/>`;
    out += `<text x="${x + 3}" y="${n(view.y + 11)}" stroke="none">${x}</text>`;
  }
  for (let y = Math.ceil(view.y / step) * step; y <= view.y + view.h; y += step) {
    out += `<path d="M${n(view.x)} ${y}H${n(view.x + view.w)}"${y === 0 ? ` stroke="${mix(theme.ink, theme.background, 0.3)}"` : ''}/>`;
    out += `<text x="${n(view.x + 3)}" y="${y - 3}" stroke="none">${y}</text>`;
  }
  return out + '</g>';
}

function idLabel(shape: Shape, doc: Doc): string {
  let p: Point;
  if (shape.type === 'arrow') {
    const g = resolveArrow(shape, doc);
    p = { x: g.mid.x + 6, y: g.mid.y + (shape.text ? 14 : 6) };
  } else {
    p = { x: shape.x, y: shape.y - 9 };
  }
  const w = measureText(shape.id, 10) + 8;
  return `<g><rect x="${n(p.x)}" y="${n(p.y)}" width="${n(w)}" height="14" rx="3" fill="#161a22" opacity="0.88"/><text x="${n(p.x + 4)}" y="${n(p.y + 10.5)}" font-size="10" ${FONT_ATTRS} fill="#ffffff">${esc(shape.id)}</text></g>`;
}

/** Render a document (or a part of it) to a standalone SVG string. Pure; works without a DOM. */
export function renderSvg(doc: Doc, opts: RenderOptions = {}): RenderResult {
  const theme = THEMES[opts.theme ?? 'light'];
  const pad = opts.padding ?? 32;
  const scale = opts.scale ?? 1;
  const only = opts.only ? new Set(opts.only) : null;
  const shapes = sortedShapes(doc).filter((s) => !only || only.has(s.id));
  const content = opts.bounds ?? docBounds(doc, shapes.map((s) => s.id));
  const empty = !content;
  const view: Box = content
    ? { x: Math.floor(content.x - pad), y: Math.floor(content.y - pad), w: Math.ceil(content.w + pad * 2), h: Math.ceil(content.h + pad * 2) }
    : { x: -200, y: -120, w: 400, h: 240 };
  const ctx: ShapeRenderContext = { doc, theme, resolveAsset: opts.resolveAsset };
  const width = Math.max(1, Math.round(view.w * scale));
  const height = Math.max(1, Math.round(view.h * scale));
  let body = '';
  const bg = opts.background === false ? null : typeof opts.background === 'string' ? opts.background : theme.background;
  if (bg) body += `<rect x="${view.x}" y="${view.y}" width="${view.w}" height="${view.h}" fill="${esc(bg)}"/>`;
  if (opts.grid) body += gridLayer(view, theme);
  for (const s of shapes) body += `<g data-id="${esc(s.id)}">${shapeSvg(s, ctx)}</g>`;
  if (opts.ids) for (const s of shapes) body += idLabel(s, doc);
  if (empty) {
    body += `<text x="0" y="5" text-anchor="middle" font-size="15" ${FONT_ATTRS} fill="${mix(theme.ink, theme.background, 0.4)}">empty board</text>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${view.x} ${view.y} ${view.w} ${view.h}">${body}</svg>`;
  return { svg, width, height, bounds: view };
}

export { shapeBox };
