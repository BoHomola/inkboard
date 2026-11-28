import fs from 'node:fs';
import path from 'node:path';
import {
  InkslateError, applyOps, describeDoc, diffDocs, docBounds, formatDiff, formatHistory, groupRevisions, moveOps, renderSvg, shapeBox, summarizeOps,
  type Box, type Doc, type OpInput, type Shape,
} from '@inkslate/core';
import { HELP, HELP_HTTP, HELP_OPS } from './help.js';
import { renderPng } from './png.js';
import { BOARD_EXT, Board, BoardDir, type Author } from './storage.js';

const BOOL = new Set(['json', 'ids', 'grid', 'dark', 'all', 'yes', 'help', 'transparent', 'version', 'human']);
const SHORT: Record<string, string> = { b: 'board', m: 'message', h: 'help' };
const ALIAS: Record<string, string> = { font: 'fontSize', 'font-size': 'fontSize', 'start-head': 'startHead', 'end-head': 'endHead', width: 'w', height: 'h' };

interface Args {
  _: string[];
  flags: Record<string, string | true>;
}

export function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--') || (/^-[a-zA-Z]$/.test(a) && a !== '-')) {
      const short = !a.startsWith('--');
      let key = a.replace(/^--?/, '');
      let val: string | true | undefined;
      const eq = key.indexOf('=');
      if (eq >= 0) {
        val = key.slice(eq + 1);
        key = key.slice(0, eq);
      }
      key = short ? SHORT[key] ?? key : ALIAS[key] ?? key;
      if (BOOL.has(key)) {
        if (val === undefined || !['false', '0', 'no'].includes(String(val))) out.flags[key] = true;
        else delete out.flags[key];
        continue;
      }
      if (val === undefined) {
        const next = argv[i + 1];
        if (next === undefined || /^--[a-zA-Z]/.test(next) || /^-[a-zA-Z]$/.test(next)) throw new InkslateError(`--${key} needs a value`);
        val = argv[++i];
      }
      out.flags[key] = val;
    } else out._.push(a);
  }
  return out;
}

const NUMERIC = new Set(['x', 'y', 'w', 'h', 'bend', 'z']);
const SHAPE_FLAGS = new Set(['x', 'y', 'w', 'h', 'color', 'fill', 'size', 'dash', 'text', 'fontSize', 'align', 'wrap', 'from', 'to', 'bend', 'startHead', 'endHead', 'points', 'src', 'alt', 'z', 'type']);
const unescape = (s: string): string => s.replace(/\\n/g, '\n').replace(/\\t/g, '  ');

function endArg(v: string): unknown {
  const m = /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*$/.exec(v);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : v;
}

/** Shape properties given as flags. */
function propsFromFlags(flags: Args['flags']): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flags)) {
    if (!SHAPE_FLAGS.has(k)) continue;
    if (v === true) throw new InkslateError(`--${k} needs a value`);
    if (NUMERIC.has(k)) {
      if (v.trim() === '' || !Number.isFinite(Number(v))) throw new InkslateError(`--${k} must be a number, got "${v}"`);
      props[k] = Number(v);
    } else if (k === 'wrap') props[k] = v === 'none' || v === '0' ? null : Number(v);
    else if (k === 'from' || k === 'to') props[k] = endArg(v);
    else if (k === 'text' || k === 'alt') props[k] = unescape(v);
    else if (k === 'points') {
      props[k] = v.trim().startsWith('[') ? JSON.parse(v) : v.trim().split(/[\s;]+/).flatMap((p) => p.split(',').map(Number));
    } else props[k] = v;
  }
  return props;
}

const KNOWN_FLAGS = new Set([...SHAPE_FLAGS, 'board', 'message', 'author', 'json', 'dir', 'human', 'id', 'right-of', 'left-of', 'below', 'above', 'gap', 'dx', 'dy', 'ids', 'grid', 'rev', 'scale', 'dark', 'only', 'padding', 'transparent', 'limit', 'all', 'yes', 'title', 'port', 'host', 'cors', 'help', 'version']);

function out(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : text + '\n');
}

function intArg(v: string | true | undefined, name: string): number {
  if (v === undefined || v === true || !/^\d+$/.test(v)) throw new InkslateError(`${name} must be a revision number${v === undefined ? '' : `, got "${String(v)}"`}`);
  return Number(v);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function place(doc: Doc, shape: Record<string, unknown>, flags: Args['flags']): void {
  const rel = (['right-of', 'left-of', 'below', 'above'] as const).find((k) => flags[k] !== undefined);
  if (!rel) return;
  if (shape.type === 'arrow') throw new InkslateError(`--${rel} does not apply to arrows; use --from and --to`);
  const refId = String(flags[rel]);
  const ref = doc.shapes[refId];
  if (!ref) throw new InkslateError(`--${rel}: no shape with id "${refId}". Existing ids: ${Object.keys(doc.shapes).slice(0, 10).join(', ') || '(none)'}`);
  const gap = flags.gap === undefined ? 40 : Number(flags.gap);
  if (!Number.isFinite(gap)) throw new InkslateError('--gap must be a number');
  const rb = shapeBox(ref, doc);
  // Build the shape once at the origin to learn its size.
  const probe = applyOps(doc, [{ op: 'create', shape: { ...shape, id: 'probe.tmp', x: 0, y: 0 } as never }]).doc.shapes['probe.tmp'] as Exclude<Shape, { type: 'arrow' }>;
  const pos: Record<string, [number, number]> = {
    'right-of': [rb.x + rb.w + gap, rb.y + rb.h / 2 - probe.h / 2],
    'left-of': [rb.x - gap - probe.w, rb.y + rb.h / 2 - probe.h / 2],
    below: [rb.x + rb.w / 2 - probe.w / 2, rb.y + rb.h + gap],
    above: [rb.x + rb.w / 2 - probe.w / 2, rb.y - gap - probe.h],
  };
  if (shape.x === undefined) shape.x = Math.round(pos[rel][0]);
  if (shape.y === undefined) shape.y = Math.round(pos[rel][1]);
}

const boundsText = (b: Box): string => `x ${Math.round(b.x)}…${Math.round(b.x + b.w)}, y ${Math.round(b.y)}…${Math.round(b.y + b.h)}`;

export async function main(argv: string[]): Promise<void> {
  try {
    await run(argv);
  } catch (e) {
    if (e instanceof InkslateError || e instanceof SyntaxError) {
      process.stderr.write(`inkslate: ${e.message}\n`);
      process.exitCode = 1;
    } else throw e;
  }
}

async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  const { flags } = args;
  const cmd = args._.shift() ?? 'help';
  const json = flags.json === true;

  if (flags.version) return out('inkslate 0.1.0');
  if (cmd === 'help' || flags.help) {
    const topic = cmd === 'help' ? args._[0] : undefined;
    return out(topic === 'ops' || topic === 'shapes' || topic === 'batch' ? HELP_OPS : topic === 'http' || topic === 'api' ? HELP_HTTP : HELP);
  }
  for (const k of Object.keys(flags)) {
    if (!KNOWN_FLAGS.has(k)) throw new InkslateError(`unknown flag --${k}. See: inkslate help`);
  }

  const dir = new BoardDir(typeof flags.dir === 'string' ? flags.dir : undefined);
  const by: Author & { message: string } = {
    author: typeof flags.author === 'string' ? flags.author : process.env.INKSLATE_AUTHOR || 'agent',
    kind: flags.human || process.env.INKSLATE_KIND === 'human' ? 'human' : 'agent',
    message: typeof flags.message === 'string' ? flags.message : '',
  };

  const boardFlag = typeof flags.board === 'string' ? flags.board : process.env.INKSLATE_BOARD;
  const isFile = (n: string) => n.includes('/') || n.endsWith(BOARD_EXT);
  const open = (): Board => {
    if (boardFlag) return isFile(boardFlag) ? Board.open(path.resolve(boardFlag)) : dir.open(boardFlag);
    const ids = dir.ids();
    if (ids.length === 1) return dir.open(ids[0]);
    throw new InkslateError(ids.length ? `which board? Use -b <name>. Boards: ${ids.join(', ')}` : `there are no boards yet in ${dir.dir}. Create one with: inkslate new <name>`);
  };
  const done = (board: Board, r: { rev: number | null; head: number; summary: string; applied?: unknown[] }, extra: Record<string, unknown> = {}): void => {
    if (json) out(JSON.stringify({ board: board.id, rev: r.rev, head: r.head, summary: r.summary, ...extra }));
    else out(r.rev == null ? `no change (still rev ${r.head})` : `rev ${r.rev} · ${r.summary}`);
  };

  switch (cmd) {
    case 'boards': {
      const list = dir.list();
      if (json) return out(JSON.stringify(list));
      if (!list.length) return out(`no boards in ${dir.dir}. Create one with: inkslate new <name>`);
      const w = Math.max(...list.map((b) => b.id.length));
      return out(list.map((b) => `${b.id.padEnd(w)}  rev ${String(b.rev).padEnd(4)} ${String(b.shapes).padStart(3)} shapes  ${b.updated.slice(0, 16).replace('T', ' ')}Z${b.title !== b.id ? `  ${JSON.stringify(b.title)}` : ''}`).join('\n'));
    }
    case 'new': {
      const name = args._[0] ?? boardFlag;
      const title = typeof flags.title === 'string' ? flags.title : undefined;
      const b = name && isFile(name) ? Board.open(path.resolve(name), { create: true, title }) : dir.create(name, title);
      out(json ? JSON.stringify(b.info()) : `created board "${b.id}" (${b.path})`);
      return b.close();
    }
    case 'rm-board': {
      const name = args._[0];
      if (!name) throw new InkslateError('usage: inkslate rm-board <name> --yes');
      if (!flags.yes) throw new InkslateError(`this deletes board "${name}" and its whole history. Repeat with --yes to confirm`);
      dir.remove(name);
      return out(`deleted board "${name}"`);
    }
    case 'serve': {
      const { createServer } = await import('./server.js');
      const s = createServer({ dir: dir.dir, port: flags.port ? Number(flags.port) : undefined, host: typeof flags.host === 'string' ? flags.host : undefined, cors: typeof flags.cors === 'string' ? flags.cors : undefined });
      const a = await s.listen();
      out(`inkslate serving ${dir.dir}\n  http://${a.host}:${a.port}`);
      const stop = () => void s.close().then(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    }
    case 'mcp': {
      const { runMcp } = await import('./mcp.js');
      return runMcp({ dir: dir.dir, author: typeof flags.author === 'string' ? flags.author : process.env.INKSLATE_AUTHOR });
    }
  }

  const board = open();
  try {
    const head = board.head();
    const revFlag = flags.rev !== undefined ? intArg(flags.rev, '--rev') : undefined;
    const at = revFlag !== undefined ? { rev: revFlag, doc: board.docAt(revFlag) } : head;
    const needIds = (usage: string): string[] => {
      if (!args._.length) throw new InkslateError(`usage: inkslate ${usage}`);
      return args._;
    };

    switch (cmd) {
      case 'ls':
      case 'list':
      case 'describe': {
        for (const id of args._) if (!at.doc.shapes[id]) throw new InkslateError(`no shape with id "${id}". Run "inkslate ls" without ids to see all`);
        if (json) return out(JSON.stringify({ board: board.id, title: board.title, rev: at.rev, shapes: Object.values(at.doc.shapes).filter((s) => !args._.length || args._.includes(s.id)) }));
        return out(describeDoc(at.doc, { title: board.title, rev: at.rev, only: args._.length ? args._ : undefined }));
      }
      case 'get': {
        const [id] = needIds('get <id>');
        const s = at.doc.shapes[id];
        if (!s) throw new InkslateError(`no shape with id "${id}". See: inkslate ls`);
        return out(JSON.stringify(s, null, 2));
      }
      case 'add': {
        let type = args._.shift();
        if (!type) throw new InkslateError('usage: inkslate add <rect|ellipse|diamond|note|text|arrow|line|draw|image> [text] [--flags]');
        const props = propsFromFlags(flags);
        delete props.type;
        if (type === 'line') {
          type = 'arrow';
          props.endHead ??= 'none';
        }
        if (type === 'box') type = 'rect';
        if (type === 'sticky') type = 'note';
        const shape: Record<string, unknown> = { type, ...props };
        if (typeof flags.id === 'string') shape.id = flags.id;
        if (type === 'image') {
          const source = args._.shift() ?? (props.src as string | undefined);
          if (!source) throw new InkslateError('usage: inkslate add image <file|url> [--x --y --w --alt "what it shows"]');
          let natural: { w: number; h: number } | null = null;
          if (/^(https?:|data:image\/|asset:)/.test(source)) shape.src = source;
          else {
            if (!fs.existsSync(source)) throw new InkslateError(`no such file: ${source}`);
            const a = board.putAsset(fs.readFileSync(source));
            shape.src = a.src;
            natural = a;
            shape.alt ??= path.basename(source);
          }
          if (natural && natural.w > 0 && natural.h > 0) {
            const ratio = natural.h / natural.w;
            if (shape.w != null && shape.h == null) shape.h = Math.round(Number(shape.w) * ratio);
            else if (shape.h != null && shape.w == null) shape.w = Math.round(Number(shape.h) / ratio);
            else if (shape.w == null && shape.h == null) {
              const k = Math.min(1, 480 / natural.w, 480 / natural.h);
              shape.w = Math.round(natural.w * k);
              shape.h = Math.round(natural.h * k);
            }
          }
        } else if (args._.length && shape.text === undefined) {
          shape.text = unescape(args._.join(' '));
        }
        const r = board.commit((h) => {
          place(h.doc, shape, flags);
          return [{ op: 'create', shape: shape as never }];
        }, by);
        const made = r.applied.flatMap((o) => (o.op === 'create' ? [o.shape] : []));
        return done(board, r, { ids: made.map((s) => s.id), shapes: made });
      }
      case 'set':
      case 'update': {
        const ids = needIds('set <id…> --prop value …');
        const props = propsFromFlags(flags);
        if (!Object.keys(props).length) throw new InkslateError('nothing to set: give at least one property, e.g. --color red --text "New label"');
        return done(board, board.commit(ids.map((id) => ({ op: 'update', id, props })), by));
      }
      case 'move': {
        const ids = needIds('move <id…> --dx N --dy N   (or --x N --y N)');
        if (flags.dx === undefined && flags.dy === undefined && flags.x === undefined && flags.y === undefined) throw new InkslateError('move needs --dx/--dy (a distance) or --x/--y (a position)');
        const dx0 = flags.dx !== undefined ? Number(flags.dx) : 0;
        const dy0 = flags.dy !== undefined ? Number(flags.dy) : 0;
        const tx = flags.x !== undefined ? Number(flags.x) : null;
        const ty = flags.y !== undefined ? Number(flags.y) : null;
        if (![dx0, dy0, tx ?? 0, ty ?? 0].every(Number.isFinite)) throw new InkslateError('move distances and positions must be numbers');
        return done(board, board.commit((h) => {
          for (const id of ids) if (!h.doc.shapes[id]) throw new InkslateError(`no shape with id "${id}". See: inkslate ls`);
          const b = docBounds(h.doc, ids)!;
          return moveOps(h.doc, ids, tx != null ? tx - b.x : dx0, ty != null ? ty - b.y : dy0);
        }, by));
      }
      case 'front':
      case 'back': {
        const ids = needIds(`${cmd} <id…>`);
        return done(board, board.commit((h) => {
          const zs = Object.values(h.doc.shapes).map((s) => s.z);
          const edge = cmd === 'front' ? Math.max(0, ...zs) : Math.min(0, ...zs);
          return ids.map((id, i) => ({ op: 'update' as const, id, props: { z: cmd === 'front' ? edge + 1 + i : edge - ids.length + i } }));
        }, by));
      }
      case 'rm':
      case 'delete': {
        const ids = needIds('rm <id…>');
        return done(board, board.commit(ids.map((id) => ({ op: 'delete', id })), by));
      }
      case 'clear':
        return done(board, board.commit((h) => Object.keys(h.doc.shapes).map((id) => ({ op: 'delete' as const, id })), { ...by, message: by.message || 'clear board' }));
      case 'batch': {
        const src = args._[0] && args._[0] !== '-' ? fs.readFileSync(args._[0], 'utf8') : await readStdin();
        let data: unknown;
        try {
          data = JSON.parse(src);
        } catch (e) {
          throw new InkslateError(`batch input is not valid JSON: ${(e as Error).message}. See: inkslate help ops`);
        }
        const ops = Array.isArray(data) ? data : (data as { ops?: unknown } | null)?.ops;
        if (!Array.isArray(ops)) throw new InkslateError('batch input must be a JSON list of ops, or {"ops": [...], "message": "…"}. See: inkslate help ops');
        const message = by.message || (!Array.isArray(data) && typeof (data as { message?: unknown }).message === 'string' ? (data as { message: string }).message : '');
        const r = board.commit(ops as OpInput[], { ...by, message });
        return done(board, r, { ids: r.applied.flatMap((o) => (o.op === 'create' ? [o.shape.id] : [])) });
      }
      case 'shot':
      case 'screenshot':
      case 'export': {
        const file = path.resolve(args._[0] ?? `${board.id}.png`);
        const ext = path.extname(file).toLowerCase();
        const ro = {
          ids: flags.ids === true, grid: flags.grid === true, theme: flags.dark ? ('dark' as const) : ('light' as const),
          scale: flags.scale !== undefined ? Number(flags.scale) : undefined,
          padding: flags.padding !== undefined ? Number(flags.padding) : undefined,
          only: typeof flags.only === 'string' ? flags.only.split(',').filter(Boolean) : undefined,
          background: flags.transparent ? (false as const) : undefined,
          resolveAsset: board.resolveAsset,
        };
        if (ro.scale !== undefined && !(ro.scale > 0)) throw new InkslateError('--scale must be a positive number');
        if (ro.only) for (const id of ro.only) if (!at.doc.shapes[id]) throw new InkslateError(`--only: no shape with id "${id}"`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (ext === '.json') {
          fs.writeFileSync(file, JSON.stringify({ inkslate: 1, title: board.title, rev: at.rev, doc: at.doc }, null, 2));
          return out(json ? JSON.stringify({ file, rev: at.rev }) : `wrote ${file} · rev ${at.rev}`);
        }
        let width: number, height: number, bounds: Box;
        if (ext === '.svg') {
          const r = renderSvg(at.doc, ro);
          fs.writeFileSync(file, r.svg);
          ({ width, height, bounds } = r);
        } else if (ext === '.png') {
          const r = renderPng(at.doc, ro);
          fs.writeFileSync(file, r.png);
          ({ width, height, bounds } = r);
        } else throw new InkslateError(`cannot write "${path.basename(file)}": use a .png, .svg or .json file name`);
        const count = ro.only ? ro.only.length : Object.keys(at.doc.shapes).length;
        return out(json ? JSON.stringify({ file, width, height, rev: at.rev, bounds, shapes: count }) : `wrote ${file} · ${width}×${height} px · rev ${at.rev} · ${count} shape${count === 1 ? '' : 's'} · shows ${boundsText(bounds)}`);
      }
      case 'log':
      case 'history': {
        const limit = flags.limit !== undefined ? Number(flags.limit) : 30;
        if (!(limit > 0)) throw new InkslateError('--limit must be a positive number');
        const groups = groupRevisions(board.revisions({ limit: flags.all ? limit : limit * 20 }), flags.all ? -1 : undefined).slice(-limit);
        if (json) return out(JSON.stringify({ board: board.id, head: head.rev, entries: groups }));
        return out(`Board ${JSON.stringify(board.title)} · now at rev ${head.rev}\n${formatHistory(groups)}`);
      }
      case 'show': {
        const rev = intArg(args._[0], 'show <rev>:');
        const r = board.revision(rev);
        if (json) return out(JSON.stringify(r));
        const diff = formatDiff(board.docAt(rev - 1), board.docAt(rev));
        return out(`rev ${r.rev} · ${r.kind} ${r.author} · ${r.ts.slice(0, 19).replace('T', ' ')}Z${r.message ? `\n${JSON.stringify(r.message)}` : ''}\n${r.summary}\n\n${diff}`);
      }
      case 'diff': {
        const a = intArg(args._[0], 'diff <revA> [revB]:');
        const b = args._[1] !== undefined ? intArg(args._[1], 'diff <revA> [revB]:') : head.rev;
        const da = board.docAt(a);
        const db = board.docAt(b);
        const ops = diffDocs(da, db);
        const summary = summarizeOps(ops, diffDocs(db, da));
        if (json) return out(JSON.stringify({ from: a, to: b, summary, ops }));
        return out(`rev ${a} → rev ${b} · ${summary}\n\n${formatDiff(da, db)}`);
      }
      case 'restore': {
        const rev = intArg(args._[0], 'restore <rev>:');
        return done(board, board.restore(rev, by));
      }
      case 'undo':
      case 'redo': {
        const r = cmd === 'undo' ? board.undo(by) : board.redo(by);
        if (json) return done(board, r, { stateOf: r.to });
        return out(`rev ${r.rev ?? r.head} · ${cmd === 'undo' ? 'undid' : 'redid'}: board is back to the state of rev ${r.to} · ${r.summary}`);
      }
      default:
        throw new InkslateError(`unknown command "${cmd}". See: inkslate help`);
    }
  } finally {
    board.close();
  }
}
