import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/cli-main.js';
import { callTool } from '../src/mcp.js';
import { renderPng } from '../src/png.js';
import { createServer, type InkslateServer } from '../src/server.js';
import { Board, BoardDir } from '../src/storage.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inkslate-test-'));
const by = { author: 'tester', kind: 'agent' as const };
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('Board (one SQLite file)', () => {
  it('records revisions and rebuilds any of them', () => {
    const b = Board.open(path.join(tmp, 'a.inkslate'), { create: true });
    for (let i = 0; i < 60; i++) b.commit([{ op: 'create', shape: { type: 'rect', text: `n${i}`, x: i * 10, y: 0 } }], by);
    expect(b.rev).toBe(60);
    expect(Object.keys(b.docAt(0).shapes)).toHaveLength(0);
    expect(Object.keys(b.docAt(24).shapes)).toHaveLength(24);
    expect(Object.keys(b.docAt(37).shapes)).toHaveLength(37);
    expect(Object.keys(b.docAt(60).shapes)).toHaveLength(60);
    expect(() => b.docAt(61)).toThrow(/no revision 61/);
    expect(b.revision(3).summary).toBe('added rect "n2" (rect3)');
    b.close();
    const again = Board.open(path.join(tmp, 'a.inkslate'));
    expect(again.head().rev).toBe(60);
    again.close();
  });

  it('never reuses ids and is atomic', () => {
    const b = Board.open(path.join(tmp, 'b.inkslate'), { create: true });
    b.commit([{ op: 'create', shape: { type: 'rect' } }, { op: 'create', shape: { type: 'rect' } }], by);
    b.commit([{ op: 'delete', id: 'rect2' }], by);
    const r = b.commit([{ op: 'create', shape: { type: 'rect' } }], by);
    expect(r.applied[0]).toMatchObject({ shape: { id: 'rect3' } });
    expect(() => b.commit([{ op: 'create', shape: { type: 'note' } }, { op: 'update', id: 'missing', props: { x: 1 } }], by)).toThrow(/no shape/);
    expect(b.rev).toBe(3);
    expect(b.head().doc.shapes.note1).toBeUndefined();
    // Same commit id twice: applied once.
    const first = b.commit([{ op: 'create', shape: { type: 'note' } }], { ...by, commitId: 'c1' });
    const dup = b.commit([{ op: 'create', shape: { type: 'note' } }], { ...by, commitId: 'c1' });
    expect(dup.rev).toBe(first.rev);
    expect(b.rev).toBe(4);
    b.close();
  });

  it('undo, redo and restore are new revisions with linear-editor semantics', () => {
    const b = Board.open(path.join(tmp, 'c.inkslate'), { create: true });
    const texts = () => Object.values(b.head().doc.shapes).map((s) => (s as { text: string }).text).sort().join('');
    for (const t of ['a', 'b', 'c']) b.commit([{ op: 'create', shape: { type: 'rect', text: t } }], by);
    expect(b.undo(by).to).toBe(2);
    expect(texts()).toBe('ab');
    expect(b.undo(by).to).toBe(1);
    expect(texts()).toBe('a');
    expect(b.redo(by).to).toBe(2);
    expect(texts()).toBe('ab');
    b.commit([{ op: 'create', shape: { type: 'rect', text: 'd' } }], by);
    expect(() => b.redo(by)).toThrow(/nothing to redo/);
    // Undo steps over the undone "c": abd → ab → a → (empty).
    b.undo(by);
    expect(texts()).toBe('ab');
    b.undo(by);
    expect(texts()).toBe('a');
    b.undo(by);
    expect(texts()).toBe('');
    expect(() => b.undo(by)).toThrow(/nothing to undo/);
    b.restore(3, by);
    expect(texts()).toBe('abc');
    expect(b.revision(b.rev).message).toBe('restore rev 3');
    b.close();
  });

  it('two processes can write the same file', () => {
    const file = path.join(tmp, 'd.inkslate');
    const a = Board.open(file, { create: true });
    const b = Board.open(file);
    a.commit([{ op: 'create', shape: { type: 'rect' } }], by);
    b.commit([{ op: 'create', shape: { type: 'rect' } }], by);
    a.commit([{ op: 'create', shape: { type: 'rect' } }], by);
    expect(Object.keys(b.head().doc.shapes).sort()).toEqual(['rect1', 'rect2', 'rect3']);
    a.close();
    b.close();
  });

  it('stores images and renders them headlessly', () => {
    const b = Board.open(path.join(tmp, 'e.inkslate'), { create: true });
    b.commit([{ op: 'create', shape: { type: 'rect', text: 'Příliš žluťoučký', fill: 'solid', color: 'blue' } }], by);
    const first = renderPng(b.head().doc);
    expect(first.png.subarray(1, 4).toString()).toBe('PNG');
    const asset = b.putAsset(first.png);
    expect(asset).toMatchObject({ mime: 'image/png', w: first.width, h: first.height });
    expect(() => b.putAsset(Buffer.from('hello'))).toThrow(/not a supported image/);
    b.commit([{ op: 'create', shape: { type: 'image', src: asset.src, w: 100, h: 50 } }], by);
    const second = renderPng(b.head().doc, { resolveAsset: b.resolveAsset, ids: true, grid: true, scale: 2 });
    expect(second.width).toBeGreaterThan(first.width);
    b.close();
  });
});

describe('HTTP server', () => {
  let s: InkslateServer;
  let base: string;
  beforeAll(async () => {
    s = createServer({ dir: path.join(tmp, 'served'), port: 0, publicDir: null, pollMs: 40 });
    const a = await s.listen();
    base = `http://127.0.0.1:${a.port}/api/boards`;
  });
  afterAll(() => s.close());
  const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('creates, edits, describes, renders, diffs', async () => {
    expect((await post(base, { id: 'web' })).status).toBe(201);
    expect((await post(base, { id: 'web' })).status).toBe(409);
    expect((await post(base, { id: 'web', ifMissing: true })).status).toBe(200);
    expect((await post(base, { id: 'Bad Name' })).status).toBe(400);
    const c = await (await post(`${base}/web/commit`, { ops: [{ op: 'create', shape: { type: 'rect', text: 'hi' } }], author: 'bo', kind: 'human' })).json();
    expect(c).toMatchObject({ rev: 1, summary: 'added rect "hi" (rect1)' });
    expect((await post(`${base}/web/commit`, { ops: [{ op: 'update', id: 'nope', props: { x: 1 } }] })).status).toBe(400);
    expect((await post(`${base}/web/commit`, { ops: [{ op: 'update', id: 'nope', props: { x: 1 } }], lenient: true })).status).toBe(200);
    expect(await (await fetch(`${base}/web/describe`)).text()).toContain('rect1');
    const png = await fetch(`${base}/web/render.png?ids=1&scale=2`);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect((await fetch(`${base}/web/render.svg`)).headers.get('content-type')).toContain('image/svg+xml');
    expect((await (await fetch(`${base}/web/diff?from=0`)).json()).text).toMatch(/^\+ rect1/);
    expect((await (await fetch(`${base}/web/history`)).json()).groups[0]).toMatchObject({ author: 'bo', kind: 'human' });
    expect((await fetch(`${base}/missing`)).status).toBe(404);
    expect((await fetch(`${base}/web/doc?rev=99`)).status).toBe(404);
    const list = await (await fetch(base)).json();
    expect(list.boards[0]).toMatchObject({ id: 'web', rev: 1, shapes: 1 });
  });

  it('streams commits made over HTTP and by another process', async () => {
    const res = await fetch(`${base}/web/events`);
    const reader = res.body!.getReader();
    let buf = '';
    const until = async (re: RegExp) => {
      const end = Date.now() + 3000;
      while (!re.test(buf) && Date.now() < end) {
        const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), 500))]);
        if (r && r.value) buf += Buffer.from(r.value).toString();
      }
      expect(buf).toMatch(re);
    };
    await until(/event: hello/);
    await post(`${base}/web/commit`, { ops: [{ op: 'create', shape: { type: 'note', text: 'http' } }], commitId: 'abc' });
    await until(/"commitId":"abc"/);
    const other = Board.open(path.join(tmp, 'served', 'web.inkslate'));
    other.commit([{ op: 'create', shape: { type: 'text', text: 'from the cli' } }], by);
    other.close();
    await until(/from the cli/);
    await reader.cancel();
  });

  it('uploads and serves images', async () => {
    const png = renderPng({ shapes: {} }).png;
    const up = await (await fetch(`${base}/web/assets`, { method: 'POST', body: png })).json();
    expect(up.src).toMatch(/^asset:/);
    const got = await fetch(`${base}/web/assets/${up.id}`);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect((await fetch(`${base}/web/assets`, { method: 'POST', body: 'nope' })).status).toBe(400);
  });
});

describe('MCP tools and CLI parsing', () => {
  it('view returns text and an image', () => {
    const dir = new BoardDir(path.join(tmp, 'mcp'));
    callTool(dir, 'board_create', { board: 'm' }, 'claude');
    const edit = callTool(dir, 'board_edit', { board: 'm', ops: [{ op: 'create', shape: { type: 'rect', text: 'x' } }], message: 'first' }, 'claude');
    expect(edit[0]).toMatchObject({ text: expect.stringContaining('Created ids: rect1') });
    const view = callTool(dir, 'board_view', { board: 'm' }, 'claude');
    expect(view.map((c) => c.type)).toEqual(['text', 'image', 'text']);
    expect(callTool(dir, 'board_history', { board: 'm' }, 'claude')[0]).toMatchObject({ text: expect.stringContaining('agent claude') });
    expect(() => callTool(dir, 'board_view', { board: 'zzz' }, 'claude')).toThrow(/no board named/);
  });
  it('parses flags, including negative numbers and --h', () => {
    const a = parseArgs(['-b', 'x', 'move', 'r1', '--dx', '-40', '--h', '20', '--ids', '-m', 'why', '--color=red']);
    expect(a._).toEqual(['move', 'r1']);
    expect(a.flags).toEqual({ board: 'x', dx: '-40', h: '20', ids: true, message: 'why', color: 'red' });
  });
});
