import { describe, expect, it } from 'vitest';
import { BoardStore, applyOps, describeDoc, diffDocs, emptyDoc, formatDiff, groupRevisions, hitTest, layoutText, renderSvg, resolveArrow, summarizeOps, type Doc, type Revision } from '../src/index.js';

function sample(): Doc {
  return applyOps(emptyDoc(), [
    { op: 'create', shape: { type: 'rect', x: 0, y: 0, w: 200, h: 100, text: 'Ideas', color: 'blue', fill: 'tint' } },
    { op: 'create', shape: { type: 'ellipse', x: 400, y: 0, text: 'Build' } },
    { op: 'create', shape: { type: 'arrow', from: 'rect1', to: 'ellipse1', text: 'then' } },
    { op: 'create', shape: { type: 'note', x: 0, y: 200, text: 'Remember the milk' } },
    { op: 'create', shape: { type: 'text', x: 300, y: 250, text: 'Hello\nworld' } },
    { op: 'create', shape: { type: 'draw', points: [10, 10, 50, 40, 90, 20], color: 'red' } },
  ]).doc;
}

describe('applyOps', () => {
  it('fills ids, defaults and derived sizes', () => {
    const doc = sample();
    expect(Object.keys(doc.shapes)).toEqual(['rect1', 'ellipse1', 'arrow1', 'note1', 'text1', 'draw1']);
    const t = doc.shapes.text1 as { w: number; h: number };
    expect(t.w).toBeGreaterThan(30);
    expect(t.h).toBeCloseTo(2 * 20 * 1.3, 1);
    const d = doc.shapes.draw1 as { x: number; y: number; w: number; h: number; points: number[] };
    expect([d.x, d.y, d.w, d.h]).toEqual([10, 10, 80, 30]);
    expect(d.points.slice(0, 2)).toEqual([0, 0]);
  });

  it('inverse undoes exactly', () => {
    const doc = sample();
    const res = applyOps(doc, [
      { op: 'update', id: 'rect1', props: { x: 50, text: 'A much longer label that needs to wrap over several lines to fit in the box' } },
      { op: 'delete', id: 'ellipse1' },
      { op: 'create', shape: { type: 'rect', id: 'new' } },
    ]);
    expect((res.doc.shapes.arrow1 as { to: { bind?: string } }).to.bind).toBeUndefined();
    expect((res.doc.shapes.rect1 as { h: number }).h).toBeGreaterThan(100);
    const back = applyOps(res.doc, res.inverse).doc;
    expect(back).toEqual(doc);
  });

  it('gives helpful errors', () => {
    const doc = sample();
    expect(() => applyOps(doc, [{ op: 'update', id: 'rect9', props: { x: 1 } }])).toThrow(/no shape with id "rect9"/);
    expect(() => applyOps(doc, [{ op: 'update', id: 'rect1', props: { colour: 'red' } }])).toThrow(/not a property of rect/);
    expect(() => applyOps(doc, [{ op: 'update', id: 'rect1', props: { color: 'purple' } }])).toThrow(/violet/);
    expect(() => applyOps(doc, [{ op: 'create', shape: { type: 'arrow', from: 'rect1', to: 'nope' } }])).toThrow(/no shape with id "nope"/);
    expect(applyOps(doc, [{ op: 'update', id: 'rect9', props: { x: 1 } }], { lenient: true }).applied).toEqual([]);
  });

  it('diffDocs reproduces the target', () => {
    const a = sample();
    const b = applyOps(a, [{ op: 'delete', id: 'note1' }, { op: 'update', id: 'text1', props: { text: 'changed' } }, { op: 'create', shape: { type: 'rect', text: 'x' } }]).doc;
    expect(applyOps(a, diffDocs(a, b)).doc).toEqual(b);
    expect(applyOps(b, diffDocs(b, a)).doc).toEqual(a);
    expect(formatDiff(a, b)).toMatch(/^\+ rect2/m);
  });
});

describe('geometry', () => {
  it('bound arrows stop at shape edges', () => {
    const doc = sample();
    const g = resolveArrow(doc.shapes.arrow1 as never, doc);
    expect(g.a.x).toBeGreaterThan(200);
    expect(g.a.x).toBeLessThan(215);
    expect(g.b.x).toBeLessThan(400);
  });
  it('hit testing prefers what is on top and passes through hollow shapes', () => {
    const doc = sample();
    expect(hitTest(doc, { x: 100, y: 50 })?.id).toBe('rect1');
    expect(hitTest(doc, { x: 300, y: 50 })?.id).toBe('arrow1');
    expect(hitTest(doc, { x: 900, y: 900 })).toBeNull();
  });
});

describe('text + render + describe', () => {
  it('wraps', () => {
    const l = layoutText('the quick brown fox jumps over the lazy dog', 18, 120);
    expect(l.lines.length).toBeGreaterThan(2);
    expect(l.width).toBeLessThanOrEqual(120);
  });
  it('renders svg and escapes text', () => {
    const doc = applyOps(sample(), [{ op: 'create', shape: { type: 'text', text: '<script>alert(1)</script> & "q"' } }]).doc;
    const r = renderSvg(doc, { ids: true, grid: true });
    expect(r.svg).not.toContain('<script>');
    expect(r.svg).toContain('&lt;script&gt;');
    expect(r.width).toBeGreaterThan(400);
  });
  it('describes', () => {
    const out = describeDoc(sample(), { title: 'demo', rev: 3 });
    expect(out).toContain('Board "demo" · rev 3 · 6 shapes');
    expect(out).toMatch(/arrow1\s+arrow\s+rect1 → ellipse1/);
  });
  it('summarizes and groups', () => {
    const a = emptyDoc();
    const r1 = applyOps(a, [{ op: 'create', shape: { type: 'rect', text: 'Ideas' } }]);
    const r2 = applyOps(r1.doc, [{ op: 'update', id: 'rect1', props: { x: 300 } }]);
    const r3 = applyOps(r2.doc, [{ op: 'delete', id: 'rect1' }]);
    expect(summarizeOps(r1.applied, r1.inverse)).toBe('added rect "Ideas" (rect1)');
    expect(summarizeOps(r2.applied, r2.inverse)).toBe('moved rect1');
    expect(summarizeOps(r3.applied, r3.inverse)).toBe('deleted rect "Ideas" (rect1)');
    const mk = (rev: number, r: typeof r1, sec: number): Revision => ({ rev, author: 'bo', kind: 'human', ts: new Date(1e12 + sec * 1000).toISOString(), message: '', summary: summarizeOps(r.applied, r.inverse), ops: r.applied, inverse: r.inverse });
    const groups = groupRevisions([mk(1, r1, 0), mk(2, r2, 5), mk(3, r3, 500)]);
    expect(groups.map((g) => [g.from, g.to])).toEqual([[1, 2], [3, 3]]);
    expect(groups[0].summary).toBe('added rect "Ideas" (rect1)');
  });
});

describe('BoardStore', () => {
  it('commits, previews, undoes', () => {
    const s = new BoardStore();
    s.commit([{ op: 'create', shape: { type: 'rect', id: 'a', x: 0, y: 0 } }]);
    s.preview([{ op: 'update', id: 'a', props: { x: 99 } }]);
    expect((s.doc.shapes.a as { x: number }).x).toBe(99);
    expect((s.committedDoc.shapes.a as { x: number }).x).toBe(0);
    s.commit([{ op: 'update', id: 'a', props: { x: 50 } }]);
    expect((s.doc.shapes.a as { x: number }).x).toBe(50);
    s.undo();
    expect((s.doc.shapes.a as { x: number }).x).toBe(0);
    s.redo();
    expect((s.doc.shapes.a as { x: number }).x).toBe(50);
    s.undo();
    s.undo();
    expect(Object.keys(s.doc.shapes)).toEqual([]);
  });
  it('converges with a server that orders a remote change first', () => {
    const s = new BoardStore();
    const sent: { id: string; ops: unknown[] }[] = [];
    s.transport = (c) => sent.push(c);
    s.reset(applyOps(emptyDoc(), [{ op: 'create', shape: { type: 'rect', id: 'a', x: 0, y: 0 } }]).doc, 1);
    s.commit([{ op: 'update', id: 'a', props: { x: 10 } }]);
    expect((s.doc.shapes.a as { x: number }).x).toBe(10);
    s.receive(2, [{ op: 'update', id: 'a', props: { x: 77, y: 5 } }]);
    expect(s.doc.shapes.a).toMatchObject({ x: 10, y: 5 });
    s.receive(3, sent[0].ops as never, sent[0].id);
    expect(s.doc.shapes.a).toMatchObject({ x: 10, y: 5 });
    expect(s.pendingCount).toBe(0);
  });
});
