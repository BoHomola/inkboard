import type { Color, ColorName, Dash, Size } from './types.js';

export type ThemeName = 'light' | 'dark';

export interface Theme {
  name: ThemeName;
  background: string;
  /** Color of text on the canvas for `black`. */
  ink: string;
  grid: string;
  selection: string;
  colors: Record<ColorName, string>;
}

export const THEMES: Record<ThemeName, Theme> = {
  light: {
    name: 'light',
    background: '#fbfbf9',
    ink: '#1f2430',
    grid: '#e4e4de',
    selection: '#2f6fed',
    colors: {
      black: '#1f2430',
      gray: '#868e9c',
      red: '#e03e44',
      orange: '#ee7b12',
      yellow: '#e2a907',
      green: '#2c9a58',
      teal: '#0d96a3',
      blue: '#2f6fed',
      violet: '#7a59d9',
      pink: '#dc4a9b',
    },
  },
  dark: {
    name: 'dark',
    background: '#17181c',
    ink: '#e9eaee',
    grid: '#2a2c33',
    selection: '#6b9bff',
    colors: {
      black: '#e9eaee',
      gray: '#9aa1ad',
      red: '#f2686d',
      orange: '#f7964a',
      yellow: '#f0c13c',
      green: '#4fbf7d',
      teal: '#35b9c5',
      blue: '#6b9bff',
      violet: '#a48bf0',
      pink: '#ee78b8',
    },
  },
};

export const STROKE_WIDTH: Record<Size, number> = { s: 2, m: 3.5, l: 5.5, xl: 9 };
export const FONT_PX: Record<Size, number> = { s: 14, m: 19, l: 27, xl: 42 };
export const LINE_HEIGHT = 1.3;
/** Name of the bundled handwriting font. */
export const FONT_NAME = 'Shantell Sans';
export const FONT_FAMILY = `"${FONT_NAME}", "Comic Sans MS", "Segoe Print", cursive, sans-serif`;
/** Nominal: the bundled face is a single, fairly bold instance. */
export const FONT_WEIGHT = 400;

const HEX = /^#[0-9a-fA-F]{6}$/;
export const isHex = (c: unknown): c is `#${string}` => typeof c === 'string' && HEX.test(c);

function parse(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}
/** Mix `a` into `b`: t=1 gives a, t=0 gives b. */
export function mix(a: string, b: string, t: number): string {
  const pa = parse(a);
  const pb = parse(b);
  return '#' + pa.map((v, i) => Math.round(v * t + pb[i] * (1 - t)).toString(16).padStart(2, '0')).join('');
}
export function luminance(hex: string): number {
  const [r, g, b] = parse(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The stroke/text color for a shape color. */
export function strokeColor(color: Color, theme: Theme): string {
  if (isHex(color)) return color.toLowerCase();
  return theme.colors[color as ColorName] ?? theme.colors.black;
}
/** The light wash used by fill `tint`. */
export function tintColor(color: Color, theme: Theme): string {
  return mix(strokeColor(color, theme), theme.background, theme.name === 'dark' ? 0.24 : 0.16);
}
/** A readable text color on top of `bg`. */
export function textOn(bg: string): string {
  return luminance(bg) > 0.42 ? '#1f2430' : '#ffffff';
}
/** Sticky note paper color. */
export function noteColor(color: Color, theme: Theme): string {
  const base = color === 'black' ? (theme.name === 'dark' ? '#3a3d47' : '#f1f1ee') : strokeColor(color, theme);
  if (color === 'black') return base;
  return theme.name === 'dark' ? mix(base, '#17181c', 0.55) : mix(base, '#ffffff', 0.38);
}
export function dashArray(dash: Dash, width: number): string | null {
  if (dash === 'dashed') return `${width * 3.2} ${width * 2.6}`;
  if (dash === 'dotted') return `0.01 ${width * 2.2}`;
  return null;
}
