import {
  BoardStore, FONT_FAMILY, arrowLabelBox, inkPath, inkWidth, FONT_PX, SHAPE_PROPS, THEMES, applyOps, boundShape, boxCenter, connectBoard, docBounds, hitTest, labelWidth, layoutText,
  moveOps, noteColor, r2, randomId, resolveArrow, shapeBox, shapeSvg, shapesInBox, sortedShapes, strokeColor, strokePath, textOn, STROKE_WIDTH,
  type ArrowEnd, type ArrowShape, type BoardConnection, type Box, type BoxShape, type Doc, type OpInput, type Point, type Shape, type ShapeInput, type ThemeName,
} from '@inkslate/core';
import {
  forwardRef, memo, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type PointerEvent as RPointerEvent, type ReactElement,
} from 'react';
import { ActionBar, Banner, HistoryPanel, StylePanel, ToolRail, ZoomBar, type StyleState, type Tool } from './panels.js';
import { CLIP_MARK, download, exportPngBlob, exportSvgString, fileToEmbeddedImage, simplify } from './util.js';

export interface InkslateProps {
  /** A local, in-memory board. Ignored when `connection` or `url` is given. */
  store?: BoardStore;
  /** A live board from `connectBoard()`. The caller owns it (and closes it). */
  connection?: BoardConnection;
  /** Convenience: base URL of an inkslate server. With `board`, the component connects and disconnects itself. */
  url?: string;
  /** Board id on the server (with `url`). */
  board?: string;
  /** Name recorded on every revision this user makes (with `url`). */
  author?: string;
  theme?: ThemeName;
  /** Look but don't touch: panning, zooming and export still work. */
  readOnly?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Problems worth telling the user (rejected change, failed upload). */
  onError?: (message: string) => void;
  /** Show the history button and panel. Default: true when connected to a server. */
  showHistory?: boolean;
  /** Take keyboard focus on mount (for full-page use). Otherwise the board takes it on first pointer contact. */
  autoFocus?: boolean;
}

/** What the `ref` of `<Inkslate>` gives you. */
export interface InkslateHandle {
  /** The store behind the board (document, commit, undo). */
  readonly store: BoardStore;
  zoomToFit(): void;
  /** PNG of the whole board (or the given shapes) at 2x. */
  exportPng(only?: string[]): Promise<Blob>;
  /** Self-contained SVG of the whole board (or the given shapes). */
  exportSvg(only?: string[]): Promise<string>;
  getSelection(): string[];
  setSelection(ids: string[]): void;
}

interface Camera {
  x: number;
  y: number;
  z: number;
}

type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; cam: Camera }
  | { kind: 'pinch'; d: number; cx: number; cy: number; cam: Camera }
  | { kind: 'move'; start: Point; ids: string[]; doc: Doc; moved: boolean; clicked: string | null; wasSelected: boolean; shift: boolean }
  | { kind: 'marquee'; start: Point; base: string[] }
  | { kind: 'resize'; handle: HandleId; box: Box; ids: string[]; doc: Doc; start: Point; moved: boolean }
  | { kind: 'end'; id: string; end: 'from' | 'to'; start: Point; moved: boolean }
  | { kind: 'bend'; id: string; start: Point; moved: boolean }
  | { kind: 'create'; type: 'rect' | 'ellipse' | 'diamond' | 'note'; start: Point; id: string; shape: ShapeInput | null }
  | { kind: 'arrow'; from: ArrowEnd; id: string; line: boolean; shape: ShapeInput | null }
  | { kind: 'pen'; points: number[]; pressure: number[]; t: number }
  | { kind: 'erase'; ids: Set<string> };

interface Editing {
  id: string;
  /** Set when the shape does not exist yet (created on finish). */
  draft: ShapeInput | null;
  text: string;
  original: string;
}

interface Overlay {
  marquee?: Box;
  pen?: number[];
  penPressure?: number[];
  erasing?: string[];
  bindTarget?: string;
}

const HANDLES: HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const normBox = (a: Point, b: Point): Box => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
const hasText = (s: Shape): boolean => s.type !== 'draw' && s.type !== 'image';

const ShapeView = memo(
  function ShapeView({ shape, doc, theme, resolveAsset, faded }: { shape: Shape; doc: Doc; theme: ThemeName; resolveAsset: (src: string) => string | null; faded: boolean; dep: unknown }) {
    const html = shapeSvg(shape, { doc, theme: THEMES[theme], resolveAsset });
    return <g data-shape={shape.id} opacity={faded ? 0.25 : undefined} dangerouslySetInnerHTML={{ __html: html }} />;
  },
  (a, b) => a.shape === b.shape && a.theme === b.theme && a.faded === b.faded && a.dep === b.dep && a.resolveAsset === b.resolveAsset,
);

/**
 * The whiteboard. Fills its container; give the container a size.
 *
 * ```tsx
 * import { Inkslate } from '@inkslate/react';
 * import '@inkslate/react/style.css';
 * <div style={{ height: 600 }}><Inkslate url="https://boards.example.com" board="roadmap" author="Bo" /></div>
 * ```
 */
export const Inkslate = forwardRef<InkslateHandle, InkslateProps>(function Inkslate(props, ref): ReactElement {
  const theme: ThemeName = props.theme ?? 'light';
  const pal = THEMES[theme];

  // ── store / connection ────────────────────────────────────────────────────
  const [ownConn, setOwnConn] = useState<BoardConnection | null>(null);
  const onErrorRef = useRef(props.onError);
  onErrorRef.current = props.onError;
  const [toast, setToast] = useState<string | null>(null);
  const report = useCallback((msg: string) => {
    setToast(msg);
    onErrorRef.current?.(msg);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (props.connection || !props.url || !props.board) {
      setOwnConn(null);
      return;
    }
    const c = connectBoard({ url: props.url, board: props.board, author: props.author, kind: 'human', onError: report });
    setOwnConn(c);
    return () => c.close();
  }, [props.connection, props.url, props.board, props.author, report]);
  const conn = props.connection ?? ownConn;
  const localStore = useMemo(() => new BoardStore(), []);
  const store = conn?.store ?? props.store ?? localStore;
  useSyncExternalStore(store.subscribe, () => store.version, () => store.version);

  // ── state ─────────────────────────────────────────────────────────────────
  const rootRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const patternId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCamState] = useState<Camera>({ x: 80, y: 80, z: 1 });
  const camRef = useRef(cam);
  const setCam = useCallback((c: Camera) => {
    camRef.current = c;
    setCamState(c);
  }, []);
  const [tool, setTool] = useState<Tool>('select');
  const [selection, setSelection] = useState<string[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [overlay, setOverlay] = useState<Overlay>({});
  const [viewing, setViewing] = useState<{ rev: number; doc: Doc } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [styles, setStyles] = useState<StyleState>({ color: 'black', noteColor: 'yellow', fill: 'none', size: 'm', dash: 'solid', fontSize: 'm', align: 'center', startHead: 'none', endHead: 'arrow' });
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  const clipboard = useRef<Shape[]>([]);
  const pointerIn = useRef({ x: 0, y: 0, inside: false });
  /** When the middle button was last released: Linux browsers paste the selection on that click, but here it pans. */
  const middleUp = useRef(-1e9);
  const fitted = useRef<BoardStore | null>(null);

  const readOnly = !!props.readOnly || !!viewing;
  const doc = viewing?.doc ?? store.doc;
  const sel = useMemo(() => selection.filter((id) => doc.shapes[id]), [selection, doc]);
  const compact = size.w > 0 && size.w < 640;
  const showHistory = (props.showHistory ?? true) && !!conn;

  const resolveAsset = useMemo(() => {
    const c = conn;
    return (src: string): string | null => (c ? c.assetUrl(src) : /^(data:image\/|https?:\/\/)/.test(src) ? src : null);
  }, [conn]);

  // Everything handlers need, always current.
  const S = useRef({ doc, sel, tool, styles, editing, readOnly, store, conn, size, spaceDown, viewing, theme });
  S.current = { doc, sel, tool, styles, editing, readOnly, store, conn, size, spaceDown, viewing, theme };

  // ── coordinates ───────────────────────────────────────────────────────────
  const localPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const toBoard = (p: Point, c = camRef.current): Point => ({ x: (p.x - c.x) / c.z, y: (p.y - c.y) / c.z });
  const viewCenter = (): Point => toBoard({ x: S.current.size.w / 2, y: S.current.size.h / 2 });

  const zoomAt = useCallback((p: Point, z: number) => {
    const c = camRef.current;
    const nz = clamp(z, 0.1, 8);
    const b = { x: (p.x - c.x) / c.z, y: (p.y - c.y) / c.z };
    setCam({ x: p.x - b.x * nz, y: p.y - b.y * nz, z: nz });
  }, [setCam]);

  const zoomToFit = useCallback(() => {
    const { doc: d, size: sz } = S.current;
    const b = docBounds(d);
    if (!b || !sz.w) {
      setCam({ x: sz.w / 2 || 80, y: sz.h / 2 || 80, z: 1 });
      return;
    }
    const padX = sz.w < 640 ? 24 : 96;
    const padY = sz.w < 640 ? 90 : 72;
    const z = clamp(Math.min((sz.w - padX * 2) / Math.max(b.w, 1), (sz.h - padY * 2) / Math.max(b.h, 1)), 0.1, 1.5);
    setCam({ x: sz.w / 2 - (b.x + b.w / 2) * z, y: sz.h / 2 - (b.y + b.h / 2) * z, z });
  }, [setCam]);

  useLayoutEffect(() => {
    const el = rootRef.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (props.autoFocus) rootRef.current?.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Fit once per board when it has loaded.
  const loaded = !conn || store.status === 'live' || store.rev > 0;
  useEffect(() => {
    if (!size.w || !loaded || fitted.current === store) return;
    fitted.current = store;
    zoomToFit();
  }, [size.w, loaded, store, zoomToFit]);

  useEffect(() => {
    setSelection([]);
    setEditing(null);
    setViewing(null);
  }, [store]);

  // ── text editing ──────────────────────────────────────────────────────────
  const editOps = (e: Editing, text: string): OpInput[] => {
    if (e.draft) return text.trim() || e.draft.type !== 'text' ? [{ op: 'create', shape: { ...e.draft, id: e.id, text } }] : [];
    return [{ op: 'update', id: e.id, props: { text } }];
  };
  const finishEditing = useCallback((cancel = false, refocus = false) => {
    const e = S.current.editing;
    if (!e) return;
    S.current.editing = null; // re-entrant calls (blur while finishing) must see it gone
    setEditing(null);
    if (e.draft?.type === 'text') setTool('select');
    const st = S.current.store;
    const text = cancel ? e.original : e.text;
    const existing = st.committedDoc.shapes[e.id];
    // Only take the keyboard back when the user finished with a key; never when focus went elsewhere.
    if (refocus) rootRef.current?.focus({ preventScroll: true });
    if ((cancel && e.draft) || (!e.draft && text === e.original)) {
      // Nothing typed: commit nothing (the text may have changed underneath meanwhile).
      st.preview(null);
      return;
    }
    if (!e.draft && existing?.type === 'text' && !text.trim()) {
      st.commit([{ op: 'delete', id: e.id }]);
      setSelection([]);
      return;
    }
    const ops = editOps(e, text.replace(/\s+$/, ''));
    if (!ops.length) st.preview(null);
    else if (st.commit(ops).length || e.draft) setSelection([e.id]);
  }, []);

  const startEditing = useCallback((shape: Shape | null, draft?: ShapeInput) => {
    if (S.current.readOnly) return;
    if (draft) {
      const id = randomId(draft.type + '_');
      const e: Editing = { id, draft, text: '', original: '' };
      S.current.store.preview([{ op: 'create', shape: { ...draft, id, text: draft.type === 'text' ? ' ' : '' } }]);
      setEditing(e);
      setSelection([]);
    } else if (shape && hasText(shape)) {
      const t = (shape as { text: string }).text;
      setEditing({ id: shape.id, draft: null, text: t, original: t });
      setSelection([shape.id]);
    }
  }, []);

  useEffect(() => {
    if (!editing) return;
    const el = textRef.current;
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
      if (!editing.draft) el.select();
    }
  }, [editing?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // When a focused control inside the board disappears (a panel closes), keep the keyboard on the board.
  const lastFocus = useRef<Element | null>(null);
  useEffect(() => {
    const el = lastFocus.current;
    if (el && !el.isConnected) {
      lastFocus.current = null;
      if (document.activeElement === document.body || !document.activeElement) rootRef.current?.focus({ preventScroll: true });
    }
  });

  // ── style ─────────────────────────────────────────────────────────────────
  const styleFor = (type: Shape['type'], line = false): Record<string, unknown> => {
    const s = S.current.styles;
    switch (type) {
      case 'rect':
      case 'ellipse':
      case 'diamond':
        return { color: s.color, fill: s.fill, size: s.size, dash: s.dash, fontSize: s.fontSize, align: s.align };
      case 'text':
        return { color: s.color, fontSize: s.fontSize };
      case 'note':
        return { color: s.noteColor, fontSize: s.fontSize };
      case 'arrow':
        return { color: s.color, size: s.size, dash: s.dash, startHead: line ? 'none' : s.startHead, endHead: line ? 'none' : s.endHead };
      case 'draw':
        return { color: s.color, size: s.size };
      default:
        return {};
    }
  };

  const applyStyle = useCallback((key: string, value: string) => {
    const { sel: ids, doc: d, store: st, tool: t } = S.current;
    const onlyNotes = ids.length ? ids.every((id) => d.shapes[id]?.type === 'note') : t === 'note';
    setStyles((s) => (key === 'color' && onlyNotes ? { ...s, noteColor: value as StyleState['noteColor'] } : { ...s, [key]: value }));
    if (S.current.readOnly || !ids.length) return;
    const ops: OpInput[] = [];
    for (const id of ids) {
      const s = d.shapes[id];
      if (s && SHAPE_PROPS[s.type].includes(key)) ops.push({ op: 'update', id, props: { [key]: value } });
    }
    if (ops.length) st.commit(ops);
  }, []);

  // ── actions ───────────────────────────────────────────────────────────────
  const deleteSelection = useCallback(() => {
    const { sel: ids, store: st } = S.current;
    if (S.current.readOnly || !ids.length) return;
    st.commit(ids.map((id) => ({ op: 'delete', id })));
    setSelection([]);
  }, []);

  const pasteShapes = useCallback((shapes: Shape[], at?: Point) => {
    const { store: st } = S.current;
    if (S.current.readOnly || !shapes.length) return;
    const tmp: Doc = { shapes: Object.fromEntries(shapes.map((s) => [s.id, s])) };
    const b = docBounds(tmp);
    if (!b) return;
    const target = at ?? { x: b.x + b.w / 2 + 24, y: b.y + b.h / 2 + 24 };
    const dx = r2(target.x - (b.x + b.w / 2));
    const dy = r2(target.y - (b.y + b.h / 2));
    const ids = new Map(shapes.map((s) => [s.id, randomId(s.type + '_')]));
    const ordered = [...shapes].sort((a, c) => Number(a.type === 'arrow') - Number(c.type === 'arrow') || a.z - c.z);
    const ops: OpInput[] = ordered.map((s) => {
      const { z: _z, ...rest } = s as Shape & Record<string, unknown>;
      void _z;
      const copy: Record<string, unknown> = { ...rest, id: ids.get(s.id)! };
      if (s.type === 'arrow') {
        const g = resolveArrow(s, tmp);
        const end = (e: ArrowEnd, p: Point): ArrowEnd => (e.bind && ids.has(e.bind) ? { x: 0, y: 0, bind: ids.get(e.bind)! } : { x: r2((e.bind ? p.x : e.x) + dx), y: r2((e.bind ? p.y : e.y) + dy) });
        copy.from = end(s.from, g.a);
        copy.to = end(s.to, g.b);
      } else {
        copy.x = r2(s.x + dx);
        copy.y = r2(s.y + dy);
        if (s.type === 'text' || s.type === 'draw') {
          delete copy.w;
          delete copy.h;
        }
      }
      return { op: 'create', shape: copy as ShapeInput };
    });
    const applied = st.commit(ops);
    setSelection(applied.flatMap((o) => (o.op === 'create' ? [o.shape.id] : [])));
    setTool('select');
  }, []);

  /**
   * Make pasted images usable on this board: an image stored on another board's server is fetched and
   * stored here (uploaded, or embedded when there is no server). Images that cannot be fetched are dropped.
   */
  const adoptImages = useCallback(async (shapes: Shape[], assets: Record<string, string>): Promise<Shape[]> => {
    const { conn: c } = S.current;
    const done = new Map<string, string | null>();
    const out: Shape[] = [];
    let lost = 0;
    for (const s of shapes) {
      if (s.type !== 'image' || !s.src.startsWith('asset:')) {
        out.push(s);
        continue;
      }
      if (!done.has(s.src)) {
        const from = assets[s.src];
        const here = c ? c.assetUrl(s.src) : null;
        if (from && here && new URL(here, document.baseURI).href === from) done.set(s.src, s.src);
        else if (!from) done.set(s.src, null);
        else {
          try {
            const res = await fetch(from);
            if (!res.ok) throw new Error(String(res.status));
            const blob = await res.blob();
            done.set(s.src, (c ? await c.uploadImage(blob) : await fileToEmbeddedImage(blob)).src);
          } catch {
            done.set(s.src, null);
          }
        }
      }
      const src = done.get(s.src);
      if (src) out.push({ ...s, src });
      else lost++;
    }
    if (lost) report(`${lost === 1 ? 'An image' : `${lost} images`} could not be copied from the other board and ${lost === 1 ? 'was' : 'were'} left out.`);
    return out;
  }, [report]);

  const copySelection = useCallback((): Shape[] => {
    const { sel: ids, doc: d } = S.current;
    const set = new Set(ids);
    // Unbind ends whose shape is not copied, keeping where they pointed.
    const shapes = ids.map((id) => {
      const s = d.shapes[id];
      if (s.type !== 'arrow') return s;
      const g = resolveArrow(s, d);
      const fix = (e: ArrowEnd, p: Point): ArrowEnd => (e.bind && !set.has(e.bind) ? { x: r2(p.x), y: r2(p.y) } : e);
      return { ...s, from: fix(s.from, g.a), to: fix(s.to, g.b) };
    });
    clipboard.current = shapes;
    return shapes;
  }, []);

  const addImages = useCallback(async (files: Blob[], at?: Point) => {
    const { store: st, conn: c } = S.current;
    if (S.current.readOnly) return;
    let p = at ?? viewCenter();
    const created: string[] = [];
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      try {
        const img = c ? await c.uploadImage(file) : await fileToEmbeddedImage(file);
        const k = Math.min(1, 480 / Math.max(img.w, 1), 480 / Math.max(img.h, 1));
        const w = Math.max(8, Math.round(img.w * k));
        const h = Math.max(8, Math.round(img.h * k));
        const id = randomId('image_');
        st.commit([{ op: 'create', shape: { type: 'image', id, x: r2(p.x - w / 2), y: r2(p.y - h / 2), w, h, src: img.src, alt: (file as File).name ?? '' } }]);
        created.push(id);
        p = { x: p.x + 24, y: p.y + 24 };
      } catch (e) {
        report(`Could not add image: ${(e as Error).message}`);
      }
    }
    if (created.length) {
      setSelection(created);
      setTool('select');
    }
  }, [report]); // eslint-disable-line react-hooks/exhaustive-deps

  const reorder = useCallback((front: boolean) => {
    const { sel: ids, doc: d, store: st } = S.current;
    if (S.current.readOnly || !ids.length) return;
    const zs = Object.values(d.shapes).map((s) => s.z);
    const edge = front ? Math.max(...zs) : Math.min(...zs);
    const mine = ids.map((id) => d.shapes[id]).sort((a, b) => a.z - b.z);
    st.commit(mine.map((s, i) => ({ op: 'update', id: s.id, props: { z: front ? edge + 1 + i : edge - mine.length + i } })));
  }, []);

  const doExport = useCallback(async (kind: 'png' | 'svg' | 'copy') => {
    const { doc: d, sel: ids, theme: th } = S.current;
    const only = ids.length ? ids : undefined;
    try {
      if (kind === 'svg') {
        const { svg } = await exportSvgString(d, { theme: th, only, resolveAsset });
        download(new Blob([svg], { type: 'image/svg+xml' }), 'board.svg');
      } else {
        const blob = await exportPngBlob(d, { theme: th, only, resolveAsset });
        if (kind === 'png') download(blob, 'board.png');
        else await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      }
    } catch (e) {
      report(`Export failed: ${(e as Error).message}`);
    }
  }, [resolveAsset, report]);

  useImperativeHandle(ref, () => ({
    get store() {
      return S.current.store;
    },
    zoomToFit,
    exportPng: (only) => exportPngBlob(S.current.doc, { theme: S.current.theme, only, resolveAsset }),
    exportSvg: async (only) => (await exportSvgString(S.current.doc, { theme: S.current.theme, only, resolveAsset })).svg,
    getSelection: () => [...S.current.sel],
    setSelection: (ids) => setSelection(ids),
  }), [zoomToFit, resolveAsset]);

  // ── pointer gestures ──────────────────────────────────────────────────────
  const bindTargetAt = (p: Point, skipId: string): BoxShape | null => {
    const s = hitTest(S.current.doc, p, 6 / camRef.current.z, (x) => x.type === 'arrow' || x.type === 'draw' || x.id === skipId);
    return s as BoxShape | null;
  };

  const cancelGesture = () => {
    const g = gesture.current;
    gesture.current = null;
    if (g && g.kind !== 'pan' && g.kind !== 'pinch') S.current.store.preview(null);
    setOverlay({});
  };

  const onPointerDown = (e: RPointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'mouse' && e.button === 2) return;
    const sp = localPoint(e);
    pointers.current.set(e.pointerId, sp);
    try {
      svgRef.current!.setPointerCapture(e.pointerId);
    } catch { /* pointer already gone */ }
    if (S.current.editing) {
      finishEditing();
      if (S.current.tool === 'text') {
        setTool('select');
        return;
      }
    }
    rootRef.current?.focus({ preventScroll: true });
    if (pointers.current.size === 2) {
      cancelGesture();
      const [a, b] = [...pointers.current.values()];
      gesture.current = { kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, cam: camRef.current };
      return;
    }
    if (pointers.current.size > 2) return;
    const { tool: t, doc: d, sel: ids, store: st } = S.current;
    const p = toBoard(sp);
    const z = camRef.current.z;
    if (e.button === 1 || S.current.spaceDown || t === 'hand' || (S.current.readOnly && t !== 'select')) {
      gesture.current = { kind: 'pan', sx: sp.x, sy: sp.y, cam: camRef.current };
      return;
    }
    if (S.current.readOnly) {
      gesture.current = { kind: 'pan', sx: sp.x, sy: sp.y, cam: camRef.current };
      return;
    }
    const tol = (e.pointerType === 'touch' ? 12 : 5) / z;
    if (t === 'select') {
      const h = (e.target as Element).closest?.('[data-handle]')?.getAttribute('data-handle');
      if (h && ids.length) {
        if (h === 'from' || h === 'to') gesture.current = { kind: 'end', id: ids[0], end: h, start: p, moved: false };
        else if (h === 'bend') gesture.current = { kind: 'bend', id: ids[0], start: p, moved: false };
        else {
          const box = docBounds(st.committedDoc, ids);
          if (box) gesture.current = { kind: 'resize', handle: h as HandleId, box, ids, doc: st.committedDoc, start: p, moved: false };
        }
        return;
      }
      const hit = hitTest(d, p, tol);
      if (hit) {
        const was = ids.includes(hit.id);
        let next = ids;
        if (e.shiftKey) next = was ? ids.filter((i) => i !== hit.id) : [...ids, hit.id];
        else if (!was) next = [hit.id];
        setSelection(next);
        gesture.current = { kind: 'move', start: p, ids: next, doc: st.committedDoc, moved: false, clicked: hit.id, wasSelected: was, shift: e.shiftKey };
        return;
      }
      const sb = ids.length > 1 ? docBounds(d, ids) : null;
      if (sb && p.x >= sb.x && p.x <= sb.x + sb.w && p.y >= sb.y && p.y <= sb.y + sb.h) {
        gesture.current = { kind: 'move', start: p, ids, doc: st.committedDoc, moved: false, clicked: null, wasSelected: true, shift: e.shiftKey };
        return;
      }
      if (!e.shiftKey) setSelection([]);
      gesture.current = { kind: 'marquee', start: p, base: e.shiftKey ? ids : [] };
      return;
    }
    setSelection([]);
    if (t === 'rect' || t === 'ellipse' || t === 'diamond' || t === 'note') {
      gesture.current = { kind: 'create', type: t, start: p, id: randomId(t + '_'), shape: null };
    } else if (t === 'arrow' || t === 'line') {
      const id = randomId('arrow_');
      const target = bindTargetAt(p, id);
      gesture.current = { kind: 'arrow', id, line: t === 'line', from: target ? { x: r2(p.x), y: r2(p.y), bind: target.id } : { x: r2(p.x), y: r2(p.y) }, shape: null };
      setOverlay({ bindTarget: target?.id });
    } else if (t === 'pen') {
      gesture.current = { kind: 'pen', points: [p.x, p.y], pressure: [e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.75], t: e.timeStamp };
      setOverlay({ pen: [p.x, p.y], penPressure: [gesture.current.pressure[0]] });
    } else if (t === 'eraser') {
      const hit = hitTest(d, p, tol);
      const set = new Set<string>(hit ? [hit.id] : []);
      gesture.current = { kind: 'erase', ids: set };
      setOverlay({ erasing: [...set] });
    } else if (t === 'text') {
      const fontPx = FONT_PX[S.current.styles.fontSize];
      startEditing(null, { type: 'text', x: r2(p.x), y: r2(p.y - (fontPx * 1.3) / 2), ...styleFor('text') });
    }
  };

  const resizeOps = (g: Extract<Gesture, { kind: 'resize' }>, p: Point, shift: boolean): OpInput[] => {
    const b = g.box;
    const h = g.handle;
    const single = g.ids.length === 1 ? g.doc.shapes[g.ids[0]] : null;
    let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
    const min = 8;
    p = { x: (h.includes('w') ? x0 : x1) + p.x - g.start.x, y: (h.includes('n') ? y0 : y1) + p.y - g.start.y };
    if (h.includes('w')) x0 = Math.min(p.x, x1 - min);
    if (h.includes('e')) x1 = Math.max(p.x, x0 + min);
    if (h.includes('n')) y0 = Math.min(p.y, y1 - min);
    if (h.includes('s')) y1 = Math.max(p.y, y0 + min);
    let sx = b.w > 0 ? (x1 - x0) / b.w : 1;
    let sy = b.h > 0 ? (y1 - y0) / b.h : 1;
    const keep = single?.type === 'image' ? !shift : shift;
    if (keep && h.length === 2) {
      const k = Math.max(sx, sy);
      sx = sy = k;
      if (h.includes('w')) x0 = x1 - b.w * k;
      if (h.includes('n')) y0 = y1 - b.h * k;
    }
    const ops: OpInput[] = [];
    for (const id of g.ids) {
      const s = g.doc.shapes[id];
      if (!s) continue;
      const mx = (x: number) => r2(x0 + (x - b.x) * sx);
      const my = (y: number) => r2(y0 + (y - b.y) * sy);
      if (s.type === 'arrow') {
        const props: Record<string, unknown> = {};
        if (!s.from.bind) props.from = { x: mx(s.from.x), y: my(s.from.y) };
        if (!s.to.bind) props.to = { x: mx(s.to.x), y: my(s.to.y) };
        if (Object.keys(props).length) ops.push({ op: 'update', id, props });
      } else if (s.type === 'text') {
        const props: Record<string, unknown> = { x: mx(s.x), y: my(s.y) };
        if (sx !== 1 && (h.includes('e') || h.includes('w'))) props.wrap = Math.max(24, r2(s.w * sx));
        ops.push({ op: 'update', id, props });
      } else if (s.type === 'draw') {
        ops.push({ op: 'update', id, props: { x: mx(s.x), y: my(s.y), points: s.points.map((v, i) => (i % 2 ? v * sy : v * sx)) } });
      } else {
        ops.push({ op: 'update', id, props: { x: mx(s.x), y: my(s.y), w: Math.max(4, r2(s.w * sx)), h: Math.max(4, r2(s.h * sy)) } });
      }
    }
    return ops;
  };

  const gestureOps = (g: Gesture, p: Point, e: { shiftKey: boolean }): OpInput[] | null => {
    const { store: st } = S.current;
    const z = camRef.current.z;
    switch (g.kind) {
      case 'move': {
        let dx = p.x - g.start.x;
        let dy = p.y - g.start.y;
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        return moveOps(g.doc, g.ids, r2(dx), r2(dy));
      }
      case 'resize':
        return resizeOps(g, p, e.shiftKey);
      case 'end': {
        const target = bindTargetAt(p, g.id);
        const end: ArrowEnd = target ? { x: r2(p.x), y: r2(p.y), bind: target.id } : { x: r2(p.x), y: r2(p.y) };
        setOverlay({ bindTarget: target?.id });
        return [{ op: 'update', id: g.id, props: { [g.end]: end } }];
      }
      case 'bend': {
        const a = st.committedDoc.shapes[g.id] as ArrowShape | undefined;
        if (!a || a.type !== 'arrow') return null;
        const sa = boundShape(st.committedDoc, a.from.bind);
        const sb = boundShape(st.committedDoc, a.to.bind);
        const a0 = sa ? boxCenter(sa) : a.from;
        const b0 = sb ? boxCenter(sb) : a.to;
        const dx = b0.x - a0.x;
        const dy = b0.y - a0.y;
        const len = Math.hypot(dx, dy) || 1;
        let bend = ((p.x - (a0.x + b0.x) / 2) * -dy + (p.y - (a0.y + b0.y) / 2) * dx) / len;
        if (Math.abs(bend) < 6 / z) bend = 0;
        return [{ op: 'update', id: g.id, props: { bend: r2(bend) } }];
      }
      case 'create': {
        const box = normBox(g.start, p);
        if (box.w * z < 4 && box.h * z < 4) {
          g.shape = null;
          return null;
        }
        let { w, h } = box;
        if (e.shiftKey) w = h = Math.max(w, h);
        g.shape = { type: g.type, id: g.id, x: r2(p.x < g.start.x ? g.start.x - w : g.start.x), y: r2(p.y < g.start.y ? g.start.y - h : g.start.y), w: Math.max(4, r2(w)), h: Math.max(4, r2(h)), ...styleFor(g.type) };
        return [{ op: 'create', shape: g.shape }];
      }
      case 'arrow': {
        const from = g.from;
        if (Math.hypot(p.x - from.x, p.y - from.y) * z < 6) {
          g.shape = null;
          setOverlay({ bindTarget: from.bind });
          return null;
        }
        let target = bindTargetAt(p, g.id);
        if (target && target.id === from.bind) target = null;
        setOverlay({ bindTarget: target?.id ?? from.bind });
        let q = p;
        if (e.shiftKey && !target) {
          const ang = Math.round(Math.atan2(p.y - from.y, p.x - from.x) / (Math.PI / 4)) * (Math.PI / 4);
          const l = Math.hypot(p.x - from.x, p.y - from.y);
          q = { x: from.x + Math.cos(ang) * l, y: from.y + Math.sin(ang) * l };
        }
        g.shape = { type: 'arrow', id: g.id, from, to: target ? { x: r2(q.x), y: r2(q.y), bind: target.id } : { x: r2(q.x), y: r2(q.y) }, ...styleFor('arrow', g.line) };
        return [{ op: 'create', shape: g.shape }];
      }
    }
    return null;
  };

  const onPointerMove = (e: RPointerEvent<SVGSVGElement>) => {
    const sp = localPoint(e);
    pointerIn.current = { x: sp.x, y: sp.y, inside: true };
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, sp);
    const g = gesture.current;
    if (!g) return;
    if (g.kind === 'pinch') {
      if (pointers.current.size < 2) return;
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const nz = clamp((g.cam.z * d) / g.d, 0.1, 8);
      const bx = (g.cx - g.cam.x) / g.cam.z;
      const by = (g.cy - g.cam.y) / g.cam.z;
      setCam({ x: cx - bx * nz, y: cy - by * nz, z: nz });
      return;
    }
    if (g.kind === 'pan') {
      setCam({ ...g.cam, x: g.cam.x + sp.x - g.sx, y: g.cam.y + sp.y - g.sy });
      return;
    }
    const p = toBoard(sp);
    const z = camRef.current.z;
    const { store: st, doc: d } = S.current;
    if (g.kind === 'move' || g.kind === 'resize' || g.kind === 'end' || g.kind === 'bend') {
      if (!g.moved && Math.hypot(p.x - g.start.x, p.y - g.start.y) * z < (e.pointerType === 'touch' ? 8 : 3)) return;
      g.moved = true;
    }
    if (g.kind === 'marquee') {
      const box = normBox(g.start, p);
      setOverlay({ marquee: box });
      const inside = shapesInBox(d, box).map((s) => s.id);
      setSelection([...new Set([...g.base, ...inside])]);
      return;
    }
    if (g.kind === 'pen') {
      const n = g.points.length;
      if (Math.hypot(p.x - g.points[n - 2], p.y - g.points[n - 1]) * z < 1.5) return;
      // Thickness follows the hand: slow strokes press harder, quick ones run thin (a real pen reports its own pressure).
      const add = (q: { x: number; y: number }, c: PointerEvent): void => {
        const k = g.points.length;
        const dist = Math.hypot(q.x - g.points[k - 2], q.y - g.points[k - 1]) * z;
        if (dist < 0.5) return;
        const prev = g.pressure[g.pressure.length - 1];
        let target: number;
        if (c.pointerType === 'pen' && c.pressure > 0) target = c.pressure;
        else {
          const speed = dist / Math.max(1, c.timeStamp - g.t);
          target = Math.max(0.08, Math.min(1, 1.1 - speed * 0.5));
        }
        g.t = c.timeStamp;
        g.points.push(q.x, q.y);
        g.pressure.push(Math.round((prev + (target - prev) * 0.3) * 100) / 100);
      };
      const ev = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [];
      if (ev.length > 1) for (const c of ev) add(toBoard(localPoint(c)), c);
      else add(p, e.nativeEvent as PointerEvent);
      setOverlay({ pen: g.points.slice(), penPressure: g.pressure.slice() });
      return;
    }
    if (g.kind === 'erase') {
      const hit = hitTest(d, p, (e.pointerType === 'touch' ? 12 : 6) / z, (s) => g.ids.has(s.id));
      if (hit) {
        g.ids.add(hit.id);
        setOverlay({ erasing: [...g.ids] });
      }
      return;
    }
    st.preview(gestureOps(g, p, e));
  };

  const onPointerUp = (e: RPointerEvent<SVGSVGElement>) => {
    if (e.button === 1) middleUp.current = performance.now();
    if (!pointers.current.has(e.pointerId)) return;
    const sp = localPoint(e);
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    if (g.kind === 'pinch') {
      if (pointers.current.size < 2) gesture.current = null;
      return;
    }
    gesture.current = null;
    const cancelled = e.type === 'pointercancel';
    const { store: st, doc: d } = S.current;
    const p = toBoard(sp);
    const z = camRef.current.z;
    setOverlay({});
    if (g.kind === 'pan') return;
    if (cancelled) {
      st.preview(null);
      return;
    }
    // Double click / double tap.
    const now = performance.now();
    const isTap = g.kind === 'marquee' ? Math.hypot(p.x - g.start.x, p.y - g.start.y) * z < 4 : g.kind === 'move' ? !g.moved : false;
    if (isTap) {
      const lt = lastTap.current;
      const dbl = now - lt.t < 380 && Math.hypot(sp.x - lt.x, sp.y - lt.y) < 24;
      lastTap.current = dbl ? { t: 0, x: 0, y: 0 } : { t: now, x: sp.x, y: sp.y };
      if (dbl) {
        const hit = g.kind === 'move' && g.clicked ? d.shapes[g.clicked] : null;
        if (hit && hasText(hit)) startEditing(hit);
        else if (!hit) startEditing(null, { type: 'text', x: r2(p.x), y: r2(p.y - (FONT_PX[S.current.styles.fontSize] * 1.3) / 2), ...styleFor('text') });
        return;
      }
    }
    switch (g.kind) {
      case 'move':
        if (g.moved) st.commit(gestureOps(g, p, e) ?? []);
        else if (g.clicked && g.wasSelected && !g.shift && g.ids.length > 1) setSelection([g.clicked]);
        break;
      case 'resize':
      case 'end':
      case 'bend':
        // A click on a handle without dragging changes nothing.
        if (g.moved) st.commit(gestureOps(g, p, e) ?? []);
        else st.preview(null);
        break;
      case 'create': {
        gestureOps(g, p, e);
        let shape = g.shape;
        if (!shape) {
          const def = g.type === 'note' ? { w: 180, h: 180 } : g.type === 'ellipse' ? { w: 160, h: 100 } : g.type === 'diamond' ? { w: 180, h: 120 } : { w: 160, h: 80 };
          shape = { type: g.type, id: g.id, x: r2(g.start.x - def.w / 2), y: r2(g.start.y - def.h / 2), ...def, ...styleFor(g.type) };
        }
        setTool('select');
        if (g.type === 'note') {
          st.preview(null);
          const { id: _id, ...draft } = shape;
          void _id;
          startEditing(null, draft as ShapeInput);
        } else {
          st.commit([{ op: 'create', shape }]);
          setSelection([g.id]);
        }
        break;
      }
      case 'arrow':
        gestureOps(g, p, e);
        if (g.shape) {
          st.commit([{ op: 'create', shape: g.shape }]);
          setSelection([g.id]);
          setTool('select');
        } else st.preview(null);
        break;
      case 'pen': {
        const pts = g.points;
        let x0 = Infinity, y0 = Infinity;
        for (let i = 0; i < pts.length; i += 2) {
          x0 = Math.min(x0, pts[i]);
          y0 = Math.min(y0, pts[i + 1]);
        }
        let pressure: number[] = [];
        let rel = simplify(pts.map((v, i) => v - (i % 2 ? y0 : x0)), 0.6 / z, g.pressure, pressure);
        for (let eps = 1.2 / z; rel.length > 4000; eps *= 1.6) {
          const thinned: number[] = [];
          rel = simplify(rel, eps, pressure, thinned);
          pressure = thinned;
        }
        st.commit([{ op: 'create', shape: { type: 'draw', x: r2(x0), y: r2(y0), points: rel, pressure, ...styleFor('draw') } }]);
        break;
      }
      case 'erase':
        if (g.ids.size) st.commit([...g.ids].map((id) => ({ op: 'delete', id })));
        break;
    }
  };

  // Wheel needs a non-passive listener.
  useEffect(() => {
    const el = svgRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const sp = { x: e.clientX - r.left, y: e.clientY - r.top };
      const c = camRef.current;
      if (e.ctrlKey || e.metaKey) {
        const k = e.deltaMode === 1 ? 0.05 : 0.0022;
        zoomAt(sp, c.z * Math.exp(-e.deltaY * k * (Math.abs(e.deltaY) > 50 ? 0.5 : 1)));
      } else {
        const m = e.deltaMode === 1 ? 20 : 1;
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        setCam({ ...c, x: c.x - dx * m, y: c.y - dy * m });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt, setCam]);

  // ── keyboard & clipboard (only when focus is inside the board) ────────────
  const onKeyDown = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    // A focused button keeps its own keys (Enter and Space activate it).
    if ((k === 'enter' || k === ' ') && t !== e.currentTarget && t.closest('button, a, [role="button"], [role="radio"], [role="menuitem"]')) return;
    const { sel: ids, doc: d, store: st } = S.current;
    const ro = S.current.readOnly;
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (k === ' ') {
      setSpaceDown(true);
      return done();
    }
    if (k === 'escape') {
      if (gesture.current) cancelGesture();
      else if (ids.length) setSelection([]);
      else setTool('select');
      return done();
    }
    if (mod) {
      if (k === 'z') {
        if (!ro) e.shiftKey ? st.redo() : st.undo();
        return done();
      }
      if (k === 'y') {
        if (!ro) st.redo();
        return done();
      }
      if (k === 'a') {
        setSelection(Object.keys(d.shapes));
        setTool('select');
        return done();
      }
      if (k === 'd') {
        if (ids.length) pasteShapes(copySelection());
        return done();
      }
      if (k === '0') {
        zoomToFit();
        return done();
      }
      if (k === '=' || k === '+' || k === '-') {
        zoomAt({ x: S.current.size.w / 2, y: S.current.size.h / 2 }, camRef.current.z * (k === '-' ? 1 / 1.25 : 1.25));
        return done();
      }
      return; // let copy / cut / paste events happen
    }
    if (e.altKey) return;
    if ((k === 'delete' || k === 'backspace') && ids.length) {
      deleteSelection();
      return done();
    }
    if (k === 'enter' && ids.length === 1 && !ro) {
      const s = d.shapes[ids[0]];
      if (s && hasText(s)) startEditing(s);
      return done();
    }
    if (k.startsWith('arrow') && ids.length && !ro) {
      const step = e.shiftKey ? 10 : 1;
      const dx = k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0;
      const dy = k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0;
      st.commit(moveOps(st.committedDoc, ids, dx, dy));
      return done();
    }
    if (k === ']' || k === '[') {
      reorder(k === ']');
      return done();
    }
    const tools: Record<string, Tool> = { v: 'select', h: 'hand', p: 'pen', r: 'rect', o: 'ellipse', d: 'diamond', a: 'arrow', l: 'line', t: 'text', n: 'note', e: 'eraser' };
    if (k === 'i' && !ro) {
      fileRef.current?.click();
      return done();
    }
    if (tools[k] && (!ro || k === 'v' || k === 'h')) {
      setTool(tools[k]);
      return done();
    }
  };
  const onKeyUp = (e: React.KeyboardEvent) => {
    if (e.key === ' ') setSpaceDown(false);
  };

  const inField = (e: React.ClipboardEvent) => {
    const t = e.target as HTMLElement;
    return t.tagName === 'TEXTAREA' || t.tagName === 'INPUT';
  };
  const onCopy = (e: React.ClipboardEvent) => {
    if (inField(e) || !S.current.sel.length) return;
    const shapes = copySelection();
    // Images stored on this board's server travel as absolute URLs, so another board can fetch them.
    const assets: Record<string, string> = {};
    for (const s of shapes) {
      if (s.type !== 'image' || !s.src.startsWith('asset:')) continue;
      const url = resolveAsset(s.src);
      if (url) assets[s.src] = new URL(url, document.baseURI).href;
    }
    e.clipboardData.setData('text/plain', JSON.stringify({ [CLIP_MARK]: 1, shapes, assets }));
    e.preventDefault();
    if (e.type === 'cut') deleteSelection();
  };
  const onPaste = (e: React.ClipboardEvent) => {
    if (inField(e) || S.current.readOnly) return;
    e.preventDefault();
    if (performance.now() - middleUp.current < 500) return; // middle-click paste of the selection (Linux)
    const at = pointerIn.current.inside ? toBoard(pointerIn.current) : viewCenter();
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      void addImages(files, at);
      return;
    }
    const text = e.clipboardData.getData('text/plain');
    if (text.includes(CLIP_MARK)) {
      try {
        const data = JSON.parse(text) as { shapes: Shape[]; assets?: Record<string, string> };
        // Validate through core before trusting clipboard content.
        const ok = applyOps({ shapes: {} }, data.shapes.filter((s) => s.type !== 'arrow').map((s) => ({ op: 'create' as const, shape: s })), { lenient: true });
        const valid = new Set(ok.applied.flatMap((o) => (o.op === 'create' ? [o.shape.id] : [])));
        const shapes = data.shapes.filter((s) => s && typeof s.id === 'string' && (valid.has(s.id) || s.type === 'arrow'));
        const same = clipboard.current.length && JSON.stringify(clipboard.current) === JSON.stringify(data.shapes);
        void adoptImages(shapes, data.assets ?? {}).then((ready) => pasteShapes(ready, same && !pointerIn.current.inside ? undefined : at));
        return;
      } catch { /* fall through to plain text */ }
    }
    if (text.trim()) {
      const st = S.current.store;
      const id = randomId('text_');
      const l = layoutText(text, FONT_PX[S.current.styles.fontSize], null);
      st.commit([{ op: 'create', shape: { type: 'text', id, x: r2(at.x), y: r2(at.y), text: text.slice(0, 20000), wrap: l.width > 480 ? 480 : null, ...styleFor('text') } }]);
      setSelection([id]);
      setTool('select');
    }
  };

  const onDrop = (e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    void addImages(files, toBoard(localPoint(e)));
  };

  // ── render ────────────────────────────────────────────────────────────────
  const shapes = useMemo(() => sortedShapes(doc), [doc]);
  const erasing = overlay.erasing ? new Set(overlay.erasing) : null;
  const scr = (p: Point): Point => ({ x: p.x * cam.z + cam.x, y: p.y * cam.z + cam.y });
  const scrBox = (b: Box): Box => ({ x: b.x * cam.z + cam.x, y: b.y * cam.z + cam.y, w: b.w * cam.z, h: b.h * cam.z });

  const editingShape = editing ? doc.shapes[editing.id] : null;
  const singleSel = sel.length === 1 ? doc.shapes[sel[0]] : null;
  const selBox = sel.length && !editing ? docBounds(doc, sel) : null;
  const interactive = tool === 'select' && !readOnly;

  let gridStep = 24 * cam.z;
  while (gridStep < 14) gridStep *= 2;

  const overlayEls: ReactElement[] = [];
  if (!editing) {
    for (const id of sel) {
      const s = doc.shapes[id];
      if (s.type === 'arrow') {
        if (sel.length > 1) {
          const b = scrBox(shapeBox(s, doc));
          overlayEls.push(<rect key={'o' + id} className="ikb-sel-box" x={b.x} y={b.y} width={b.w} height={b.h} />);
        }
        continue;
      }
      const b = scrBox(s);
      overlayEls.push(<rect key={'o' + id} className="ikb-sel-box" x={b.x - 1} y={b.y - 1} width={b.w + 2} height={b.h + 2} rx={2} />);
    }
    if (singleSel?.type === 'arrow') {
      const g = resolveArrow(singleSel, doc);
      const pts: [string, Point][] = [['from', g.a], ['to', g.b], ['bend', g.mid]];
      if (!interactive) pts.length = 0;
      overlayEls.push(<path key="apath" className="ikb-sel-arrow" d={g.curved ? `M${scr(g.a).x} ${scr(g.a).y}Q${scr(g.c).x} ${scr(g.c).y} ${scr(g.b).x} ${scr(g.b).y}` : `M${scr(g.a).x} ${scr(g.a).y}L${scr(g.b).x} ${scr(g.b).y}`} />);
      for (const [name, p] of pts) {
        const q = scr(p);
        overlayEls.push(
          <g key={name} data-handle={name} className={'ikb-handle ikb-handle-round' + (name === 'bend' ? ' ikb-handle-bend' : '')}>
            <circle cx={q.x} cy={q.y} r={compact ? 18 : 11} fill="transparent" stroke="none" />
            <circle cx={q.x} cy={q.y} r={name === 'bend' ? 4.5 : 5.5} />
          </g>,
        );
      }
    } else if (selBox && sel.length) {
      const b = scrBox(selBox);
      if (sel.length > 1) overlayEls.push(<rect key="group" className="ikb-sel-group" x={b.x - 4} y={b.y - 4} width={b.w + 8} height={b.h + 8} rx={3} />);
      if (interactive) {
        const pad = sel.length > 1 ? 4 : 1;
        const hx = { w: b.x - pad, c: b.x + b.w / 2, e: b.x + b.w + pad };
        const hy = { n: b.y - pad, c: b.y + b.h / 2, s: b.y + b.h + pad };
        const textOnly = singleSel?.type === 'text';
        const small = b.w < 36 || b.h < 36;
        for (const h of HANDLES) {
          if (textOnly && h !== 'e' && h !== 'w') continue;
          if (small && h.length === 1 && !textOnly) continue;
          const x = h.includes('w') ? hx.w : h.includes('e') ? hx.e : hx.c;
          const y = h.includes('n') ? hy.n : h.includes('s') ? hy.s : hy.c;
          const hit = compact ? 15 : 9;
          overlayEls.push(
            <g key={h} data-handle={h} className={`ikb-handle ikb-cursor-${h}`}>
              <rect x={x - hit} y={y - hit} width={hit * 2} height={hit * 2} fill="transparent" stroke="none" />
              <rect x={x - 4.5} y={y - 4.5} width={9} height={9} rx={2.5} />
            </g>,
          );
        }
      }
    }
  }
  if (overlay.bindTarget && doc.shapes[overlay.bindTarget]) {
    const b = scrBox(shapeBox(doc.shapes[overlay.bindTarget], doc));
    overlayEls.push(<rect key="bind" className="ikb-bind" x={b.x - 5} y={b.y - 5} width={b.w + 10} height={b.h + 10} rx={8} />);
  }
  if (overlay.marquee) {
    const b = scrBox(overlay.marquee);
    overlayEls.push(<rect key="marquee" className="ikb-marquee" x={b.x} y={b.y} width={b.w} height={b.h} />);
  }

  // Text editor geometry.
  let editor: ReactElement | null = null;
  if (editing && editingShape && hasText(editingShape)) {
    const s = editingShape;
    const fontPx = FONT_PX[(s as { fontSize: keyof typeof FONT_PX }).fontSize];
    const value = editing.text;
    let x: number, y: number, w: number, h: number, align: string, color: string, wrap = true;
    if (s.type === 'text') {
      const l = layoutText(value || ' ', fontPx, s.wrap);
      wrap = s.wrap != null;
      w = s.wrap ?? l.width + fontPx * 2;
      h = l.height;
      x = s.x;
      y = s.y;
      align = s.wrap != null ? s.align : 'left';
      color = strokeColor(s.color, pal);
    } else if (s.type === 'arrow') {
      const g = resolveArrow(s, doc);
      const l = layoutText(value || ' ', fontPx, 240);
      const lb = arrowLabelBox({ ...s, text: value || ' ' }, g);
      const c = lb ? { x: lb.x + lb.w / 2, y: lb.y + lb.h / 2 } : g.mid;
      w = 240;
      h = l.height;
      x = c.x - w / 2;
      y = c.y - h / 2;
      align = 'center';
      color = strokeColor(s.color, pal);
    } else {
      const bs = s as BoxShape & { align: string; text: string };
      w = labelWidth(bs);
      const l = layoutText(value || ' ', fontPx, w);
      h = l.height;
      x = bs.x + bs.w / 2 - w / 2;
      y = bs.y + bs.h / 2 - h / 2;
      align = bs.align;
      color = s.type === 'note' ? textOn(noteColor(s.color, pal)) : (s as { fill: string }).fill === 'solid' ? textOn(strokeColor(s.color, pal)) : strokeColor(s.color, pal);
    }
    const p = scr({ x, y });
    editor = (
      <textarea
        ref={textRef}
        className="ikb-text-editor"
        value={value}
        spellCheck={false}
        autoCapitalize="sentences"
        style={{
          left: p.x, top: p.y, width: w, height: h + fontPx * 0.3, transform: `scale(${cam.z})`, fontSize: fontPx, color, textAlign: align as 'left',
          whiteSpace: wrap ? 'pre-wrap' : 'pre', fontFamily: FONT_FAMILY, caretColor: color,
          background: s.type === 'arrow' ? pal.background : 'transparent',
        }}
        onChange={(ev) => {
          const text = ev.target.value;
          const cur = S.current.editing;
          if (!cur) return;
          setEditing({ ...cur, text });
          store.preview(cur.draft ? [{ op: 'create', shape: { ...cur.draft, id: cur.id, text: text || (cur.draft.type === 'text' ? ' ' : '') } }] : [{ op: 'update', id: cur.id, props: { text } }]);
        }}
        onBlur={() => finishEditing()}
        onKeyDown={(ev) => {
          ev.stopPropagation();
          if (ev.key === 'Escape') {
            ev.preventDefault();
            finishEditing(false, true);
          } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
            ev.preventDefault();
            finishEditing(false, true);
          }
        }}
        onPointerDown={(ev) => ev.stopPropagation()}
      />
    );
  }

  const cursor = spaceDown || tool === 'hand' || (readOnly && tool !== 'select') ? 'grab' : tool === 'select' ? 'default' : tool === 'text' ? 'text' : 'crosshair';
  const penStyle = overlay.pen ? { stroke: strokeColor(styles.color, pal), width: inkWidth(styles.size) } : null;
  const selectedTypes = sel.map((id) => doc.shapes[id].type);
  const styleTypes: Shape['type'][] = selectedTypes.length
    ? selectedTypes
    : tool === 'pen' ? ['draw'] : tool === 'line' ? ['arrow'] : tool === 'rect' || tool === 'ellipse' || tool === 'diamond' || tool === 'arrow' || tool === 'text' || tool === 'note' ? [tool] : [];
  const styleValues: StyleState = { ...styles };
  if (sel.length) {
    for (const key of Object.keys(styles) as (keyof StyleState)[]) {
      const src = sel.map((id) => doc.shapes[id] as unknown as Record<string, string>).find((s) => (key === 'noteColor' ? s.type === 'note' : key === 'color' ? s.type !== 'note' && 'color' in s : key in s));
      if (src) (styleValues as unknown as Record<string, string>)[key] = src[key === 'noteColor' ? 'color' : key];
    }
  }
  const showStyle = !readOnly && styleTypes.length > 0 && !historyOpen && (!compact || styleOpen);

  return (
    <div
      ref={rootRef}
      className={'ikb-root' + (props.className ? ' ' + props.className : '')}
      style={{ ...props.style, ['--ikb-canvas' as string]: pal.background, ['--ikb-accent' as string]: pal.selection }}
      data-theme={theme}
      data-compact={compact || undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={(e) => {
        setSpaceDown(false);
        // A real blur (the element is still there): focus went where the user sent it; do not follow it.
        if (e.target === lastFocus.current) lastFocus.current = null;
      }}
      onFocus={(e) => {
        lastFocus.current = e.target;
      }}
      onPointerEnter={() => {
        // Take the keyboard when nobody else has it, so shortcuts work without a first click.
        if (document.activeElement === document.body || !document.activeElement) rootRef.current?.focus({ preventScroll: true });
      }}
      onCopy={onCopy}
      onCut={onCopy}
      onPaste={onPaste}
      onDragOver={(e) => {
        if (!readOnly && e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={readOnly ? undefined : onDrop}
      onContextMenu={(e) => {
        if ((e.target as Element).closest('.ikb-canvas')) e.preventDefault();
      }}
    >
      <svg
        ref={svgRef}
        className="ikb-canvas"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onMouseDown={(e) => e.preventDefault() /* focus is managed by hand; keeps a just-opened text editor focused */}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => {
          pointerIn.current.inside = false;
        }}
      >
        <defs>
          <pattern id={patternId} width={gridStep} height={gridStep} patternUnits="userSpaceOnUse" x={cam.x % gridStep} y={cam.y % gridStep}>
            <circle cx={1} cy={1} r={1} fill={pal.grid} />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={pal.background} />
        <rect width="100%" height="100%" fill={`url(#${patternId})`} />
        <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.z})`}>
          {shapes.map((s) => {
            if (editing && s.id === editing.id) {
              if (s.type === 'text') return null;
              s = { ...s, text: '' } as Shape;
            }
            const dep = s.type === 'arrow' ? `${JSON.stringify(s.from.bind ? shapeBox(doc.shapes[s.from.bind] ?? s, doc) : 0)}${JSON.stringify(s.to.bind ? shapeBox(doc.shapes[s.to.bind] ?? s, doc) : 0)}${doc.shapes[s.from.bind ?? '']?.type}${doc.shapes[s.to.bind ?? '']?.type}` : editing && s.id === editing.id ? JSON.stringify(s) : null;
            return <ShapeView key={s.id} shape={s} doc={doc} theme={theme} resolveAsset={resolveAsset} faded={!!erasing?.has(s.id)} dep={dep} />;
          })}
          {overlay.pen && penStyle && (
            <path d={inkPath(overlay.pen, overlay.penPressure, penStyle.width)} fill={penStyle.stroke} stroke={penStyle.stroke} strokeWidth={penStyle.width * 0.18} strokeLinejoin="round" />
          )}
        </g>
        <g className="ikb-overlay">{overlayEls}</g>
      </svg>
      {editor}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void addImages(files);
        }}
      />
      {!props.readOnly && !viewing && (
        <ToolRail
          tool={tool}
          onTool={(t) => {
            if (S.current.editing) finishEditing();
            if (t === 'image') fileRef.current?.click();
            else setTool(t);
          }}
        />
      )}
      <ActionBar
        store={store}
        readOnly={readOnly}
        compact={compact}
        showHistory={showHistory}
        historyOpen={historyOpen}
        onHistory={() => {
          // Closing the panel leaves the preview; re-opening it (phones) keeps the preview.
          if (historyOpen) setViewing(null);
          setHistoryOpen(!historyOpen);
        }}
        styleAvailable={!readOnly && styleTypes.length > 0}
        styleOpen={styleOpen}
        styleColor={strokeColor(styleTypes.every((t) => t === 'note') && styleTypes.length ? styleValues.noteColor : styleValues.color, pal)}
        onStyle={() => setStyleOpen((v) => !v)}
        onExport={doExport}
        onFit={zoomToFit}
        hasSelection={sel.length > 0}
      />
      {showStyle && (
        <StylePanel
          types={styleTypes}
          values={styleValues}
          theme={pal}
          onChange={applyStyle}
          hasSelection={sel.length > 0}
          onFront={() => reorder(true)}
          onBack={() => reorder(false)}
          onDuplicate={() => pasteShapes(copySelection())}
          onDelete={deleteSelection}
          onClose={compact ? () => setStyleOpen(false) : undefined}
        />
      )}
      {showHistory && historyOpen && conn && (
        <HistoryPanel
          conn={conn}
          rev={store.rev}
          viewing={viewing?.rev ?? null}
          onClose={() => {
            setHistoryOpen(false);
            setViewing(null);
          }}
          onView={async (rev) => {
            try {
              if (S.current.editing) finishEditing();
              const d = await conn.docAt(rev);
              setSelection([]);
              setViewing({ rev, doc: d });
              // On a phone the sheet covers the board: get out of the way, the banner stays.
              if (S.current.size.w < 640) setHistoryOpen(false);
            } catch (e) {
              report(`Could not load revision ${rev}: ${(e as Error).message}`);
            }
          }}
        />
      )}
      {viewing && conn && (
        <Banner
          rev={viewing.rev}
          canRestore={!props.readOnly && viewing.rev !== store.rev}
          onBack={() => setViewing(null)}
          onRestore={async () => {
            try {
              await conn.restore(viewing.rev);
              setViewing(null);
            } catch (e) {
              report(`Could not restore: ${(e as Error).message}`);
            }
          }}
        />
      )}
      <ZoomBar
        zoom={cam.z}
        onZoom={(k) => zoomAt({ x: size.w / 2, y: size.h / 2 }, k === 0 ? 1 : camRef.current.z * k)}
        onFit={zoomToFit}
      />
      {toast && (
        <div className="ikb-toast" role="alert" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
    </div>
  );
});
