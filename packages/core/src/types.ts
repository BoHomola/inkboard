/** Named palette colors. Any `#rrggbb` hex string is accepted too. */
export const COLOR_NAMES = ['black', 'gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'violet', 'pink'] as const;
export type ColorName = (typeof COLOR_NAMES)[number];
export type Color = ColorName | `#${string}`;

export const FILLS = ['none', 'tint', 'solid'] as const;
/** `none`: outline only. `tint`: light wash of the color. `solid`: the color itself. */
export type Fill = (typeof FILLS)[number];

export const SIZES = ['s', 'm', 'l', 'xl'] as const;
/** Stroke width (for outlines, arrows, pen) or font size (for text). */
export type Size = (typeof SIZES)[number];

export const DASHES = ['solid', 'dashed', 'dotted'] as const;
export type Dash = (typeof DASHES)[number];

export const ALIGNS = ['left', 'center', 'right'] as const;
export type Align = (typeof ALIGNS)[number];

export const HEADS = ['none', 'arrow', 'dot'] as const;
export type Head = (typeof HEADS)[number];

export const SHAPE_TYPES = ['rect', 'ellipse', 'diamond', 'text', 'note', 'arrow', 'draw', 'image'] as const;
export type ShapeType = (typeof SHAPE_TYPES)[number];
export const GEO_TYPES = ['rect', 'ellipse', 'diamond'] as const;
export type GeoType = (typeof GEO_TYPES)[number];

interface Base {
  /** Unique within the board. Short and readable, e.g. `rect3`. */
  id: string;
  /** Stacking order; higher is on top. */
  z: number;
  color: Color;
}

/** A box: rectangle, ellipse or diamond, with an optional centered label. */
export interface GeoShape extends Base {
  type: GeoType;
  x: number;
  y: number;
  w: number;
  h: number;
  fill: Fill;
  /** Outline width. */
  size: Size;
  dash: Dash;
  text: string;
  fontSize: Size;
  align: Align;
}

/** Free text. Without `wrap` it is as wide as its longest line; with `wrap` it wraps at that width. */
export interface TextShape extends Base {
  type: 'text';
  x: number;
  y: number;
  /** Derived from the text; not settable. */
  w: number;
  /** Derived from the text; not settable. */
  h: number;
  text: string;
  fontSize: Size;
  align: Align;
  /** Wrap width in board units, or null to size to the text. */
  wrap: number | null;
}

/** A sticky note. Grows in height to fit its text. */
export interface NoteShape extends Base {
  type: 'note';
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  fontSize: Size;
  align: Align;
}

/** One end of an arrow: a free point, or bound to a shape (then x/y are only a fallback). */
export interface ArrowEnd {
  x: number;
  y: number;
  /** Id of the shape this end sticks to. */
  bind?: string;
}

/** An arrow or plain line (set both heads to `none`) between two points or shapes. */
export interface ArrowShape extends Base {
  type: 'arrow';
  from: ArrowEnd;
  to: ArrowEnd;
  /** Curvature: perpendicular offset of the curve's middle from the straight line. 0 is straight. */
  bend: number;
  size: Size;
  dash: Dash;
  startHead: Head;
  endHead: Head;
  /** Label drawn at the middle. */
  text: string;
  fontSize: Size;
}

/** A freehand stroke. */
export interface DrawShape extends Base {
  type: 'draw';
  x: number;
  y: number;
  /** Derived from points. */
  w: number;
  /** Derived from points. */
  h: number;
  /** Flat list x0,y0,x1,y1,… relative to x,y. */
  points: number[];
  /**
   * Optional pen pressure per point, 0…1 (as many values as points): the line is thicker where it is
   * higher. The browser records it from writing speed (or a real pen). Without it the renderer
   * estimates it from how far apart the points are.
   */
  pressure?: number[];
  size: Size;
}

/** A picture. `src` is `asset:<id>` (stored in the board database), a `data:image/…` URL or an http(s) URL. */
export interface ImageShape extends Base {
  type: 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  src: string;
  /** What the picture shows; this is what an agent reads in the text description. */
  alt: string;
}

export type Shape = GeoShape | TextShape | NoteShape | ArrowShape | DrawShape | ImageShape;
export type BoxShape = Exclude<Shape, ArrowShape>;

/** The whole board content. Plain JSON. */
export interface Doc {
  shapes: Record<string, Shape>;
}

/** The three operations every change is made of. */
export type Op =
  | { op: 'create'; shape: Shape }
  | { op: 'update'; id: string; props: Record<string, unknown> }
  | { op: 'delete'; id: string };

/** A shape as given by a caller: `type` plus any properties; everything else gets a default. */
export type ShapeInput = { type: ShapeType; id?: string } & Record<string, unknown>;

/** Operations as given by a caller (ids and defaults still missing). */
export type OpInput =
  | { op: 'create'; shape: ShapeInput | Shape }
  | { op: 'update'; id: string; props: Record<string, unknown> }
  | { op: 'delete'; id: string };

export type AuthorKind = 'human' | 'agent';

/** One entry of a board's history. */
export interface Revision {
  rev: number;
  author: string;
  kind: AuthorKind;
  /** ISO timestamp. */
  ts: string;
  /** Why, as given by the author (may be empty). */
  message: string;
  /** What changed, generated: `added rect "Ideas" (rect1); moved 2 shapes`. */
  summary: string;
  ops: Op[];
  /** Ops that undo this revision. */
  inverse: Op[];
  /**
   * Set on undo/redo/restore revisions. `undo.ptr` is the revision whose state this one returns to;
   * `undo.redo` the revisions a following redo would go forward to (last first).
   */
  meta?: { undo?: { ptr: number; redo: number[] }; restoreOf?: number };
}

export interface Point {
  x: number;
  y: number;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const emptyDoc = (): Doc => ({ shapes: {} });
