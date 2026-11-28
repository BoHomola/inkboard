import { FONT_FAMILY, FONT_NAME, FONT_WEIGHT, renderSvg, type Doc, type RenderOptions, type ThemeName } from '@inkslate/core';

/** Ramer–Douglas–Peucker on a flat x,y list. `extra` (one value per point) is thinned alongside into `extraOut`. */
export function simplify(points: number[], epsilon: number, extra?: number[], extraOut?: number[]): number[] {
  const n = points.length / 2;
  if (n <= 2) {
    if (extra && extraOut) extraOut.push(...extra);
    return points;
  }
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = points[a * 2], ay = points[a * 2 + 1], bx = points[b * 2], by = points[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    let max = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      // A closed loop starts and ends at the same point: measure from that point, not from a zero-length line.
      const d = len < 1e-6 ? Math.hypot(points[i * 2] - ax, points[i * 2 + 1] - ay) : Math.abs((points[i * 2] - ax) * dy - (points[i * 2 + 1] - ay) * dx) / len;
      if (d > max) { max = d; idx = i; }
    }
    if (idx >= 0 && max > epsilon) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    out.push(points[i * 2], points[i * 2 + 1]);
    extraOut?.push(extra![i]);
  }
  return out;
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = () => rej(r.error ?? new Error('could not read file'));
    r.readAsDataURL(blob);
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('could not load image'));
    img.src = url;
  });
}

/** Read an image file as a data URL (downscaled to at most `max` pixels on its long side) with its size. */
export async function fileToEmbeddedImage(file: Blob, max = 1600): Promise<{ src: string; w: number; h: number }> {
  const url = await blobToDataUrl(file);
  const img = await loadImage(url);
  const w = img.naturalWidth || 240;
  const h = img.naturalHeight || 180;
  if (file.type === 'image/svg+xml' || file.type === 'image/gif' || Math.max(w, h) <= max) return { src: url, w, h };
  const k = max / Math.max(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * k);
  canvas.height = Math.round(h * k);
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return { src: canvas.toDataURL(type, 0.9), w: canvas.width, h: canvas.height };
}

/** The @font-face rules of the bundled font, as loaded in this page (so exports look the same anywhere). */
function fontFaceCss(): string {
  let css = '';
  try {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of Array.from(rules)) {
        if (rule.type === CSSRule.FONT_FACE_RULE && rule.cssText.includes(FONT_NAME) && rule.cssText.includes('data:')) css += rule.cssText;
      }
    }
  } catch { /* no access to style sheets */ }
  return css;
}

export interface ExportOptions {
  theme?: ThemeName;
  /** Only these shapes. */
  only?: string[];
  background?: boolean;
  resolveAsset?: (src: string) => string | null;
}

/** A self-contained SVG of the document: images inlined as data URLs, font embedded. */
export async function exportSvgString(doc: Doc, opts: ExportOptions = {}): Promise<{ svg: string; width: number; height: number }> {
  const inlined = new Map<string, string>();
  for (const s of Object.values(doc.shapes)) {
    if (s.type !== 'image' || inlined.has(s.src)) continue;
    const url = opts.resolveAsset ? opts.resolveAsset(s.src) : /^(data:image\/|https?:\/\/)/.test(s.src) ? s.src : null;
    if (!url) continue;
    if (url.startsWith('data:')) {
      inlined.set(s.src, url);
      continue;
    }
    try {
      const res = await fetch(url);
      if (res.ok) inlined.set(s.src, await blobToDataUrl(await res.blob()));
    } catch { /* placeholder */ }
  }
  const ro: RenderOptions = { theme: opts.theme, only: opts.only, background: opts.background, resolveAsset: (src) => inlined.get(src) ?? null };
  const r = renderSvg(doc, ro);
  const font = fontFaceCss();
  const svg = font ? r.svg.replace(/^(<svg[^>]*>)/, `$1<defs><style>${font.replace(/</g, '')}</style></defs>`) : r.svg;
  return { svg, width: r.width, height: r.height };
}

export async function exportPngBlob(doc: Doc, opts: ExportOptions & { scale?: number } = {}): Promise<Blob> {
  const { svg, width, height } = await exportSvgString(doc, opts);
  const scale = Math.min(opts.scale ?? 2, 8000 / Math.max(width, height));
  const img = await loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.font = `${FONT_WEIGHT} 16px ${FONT_FAMILY}`;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG export failed'))), 'image/png'));
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const CLIP_MARK = 'inkslate/shapes';
