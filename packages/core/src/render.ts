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
  let body: string;
  if (s.type === 'ellipse') {
    body = `<ellipse cx="${n(s.x + s.w / 2)}" cy="${n(s.y + s.h / 2)}" rx="${n(s.w / 2)}" ry="${n(s.h / 2)}" ${paint}/>`;
  } else if (s.type === 'diamond') {
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    body = `<path d="M${n(cx)} ${n(s.y)}L${n(s.x + s.w)} ${n(cy)}L${n(cx)} ${n(s.y + s.h)}L${n(s.x)} ${n(cy)}Z" ${paint}/>`;
  } else {
    const r = Math.min(10, s.w / 4, s.h / 4);
    body = `<rect x="${n(s.x)}" y="${n(s.y)}" width="${n(s.w)}" height="${n(s.h)}" rx="${n(r)}" ${paint}/>`;
  }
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

function head(kind: Head, tip: Point, dir: Point, sw: number, color: string): string {
  if (kind === 'none') return '';
  if (kind === 'dot') return `<circle cx="${n(tip.x)}" cy="${n(tip.y)}" r="${n(sw * 1.3 + 2)}" fill="${color}"/>`;
  const len = 7 + sw * 2.6;
  const half = len * 0.46;
  const bx = tip.x - dir.x * len;
  const by = tip.y - dir.y * len;
  const p1 = `${n(bx - dir.y * half)} ${n(by + dir.x * half)}`;
  const p2 = `${n(bx + dir.y * half)} ${n(by - dir.x * half)}`;
  return `<path d="M${n(tip.x)} ${n(tip.y)}L${p1}L${p2}Z" fill="${color}" stroke="${color}" stroke-width="${n(Math.min(sw, 2))}" stroke-linejoin="round"/>`;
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
  const total = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y);
  // Stop the line inside the head so it does not poke through the tip.
  const cut = (kind: Head): number => (kind === 'arrow' ? Math.min((7 + sw * 2.6) * 0.7, total / 2.2) : 0);
  const a = { x: g.a.x - dirStart.x * cut(s.startHead), y: g.a.y - dirStart.y * cut(s.startHead) };
  const b = { x: g.b.x - dirEnd.x * cut(s.endHead), y: g.b.y - dirEnd.y * cut(s.endHead) };
  const d = g.curved ? `M${n(a.x)} ${n(a.y)}Q${n(g.c.x)} ${n(g.c.y)} ${n(b.x)} ${n(b.y)}` : `M${n(a.x)} ${n(a.y)}L${n(b.x)} ${n(b.y)}`;
  let out = `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  out += head(s.startHead, g.a, dirStart, sw, color) + head(s.endHead, g.b, dirEnd, sw, color);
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

function draw(s: DrawShape, ctx: ShapeRenderContext): string {
  const color = strokeColor(s.color, ctx.theme);
  const sw = STROKE_WIDTH[s.size] * 1.25;
  if (s.points.length <= 2 || (s.w === 0 && s.h === 0)) {
    return `<circle cx="${n(s.x + s.points[0])}" cy="${n(s.y + s.points[1])}" r="${n(sw * 0.7)}" fill="${color}"/>`;
  }
  return `<path d="${strokePath(s.points, s.x, s.y)}" fill="none" stroke="${color}" stroke-width="${n(sw)}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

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
