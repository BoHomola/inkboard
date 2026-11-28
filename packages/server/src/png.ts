import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { FONT_NAME, renderSvg, type Doc, type RenderOptions } from '@inkslate/core';

let fontFiles: string[] | null = null;
function fonts(): string[] {
  if (!fontFiles) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const dir = [path.join(here, '../fonts'), path.join(here, '../../fonts')].find((d) => fs.existsSync(d));
    fontFiles = dir ? fs.readdirSync(dir).filter((f) => f.endsWith('.ttf')).map((f) => path.join(dir, f)) : [];
  }
  return fontFiles;
}

const MAX_SIDE = 8000;

export interface PngResult {
  png: Buffer;
  width: number;
  height: number;
  /** Board region shown. */
  bounds: { x: number; y: number; w: number; h: number };
}

/** Render a document to PNG without a browser (resvg + the bundled font). */
export function renderPng(doc: Doc, opts: RenderOptions = {}): PngResult {
  // resvg cannot decode WebP or fetch remote URLs: those show the placeholder (with the alt text)
  // instead of a blank area.
  const given = opts.resolveAsset;
  opts = {
    ...opts,
    resolveAsset: (src) => {
      const r = given ? given(src) : src;
      return r && r.startsWith('data:image/') && !r.startsWith('data:image/webp') ? r : null;
    },
  };
  let scale = opts.scale ?? 1;
  const probe = renderSvg(doc, { ...opts, scale: 1 });
  const side = Math.max(probe.width, probe.height);
  if (side * scale > MAX_SIDE) scale = MAX_SIDE / side;
  const r = scale === 1 ? probe : renderSvg(doc, { ...opts, scale });
  const resvg = new Resvg(r.svg, {
    font: { fontFiles: fonts(), loadSystemFonts: true, defaultFontFamily: FONT_NAME },
    fitTo: { mode: 'width', value: r.width },
  });
  const img = resvg.render();
  return { png: Buffer.from(img.asPng()), width: img.width, height: img.height, bounds: r.bounds };
}
