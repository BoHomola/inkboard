import { FONT_ADVANCES, FONT_ASCENT, FONT_DESCENT } from './font-metrics.js';
import { LINE_HEIGHT } from './style.js';

let table: Map<number, number> | null = null;
function advances(): Map<number, number> {
  if (!table) {
    table = new Map();
    for (const pair of FONT_ADVANCES.split(',')) {
      const i = pair.indexOf(':');
      table.set(parseInt(pair.slice(0, i), 36), parseInt(pair.slice(i + 1), 36) / 1000);
    }
  }
  return table;
}

function charWidth(cp: number): number {
  const w = advances().get(cp);
  if (w !== undefined) return w;
  if (cp < 0x20) return 0;
  // Unknown glyphs come from a fallback font: wide scripts and emoji are about 1em, the rest about 0.6em.
  if (cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) || cp >= 0x1f000)) return 1;
  if (cp >= 0x300 && cp <= 0x36f) return 0;
  return 0.62;
}

/**
 * Width of one line of text in board units. Uses the bundled font's advance widths, so the
 * result is the same in the browser and on the server (no DOM needed).
 */
export function measureText(text: string, fontPx: number): number {
  let w = 0;
  for (const ch of text) w += charWidth(ch.codePointAt(0)!);
  return w * fontPx;
}

export interface TextLayout {
  lines: string[];
  /** Width of the widest line. */
  width: number;
  height: number;
  lineHeight: number;
  /** Baseline of the first line, from the top. */
  baseline: number;
}

function breakWord(word: string, fontPx: number, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  let w = 0;
  for (const ch of word) {
    const cw = charWidth(ch.codePointAt(0)!) * fontPx;
    if (cur && w + cw > max) {
      out.push(cur);
      cur = '';
      w = 0;
    }
    cur += ch;
    w += cw;
  }
  if (cur) out.push(cur);
  return out;
}

/** Break text into lines: at newlines, and at `maxWidth` (if given) between words. */
export function layoutText(text: string, fontPx: number, maxWidth?: number | null): TextLayout {
  const lines: string[] = [];
  const max = maxWidth != null && maxWidth > 0 ? Math.max(maxWidth, fontPx) : null;
  for (const para of text.split('\n')) {
    if (max == null || measureText(para, fontPx) <= max) {
      lines.push(para);
      continue;
    }
    let cur = '';
    for (const token of para.split(/(\s+)/)) {
      if (!token) continue;
      if (measureText(cur + token, fontPx) <= max) {
        cur += token;
        continue;
      }
      if (/^\s+$/.test(token)) {
        // The space that overflows ends the line.
        lines.push(cur);
        cur = '';
        continue;
      }
      if (cur.trim()) lines.push(cur.replace(/\s+$/, ''));
      cur = '';
      if (measureText(token, fontPx) <= max) {
        cur = token;
      } else {
        const parts = breakWord(token, fontPx, max);
        cur = parts.pop() ?? '';
        lines.push(...parts);
      }
    }
    lines.push(cur.replace(/\s+$/, ''));
  }
  const lineHeight = fontPx * LINE_HEIGHT;
  let width = 0;
  for (const l of lines) width = Math.max(width, measureText(l, fontPx));
  return {
    lines,
    width,
    height: lines.length * lineHeight,
    lineHeight,
    baseline: (lineHeight - (FONT_ASCENT + FONT_DESCENT) * fontPx) / 2 + FONT_ASCENT * fontPx,
  };
}
