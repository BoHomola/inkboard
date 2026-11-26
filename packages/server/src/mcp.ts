import fs from 'node:fs';
import readline from 'node:readline';
import { InkboardError, describeDoc, diffDocs, formatDiff, formatHistory, groupRevisions, summarizeOps, type OpInput } from '@inkboard/core';
import { HELP_OPS } from './help.js';
import { renderPng } from './png.js';
import { BoardDir } from './storage.js';

const boardProp = { board: { type: 'string', description: 'Board name (see board_list).' } };

/** The tools the MCP server offers. */
export const MCP_TOOLS = [
  { name: 'board_list', description: 'List the whiteboards: name, head revision, shape count, last change.', inputSchema: { type: 'object', properties: {} } },
  { name: 'board_create', description: 'Create a new, empty whiteboard.', inputSchema: { type: 'object', properties: { board: { type: 'string', description: 'Name: lowercase letters, digits, "-" and "_".' }, title: { type: 'string' } }, required: ['board'] } },
  {
    name: 'board_view',
    description: 'See a whiteboard: a text list of every shape (id, position, size, style, text) and a rendered PNG image with each shape labelled by its id. Use it before editing and after, to verify your work. Pass rev to see an old revision.',
    inputSchema: { type: 'object', properties: { ...boardProp, rev: { type: 'integer', description: 'Revision to view (default: now).' }, image: { type: 'boolean', description: 'Include the PNG (default true).' }, ids: { type: 'boolean', description: 'Label shapes with their ids in the image (default true).' }, grid: { type: 'boolean', description: 'Draw a coordinate grid in the image (default false).' }, scale: { type: 'number', description: 'Image pixels per board unit (default 1).' } }, required: ['board'] },
  },
  {
    name: 'board_edit',
    description: `Change a whiteboard: a list of ops applied together as one revision (all or nothing). Returns what changed and the ids of created shapes.\n\n${HELP_OPS}\nValues: color black gray red orange yellow green teal blue violet pink or #rrggbb; fill none tint solid; size/fontSize s m l xl; dash solid dashed dotted; align left center right; heads none arrow dot. x grows right, y grows down; x,y is the top-left corner. Omit x,y to get a free spot.`,
    inputSchema: { type: 'object', properties: { ...boardProp, ops: { type: 'array', items: { type: 'object' }, description: 'Ops: {op:"create",shape:{type,…}}, {op:"update",id,props:{…}}, {op:"delete",id}.' }, message: { type: 'string', description: 'Why; shown in the history.' } }, required: ['board', 'ops'] },
  },
  { name: 'board_add_image', description: 'Put an image file from disk on a whiteboard.', inputSchema: { type: 'object', properties: { ...boardProp, path: { type: 'string', description: 'Path of a PNG, JPEG, GIF, WebP or SVG file.' }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number', description: 'Width on the board; height follows the picture.' }, alt: { type: 'string', description: 'What the picture shows.' }, message: { type: 'string' } }, required: ['board', 'path'] } },
  { name: 'board_history', description: 'The history of a whiteboard, newest first: who (human or agent), when, why and what changed. Bursts of edits by one author are grouped into one entry (all: true lists every revision).', inputSchema: { type: 'object', properties: { ...boardProp, limit: { type: 'integer', description: 'Entries to show (default 30).' }, all: { type: 'boolean' } }, required: ['board'] } },
  { name: 'board_diff', description: 'What changed between two revisions of a whiteboard: + added, - removed, ~ changed (old → new).', inputSchema: { type: 'object', properties: { ...boardProp, from: { type: 'integer' }, to: { type: 'integer', description: 'Default: now.' } }, required: ['board', 'from'] } },
  { name: 'board_restore', description: 'Bring a whiteboard back to how it was at a revision. Recorded as a new revision, so nothing is lost.', inputSchema: { type: 'object', properties: { ...boardProp, rev: { type: 'integer' }, message: { type: 'string' } }, required: ['board', 'rev'] } },
  { name: 'board_undo', description: 'Step a whiteboard back one change (redo: true steps forward again right after an undo).', inputSchema: { type: 'object', properties: { ...boardProp, redo: { type: 'boolean' } }, required: ['board'] } },
] as const;

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** Run one tool. Exported for tests and for hosts that expose the tools some other way. */
export function callTool(dir: BoardDir, name: string, a: Record<string, unknown>, author: string): Content[] {
  const text = (t: string): Content[] => [{ type: 'text', text: t }];
  const by = { author, kind: 'agent' as const, message: typeof a.message === 'string' ? a.message : '' };
  if (name === 'board_list') {
    const list = dir.list();
    return text(list.length ? list.map((b) => `${b.id} · rev ${b.rev} · ${b.shapes} shapes · changed ${b.updated.slice(0, 16).replace('T', ' ')}Z`).join('\n') : 'There are no boards yet. Create one with board_create.');
  }
  if (name === 'board_create') {
    const b = dir.create(String(a.board ?? ''), typeof a.title === 'string' ? a.title : undefined);
    b.close();
    return text(`Created board "${b.id}".`);
  }
  if (typeof a.board !== 'string') throw new InkboardError('"board" is required');
  const board = dir.open(a.board);
  try {
    switch (name) {
      case 'board_view': {
        const rev = a.rev == null ? board.rev : Number(a.rev);
        const doc = board.docAt(rev);
        const out: Content[] = text(describeDoc(doc, { title: board.title, rev }));
        if (a.image !== false) {
          const r = renderPng(doc, { ids: a.ids !== false, grid: a.grid === true, scale: typeof a.scale === 'number' ? a.scale : 1, resolveAsset: board.resolveAsset });
          out.push({ type: 'image', data: r.png.toString('base64'), mimeType: 'image/png' });
          out.push({ type: 'text', text: `Image: ${r.width}×${r.height} px, shows x ${r.bounds.x}…${r.bounds.x + r.bounds.w}, y ${r.bounds.y}…${r.bounds.y + r.bounds.h}.` });
        }
        return out;
      }
      case 'board_edit': {
        if (!Array.isArray(a.ops)) throw new InkboardError('"ops" must be a list of ops');
        const r = board.commit(a.ops as OpInput[], by);
        const ids = r.applied.flatMap((o) => (o.op === 'create' ? [o.shape.id] : []));
        return text(r.rev == null ? 'No change.' : `rev ${r.rev} · ${r.summary}${ids.length ? `\nCreated ids: ${ids.join(', ')}` : ''}`);
      }
      case 'board_add_image': {
        const file = String(a.path ?? '');
        if (!fs.existsSync(file)) throw new InkboardError(`no such file: ${file}`);
        const asset = board.putAsset(fs.readFileSync(file));
        const k = typeof a.w === 'number' ? a.w / asset.w : Math.min(1, 480 / asset.w, 480 / asset.h);
        const shape: Record<string, unknown> = { type: 'image', src: asset.src, w: Math.round(asset.w * k), h: Math.round(asset.h * k), alt: typeof a.alt === 'string' ? a.alt : file.split('/').pop() };
        if (typeof a.x === 'number') shape.x = a.x;
        if (typeof a.y === 'number') shape.y = a.y;
        const r = board.commit([{ op: 'create', shape: shape as never }], by);
        return text(`rev ${r.rev} · ${r.summary}`);
      }
      case 'board_history': {
        const limit = typeof a.limit === 'number' && a.limit > 0 ? a.limit : 30;
        const groups = groupRevisions(board.revisions({ limit: a.all ? limit : limit * 20 }), a.all ? -1 : undefined).slice(-limit);
        return text(`Board ${JSON.stringify(board.title)} · now at rev ${board.rev}\n${formatHistory(groups)}`);
      }
      case 'board_diff': {
        const from = Number(a.from);
        const to = a.to == null ? board.rev : Number(a.to);
        const da = board.docAt(from);
        const db = board.docAt(to);
        return text(`rev ${from} → rev ${to} · ${summarizeOps(diffDocs(da, db), diffDocs(db, da))}\n\n${formatDiff(da, db)}`);
      }
      case 'board_restore': {
        const r = board.restore(Number(a.rev), by);
        return text(r.rev == null ? 'No change: the board already looks like that revision.' : `rev ${r.rev} · restored rev ${Number(a.rev)} · ${r.summary}`);
      }
      case 'board_undo': {
        const r = a.redo ? board.redo(by) : board.undo(by);
        return text(`rev ${r.rev ?? r.head} · the board is back to the state of rev ${r.to} · ${r.summary}`);
      }
    }
    throw new InkboardError(`unknown tool "${name}"`);
  } finally {
    board.close();
  }
}

/** Serve the Model Context Protocol on stdio (newline-delimited JSON-RPC). */
export function runMcp(opts: { dir?: string; author?: string } = {}): Promise<void> {
  const dir = new BoardDir(opts.dir);
  let author = opts.author ?? '';
  const send = (msg: unknown): void => void process.stdout.write(JSON.stringify(msg) + '\n');
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(line);
    } catch {
      return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
    }
    const { id, method, params = {} } = msg;
    if (id === undefined) return; // notification
    const ok = (result: unknown) => send({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') {
      const client = (params.clientInfo as { name?: string } | undefined)?.name;
      if (!author) author = client || 'agent';
      return ok({
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'inkboard', version: '0.1.0' },
        instructions: 'Whiteboards with full history. Look with board_view (text + picture), change with board_edit, check again with board_view. People may be editing the same board in their browser at the same time.',
      });
    }
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools: MCP_TOOLS });
    if (method === 'tools/call') {
      try {
        return ok({ content: callTool(dir, String(params.name), (params.arguments as Record<string, unknown>) ?? {}, author || 'agent') });
      } catch (e) {
        if (!(e instanceof InkboardError)) console.error(e);
        return ok({ content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
  });
  return new Promise((resolve) => rl.on('close', resolve));
}
