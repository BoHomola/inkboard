import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { BoardStore, applyOps, emptyDoc, renderSvg } from '@inkboard/core';
import { parseArgs } from '../src/cli-main.js';
import { createServer } from '../src/server.js';
import { Board } from '../src/storage.js';

const run = promisify(execFile);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inkboard-regress-'));
const by = { author: 'tester', kind: 'agent' as const };
const cli = path.resolve(__dirname, '../dist/cli.js');
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('review regressions', () => {
  it.skipIf(!fs.existsSync(cli))('parallel CLI moves all count', async () => {
    const env = { ...process.env, INKBOARD_DIR: tmp };
    await run('node', [cli, 'new', 'par'], { env });
    await run('node', [cli, '-b', 'par', 'add', 'rect', '--x', '0', '--y', '0'], { env });
    await Promise.all(Array.from({ length: 16 }, () => run('node', [cli, '-b', 'par', 'move', 'rect1', '--dx', '1'], { env })));
    const b = Board.open(path.join(tmp, 'par.inkboard'));
    expect((b.head().doc.shapes.rect1 as { x: number }).x).toBe(16);
    b.close();
  }, 20000);

  it('undo steps over revisions that changed nothing visible', () => {
    const b = Board.open(path.join(tmp, 'u.inkboard'), { create: true });
    b.commit([{ op: 'create', shape: { type: 'rect', text: 'A' } }], by);
    b.commit([{ op: 'update', id: 'rect1', props: { text: 'B' } }, { op: 'update', id: 'rect1', props: { text: 'A' } }], by);
    expect(b.undo(by).to).toBe(0);
    expect(Object.keys(b.head().doc.shapes)).toEqual([]);
    expect(() => b.undo(by)).toThrow(/nothing to undo/);
    b.redo(by);
    expect(Object.keys(b.head().doc.shapes)).toEqual(['rect1']);
    b.close();
  });

  it('restore brings back bindings when an id was reused by another kind of shape', () => {
    const b = Board.open(path.join(tmp, 'r.inkboard'), { create: true });
    b.commit([{ op: 'create', shape: { type: 'rect', id: 'target' } }], by);
    b.commit([{ op: 'create', shape: { type: 'arrow', from: { x: -200, y: 0 }, to: 'target' } }], by);
    const want = b.head().doc;
    b.commit([{ op: 'delete', id: 'target' }], by);
    b.commit([{ op: 'create', shape: { type: 'note', id: 'target' } }, { op: 'update', id: 'arrow1', props: { to: 'target' } }], by);
    b.restore(2, by);
    expect(b.head().doc).toEqual(want);
    b.close();
  });

  it('bad URLs and absurd render regions do not hurt the server', async () => {
    const s = createServer({ dir: path.join(tmp, 'srv'), port: 0, publicDir: null });
    const { port } = await s.listen();
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/%E0%A4%A`)).status).toBeLessThan(500);
    expect((await fetch(`${base}/api/boards/%E0%A4%A`)).status).toBe(400);
    await fetch(`${base}/api/boards`, { method: 'POST', body: JSON.stringify({ id: 'g' }) });
    const t = Date.now();
    expect((await fetch(`${base}/api/boards/g/render.svg?grid=1&x=0&y=0&w=1e300&h=1e300`)).status).toBe(200);
    expect(Date.now() - t).toBeLessThan(2000);
    expect((await fetch(`${base}/api/boards`)).status).toBe(200);
    await s.close();
    expect(renderSvg(emptyDoc(), { grid: true, bounds: { x: 0, y: 0, w: 1e7, h: 1e7 }, padding: 0 }).svg.length).toBeLessThan(20000);
  });

  it('browser undo leaves a later change by someone else alone', () => {
    const s = new BoardStore();
    const sent: { id: string; ops: never[] }[] = [];
    s.transport = (c) => sent.push(c as never);
    s.reset(applyOps(emptyDoc(), [{ op: 'create', shape: { type: 'rect', id: 'a', text: 'orig', x: 0, y: 0 } }]).doc, 1);
    s.commit([{ op: 'update', id: 'a', props: { text: 'mine', x: 50 } }]);
    s.receive(2, sent[0].ops, sent[0].id);
    s.receive(3, [{ op: 'update', id: 'a', props: { text: 'theirs' } }]);
    s.undo();
    expect(s.doc.shapes.a).toMatchObject({ text: 'theirs', x: 0 });
  });

  it('flags: explicit false, and a flag is never taken as a value', () => {
    expect(parseArgs(['rm-board', 'x', '--yes=false']).flags.yes).toBeUndefined();
    expect(() => parseArgs(['add', 'rect', '--text', '--color', 'red'])).toThrow(/--text needs a value/);
    expect(parseArgs(['move', 'a', '--dx', '-5']).flags.dx).toBe('-5');
  });
});
