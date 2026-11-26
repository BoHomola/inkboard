import { COLOR_NAMES, noteColor, relativeTime, strokeColor, tintColor, type BoardConnection, type BoardStore, type Color, type RevisionGroup, type Shape, type Theme } from '@inkboard/core';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Icon } from './icons.js';

export type Tool = 'select' | 'hand' | 'pen' | 'rect' | 'ellipse' | 'diamond' | 'arrow' | 'line' | 'text' | 'note' | 'image' | 'eraser';

export interface StyleState {
  color: Color;
  noteColor: Color;
  fill: 'none' | 'tint' | 'solid';
  size: 's' | 'm' | 'l' | 'xl';
  dash: 'solid' | 'dashed' | 'dotted';
  fontSize: 's' | 'm' | 'l' | 'xl';
  align: 'left' | 'center' | 'right';
  startHead: 'none' | 'arrow' | 'dot';
  endHead: 'none' | 'arrow' | 'dot';
}

const TOOLS: ({ tool: Tool; label: string; key: string } | null)[] = [
  { tool: 'select', label: 'Select', key: 'V' },
  { tool: 'hand', label: 'Pan', key: 'H' },
  null,
  { tool: 'pen', label: 'Pen', key: 'P' },
  { tool: 'eraser', label: 'Eraser', key: 'E' },
  null,
  { tool: 'rect', label: 'Rectangle', key: 'R' },
  { tool: 'ellipse', label: 'Ellipse', key: 'O' },
  { tool: 'diamond', label: 'Diamond', key: 'D' },
  { tool: 'arrow', label: 'Arrow', key: 'A' },
  { tool: 'line', label: 'Line', key: 'L' },
  null,
  { tool: 'text', label: 'Text', key: 'T' },
  { tool: 'note', label: 'Sticky note', key: 'N' },
  { tool: 'image', label: 'Image', key: 'I' },
];

function Btn(p: { icon?: string; tip: string; side?: 'right' | 'left' | 'top' | 'bottom'; active?: boolean; disabled?: boolean; onClick: () => void; children?: ReactNode; className?: string }): ReactElement {
  return (
    <button
      type="button"
      className={'ikb-btn' + (p.active ? ' ikb-active' : '') + (p.className ? ' ' + p.className : '')}
      data-tip={p.tip}
      data-tip-side={p.side ?? 'bottom'}
      aria-label={p.tip}
      aria-pressed={p.active}
      disabled={p.disabled}
      onClick={p.onClick}
    >
      {p.icon && <Icon name={p.icon} />}
      {p.children}
    </button>
  );
}

export function ToolRail({ tool, onTool }: { tool: Tool; onTool: (t: Tool) => void }): ReactElement {
  return (
    <div className="ikb-panel ikb-rail" role="toolbar" aria-label="Tools">
      {TOOLS.map((t, i) =>
        t ? (
          <Btn key={t.tool} icon={t.tool} tip={`${t.label} · ${t.key}`} side="right" active={tool === t.tool} onClick={() => onTool(t.tool)} className={`ikb-tool-${t.tool}`} />
        ) : (
          <span key={i} className="ikb-sep" />
        ),
      )}
    </div>
  );
}

export function ActionBar(p: {
  store: BoardStore;
  readOnly: boolean;
  compact: boolean;
  showHistory: boolean;
  historyOpen: boolean;
  onHistory: () => void;
  styleAvailable: boolean;
  styleOpen: boolean;
  styleColor: string;
  onStyle: () => void;
  onExport: (kind: 'png' | 'svg' | 'copy') => void;
  onFit: () => void;
  hasSelection: boolean;
}): ReactElement {
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [menu]);
  const s = p.store;
  const status = s.status === 'local' ? null : s.status === 'offline' ? 'Offline' : s.status === 'connecting' ? 'Connecting…' : s.pendingCount ? `Saving ${s.pendingCount}…` : 'Live';
  const what = p.hasSelection ? 'selection' : 'board';
  return (
    <div className="ikb-actions" ref={ref}>
      {status && (
        <div className="ikb-panel ikb-status" data-status={s.status === 'live' && s.pendingCount ? 'saving' : s.status} title={`Revision ${s.rev}`}>
          <i />
          {status}
        </div>
      )}
      <div className="ikb-panel ikb-row">
        {!p.readOnly && (
          <>
            <Btn icon="undo" tip="Undo · Ctrl Z" disabled={!s.canUndo} onClick={() => s.undo()} className="ikb-undo" />
            <Btn icon="redo" tip="Redo · Ctrl Shift Z" disabled={!s.canRedo} onClick={() => s.redo()} className="ikb-redo" />
            <span className="ikb-vsep" />
          </>
        )}
        {p.compact && p.styleAvailable && (
          <Btn tip="Style" active={p.styleOpen} onClick={p.onStyle} className="ikb-style-toggle">
            <span className="ikb-dot" style={{ background: p.styleColor }} />
          </Btn>
        )}
        {p.compact && <Btn icon="fit" tip="Fit board" onClick={p.onFit} className="ikb-fit" />}
        <Btn icon="download" tip="Export" active={menu} onClick={() => setMenu((v) => !v)} className="ikb-export" />
        {p.showHistory && <Btn icon="history" tip="History" active={p.historyOpen} onClick={p.onHistory} className="ikb-history-toggle" />}
      </div>
      {menu && (
        <div className="ikb-panel ikb-menu" role="menu">
          {(['png', 'svg', 'copy'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="menuitem"
              className={`ikb-menu-item ikb-export-${k}`}
              onClick={() => {
                setMenu(false);
                p.onExport(k);
              }}
            >
              {k === 'png' ? `Download ${what} as PNG` : k === 'svg' ? `Download ${what} as SVG` : `Copy ${what} as PNG`}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Seg<T extends string>(p: { label: string; value: T; options: readonly (readonly [T, ReactNode, string])[]; onChange: (v: T) => void }): ReactElement {
  return (
    <div className="ikb-field">
      <span className="ikb-label">{p.label}</span>
      <div className="ikb-seg" role="radiogroup" aria-label={p.label}>
        {p.options.map(([v, content, tip]) => (
          <button key={v} type="button" role="radio" aria-checked={p.value === v} aria-label={tip} title={tip} className={p.value === v ? 'ikb-active' : ''} onClick={() => p.onChange(v)}>
            {content}
          </button>
        ))}
      </div>
    </div>
  );
}

const line = (w: number, dash?: string): ReactElement => (
  <svg width="26" height="14" viewBox="0 0 26 14" aria-hidden="true">
    <path d="M3 7h20" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeDasharray={dash} fill="none" />
  </svg>
);
const headIcon = (kind: string, start: boolean): ReactElement => (
  <svg width="26" height="14" viewBox="0 0 26 14" aria-hidden="true" style={start ? { transform: 'scaleX(-1)' } : undefined}>
    <path d="M3 7h18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    {kind === 'arrow' && <path d="M23 7l-6-3.500v7z" fill="currentColor" />}
    {kind === 'dot' && <circle cx="20.500" cy="7" r="3" fill="currentColor" />}
  </svg>
);
const fillIcon = (kind: string): ReactElement => (
  <svg width="20" height="16" viewBox="0 0 20 16" aria-hidden="true">
    <rect x="2.500" y="2.500" width="15" height="11" rx="2.500" stroke="currentColor" strokeWidth="1.500" fill="currentColor" fillOpacity={kind === 'none' ? 0 : kind === 'tint' ? 0.22 : 1} />
  </svg>
);

export function StylePanel(p: {
  types: Shape['type'][];
  values: StyleState;
  theme: Theme;
  onChange: (key: string, value: string) => void;
  hasSelection: boolean;
  onFront: () => void;
  onBack: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClose?: () => void;
}): ReactElement {
  const has = (...t: Shape['type'][]) => p.types.some((x) => t.includes(x));
  const geo = has('rect', 'ellipse', 'diamond');
  const onlyNotes = p.types.every((t) => t === 'note');
  const colorable = p.types.some((t) => t !== 'image');
  const v = p.values;
  const current = onlyNotes ? v.noteColor : v.color;
  return (
    <div className="ikb-panel ikb-style" aria-label="Style">
      {p.onClose && (
        <div className="ikb-sheet-head">
          <span>Style</span>
          <Btn icon="close" tip="Close" onClick={p.onClose} />
        </div>
      )}
      {colorable && (
        <div className="ikb-swatches" role="radiogroup" aria-label="Color">
          {COLOR_NAMES.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={current === c}
              aria-label={c}
              title={c}
              className={'ikb-swatch' + (current === c ? ' ikb-active' : '')}
              onClick={() => p.onChange('color', c)}
            >
              <i style={{ background: onlyNotes ? noteColor(c, p.theme) : strokeColor(c, p.theme), boxShadow: onlyNotes ? `inset 0 0 0 1px ${tintColor('gray', p.theme)}` : undefined }} />
            </button>
          ))}
        </div>
      )}
      {geo && <Seg label="Fill" value={v.fill} onChange={(x) => p.onChange('fill', x)} options={[['none', fillIcon('none'), 'No fill'], ['tint', fillIcon('tint'), 'Tint'], ['solid', fillIcon('solid'), 'Solid']]} />}
      {(geo || has('arrow', 'draw')) && <Seg label="Stroke" value={v.size} onChange={(x) => p.onChange('size', x)} options={[['s', line(1.2), 'Thin'], ['m', line(2.2), 'Medium'], ['l', line(3.6), 'Thick'], ['xl', line(5.5), 'Extra thick']]} />}
      {(geo || has('arrow')) && <Seg label="Line" value={v.dash} onChange={(x) => p.onChange('dash', x)} options={[['solid', line(1.8), 'Solid'], ['dashed', line(1.8, '5 4'), 'Dashed'], ['dotted', line(1.8, '0.1 4'), 'Dotted']]} />}
      {(geo || has('text', 'note', 'arrow')) && <Seg label="Text" value={v.fontSize} onChange={(x) => p.onChange('fontSize', x)} options={[['s', <b key="s" style={{ fontSize: 11 }}>S</b>, 'Small'], ['m', <b key="m" style={{ fontSize: 13 }}>M</b>, 'Medium'], ['l', <b key="l" style={{ fontSize: 15 }}>L</b>, 'Large'], ['xl', <b key="xl" style={{ fontSize: 17 }}>XL</b>, 'Extra large']]} />}
      {(geo || has('note')) && p.hasSelection && <Seg label="Align" value={v.align} onChange={(x) => p.onChange('align', x)} options={[['left', <Icon key="l" name="alignLeft" size={18} />, 'Left'], ['center', <Icon key="c" name="alignCenter" size={18} />, 'Center'], ['right', <Icon key="r" name="alignRight" size={18} />, 'Right']]} />}
      {has('arrow') && (
        <>
          <Seg label="Start" value={v.startHead} onChange={(x) => p.onChange('startHead', x)} options={[['none', headIcon('none', true), 'No head'], ['arrow', headIcon('arrow', true), 'Arrow'], ['dot', headIcon('dot', true), 'Dot']]} />
          <Seg label="End" value={v.endHead} onChange={(x) => p.onChange('endHead', x)} options={[['none', headIcon('none', false), 'No head'], ['arrow', headIcon('arrow', false), 'Arrow'], ['dot', headIcon('dot', false), 'Dot']]} />
        </>
      )}
      {p.hasSelection && (
        <div className="ikb-style-actions">
          <Btn icon="front" tip="Bring to front · ]" side="top" onClick={p.onFront} />
          <Btn icon="back" tip="Send to back · [" side="top" onClick={p.onBack} />
          <Btn icon="copy" tip="Duplicate · Ctrl D" side="top" onClick={p.onDuplicate} />
          <Btn icon="trash" tip="Delete · Del" side="top" onClick={p.onDelete} className="ikb-danger" />
        </div>
      )}
    </div>
  );
}

export function ZoomBar({ zoom, onZoom, onFit }: { zoom: number; onZoom: (factor: number) => void; onFit: () => void }): ReactElement {
  return (
    <div className="ikb-panel ikb-row ikb-zoom">
      <Btn icon="minus" tip="Zoom out · Ctrl −" side="top" onClick={() => onZoom(1 / 1.25)} />
      <button type="button" className="ikb-zoom-value" data-tip="Reset to 100%" data-tip-side="top" onClick={() => onZoom(0)}>
        {Math.round(zoom * 100)}%
      </button>
      <Btn icon="plus" tip="Zoom in · Ctrl +" side="top" onClick={() => onZoom(1.25)} />
      <span className="ikb-vsep" />
      <Btn icon="fit" tip="Fit board · Ctrl 0" side="top" onClick={onFit} className="ikb-fit" />
    </div>
  );
}

export function HistoryPanel({ conn, rev, viewing, onView, onClose }: { conn: BoardConnection; rev: number; viewing: number | null; onView: (rev: number) => void; onClose: () => void }): ReactElement {
  const [groups, setGroups] = useState<RevisionGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      conn
        .history(300)
        .then((h) => {
          if (!alive) return;
          setGroups([...h.groups].reverse());
          setError(null);
        })
        .catch((e: Error) => alive && setError(e.message));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [conn, rev]);
  return (
    <div className="ikb-panel ikb-history" aria-label="History">
      <div className="ikb-sheet-head">
        <span>History</span>
        <Btn icon="close" tip="Close" side="left" onClick={onClose} />
      </div>
      <div className="ikb-history-list">
        {error && <p className="ikb-empty">Could not load history: {error}</p>}
        {!error && !groups && <p className="ikb-empty">Loading…</p>}
        {groups && !groups.length && <p className="ikb-empty">Nothing has happened on this board yet.</p>}
        {groups?.map((g, i) => (
          <button key={g.to} type="button" className={'ikb-history-item' + (viewing === g.to ? ' ikb-active' : '')} onClick={() => onView(g.to)}>
            <span className="ikb-history-meta">
              <span className="ikb-badge" data-kind={g.kind}>{g.kind === 'agent' ? 'agent' : 'human'}</span>
              <b>{g.author}</b>
              <time dateTime={g.ts} title={new Date(g.ts).toLocaleString()}>{relativeTime(g.ts)}</time>
            </span>
            {g.message && g.message !== g.summary && <span className="ikb-history-msg">{g.message}</span>}
            <span className="ikb-history-sum">{g.summary}</span>
            <span className="ikb-history-rev">
              {g.from === g.to ? `rev ${g.to}` : `rev ${g.from}–${g.to}`}
              {i === 0 ? ' · current' : ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function Banner({ rev, canRestore, onBack, onRestore }: { rev: number; canRestore: boolean; onBack: () => void; onRestore: () => void }): ReactElement {
  return (
    <div className="ikb-panel ikb-banner" role="status">
      <span>
        Viewing revision <b>{rev}</b>
      </span>
      {canRestore && (
        <button type="button" className="ikb-pill ikb-primary ikb-restore" onClick={onRestore}>
          Restore this version
        </button>
      )}
      <button type="button" className="ikb-pill ikb-back" onClick={onBack}>
        Back to now
      </button>
    </div>
  );
}
