// End-to-end smoke test of the whiteboard UI, driven like a person would (mouse + keyboard).
// Usage: node apps/web/e2e/smoke.mjs [baseUrl] [outDir]
//   baseUrl defaults to http://127.0.0.1:4518 (vite dev). Uses the local scratch board (#/b/local),
//   so it needs no server. See connected.mjs for the live/server test.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:4518';
const out = process.argv[3] ?? 'test-results';
fs.mkdirSync(out, { recursive: true });

let failed = 0;
const check = (ok, msg) => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${msg}`);
  if (!ok) failed++;
};

const browser = await chromium.launch();

async function open(viewport, theme = 'light', touch = false) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, `page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()) && check(false, `console error: ${m.text()}`));
  await page.goto(`${base}/?theme=${theme}#/b/local`);
  await page.waitForSelector('.ikb-canvas');
  await page.evaluate(() => document.fonts.ready);
  return page;
}
const shapes = (page) => page.evaluate(() => Object.values(window.__inkboard.store.doc.shapes));
const byType = async (page, type) => (await shapes(page)).filter((s) => s.type === type);
// Board → page coordinates through the canvas transform.
const at = (page, x, y) =>
  page.evaluate(([bx, by]) => {
    const svg = document.querySelector('.ikb-canvas');
    const g = svg.querySelector('g[transform]');
    const m = g.getScreenCTM();
    return { x: m.a * bx + m.e, y: m.d * by + m.f };
  }, [x, y]);
async function drag(page, from, to, opts = {}) {
  const a = await at(page, ...from);
  const b = await at(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  const steps = opts.steps ?? 8;
  for (let i = 1; i <= steps; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
  await page.mouse.up();
}
const click = async (page, x, y) => {
  const p = await at(page, x, y);
  await page.mouse.click(p.x, p.y);
};
const tool = (page, name) => page.click(`.ikb-tool-${name}`);

// ── desktop ────────────────────────────────────────────────────────────────
console.log('desktop');
const page = await open({ width: 1280, height: 800 });

// An empty board has its origin in the middle; pan (space + drag) so 0,0 is near the top left.
await page.mouse.move(640, 420);
await page.keyboard.down(' ');
await page.mouse.down();
await page.mouse.move(180, 108, { steps: 4 });
await page.mouse.up();
await page.keyboard.up(' ');
const origin = await at(page, 0, 0);
check(Math.abs(origin.x - 180) < 2 && Math.abs(origin.y - 110) < 2, 'space + drag pans the board');

await tool(page, 'rect');
await drag(page, [100, 100], [300, 220]);
let rect = (await byType(page, 'rect'))[0];
check(rect && Math.abs(rect.w - 200) < 2 && Math.abs(rect.h - 120) < 2, `rectangle drawn 200×120 (got ${rect?.w}×${rect?.h})`);
check((await page.getAttribute('.ikb-tool-select', 'aria-pressed')) === 'true', 'tool returns to select after drawing');

await page.keyboard.press('o');
await drag(page, [520, 100], [720, 220]);
const ellipse = (await byType(page, 'ellipse'))[0];
check(!!ellipse, 'ellipse drawn with the O shortcut');

await page.keyboard.press('a');
await drag(page, [200, 160], [620, 160]);
let arrow = (await byType(page, 'arrow'))[0];
check(arrow?.from.bind === rect.id && arrow?.to.bind === ellipse.id, 'arrow binds to both shapes');

// Label the rectangle: double click, type, click away.
const rp = await at(page, 200, 160);
await page.mouse.dblclick(rp.x + 60, rp.y - 40);
await page.waitForSelector('.ikb-text-editor');
await page.keyboard.type('Ideas');
await page.screenshot({ path: path.join(out, 'editing-label.png') });
{
  // The editor's first line must sit exactly where the label is drawn.
  const ed = await page.locator('.ikb-text-editor').boundingBox();
  const c = await at(page, 200, 160);
  check(Math.abs(ed.x + ed.width / 2 - c.x) < 1.5 && Math.abs(ed.y + (18 * 1.3) / 2 - c.y) < 1.5, 'label editor is centred on the shape');
}
await click(page, 400, 420);
rect = (await byType(page, 'rect'))[0];
check(rect.text === 'Ideas', `rectangle label typed (got ${JSON.stringify(rect.text)})`);

// Free text.
await page.keyboard.press('Escape');
await page.keyboard.press('t');
await click(page, 120, 320);
await page.waitForSelector('.ikb-text-editor');
await page.keyboard.type('Hello board\nsecond line');
// Editor must sit where the committed text will be.
const edBox = await page.locator('.ikb-text-editor').boundingBox();
await page.keyboard.press('Escape');
const text = (await byType(page, 'text'))[0];
check(text?.text === 'Hello board\nsecond line', 'text shape created');
const tp = await at(page, text.x, text.y);
check(Math.abs(edBox.x - tp.x) < 1.5 && Math.abs(edBox.y - tp.y) < 1.5, `text editor aligned with text (${(edBox.x - tp.x).toFixed(1)}, ${(edBox.y - tp.y).toFixed(1)})`);

// Sticky note: click to place, type right away.
await page.keyboard.press('n');
await click(page, 500, 400);
await page.waitForSelector('.ikb-text-editor');
await page.keyboard.type('Remember this');
await page.keyboard.press('Control+Enter');
const note = (await byType(page, 'note'))[0];
check(note?.text === 'Remember this', 'sticky note created and typed in one go');

// Pen.
await page.keyboard.press('p');
{
  const a = await at(page, 760, 300);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 40; i++) await page.mouse.move(a.x + i * 4, a.y + Math.sin(i / 4) * 40);
  await page.mouse.up();
}
const stroke = (await byType(page, 'draw'))[0];
check(stroke && stroke.points.length >= 8 && stroke.w > 120, `pen stroke recorded (${stroke?.points.length / 2} points)`);
check((await page.getAttribute('.ikb-tool-pen', 'aria-pressed')) === 'true', 'pen stays active');
await page.keyboard.press('v');

// Move the rectangle; the bound arrow follows.
const before = await page.evaluate((id) => document.querySelector(`[data-shape="${id}"] path`).getAttribute('d'), arrow.id);
await drag(page, [110, 110], [110, 250]);
rect = (await byType(page, 'rect'))[0];
check(Math.abs(rect.y - 240) < 2, `rectangle moved down by 140 (y=${rect.y})`);
const after = await page.evaluate((id) => document.querySelector(`[data-shape="${id}"] path`).getAttribute('d'), arrow.id);
check(before !== after, 'bound arrow re-rendered after its shape moved');

// Resize with the south-east handle.
{
  const h = await page.locator('[data-handle="se"] rect').last().boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + 60, h.y + 50, { steps: 5 });
  await page.mouse.up();
  const r2 = (await byType(page, 'rect'))[0];
  check(r2.w > rect.w + 40 && r2.h > rect.h + 30, `rectangle resized (${rect.w}×${rect.h} → ${r2.w}×${r2.h})`);
  rect = r2;
}

// Undo / redo.
await page.keyboard.press('Control+z');
check(Math.abs((await byType(page, 'rect'))[0].w - 200) < 2, 'undo reverts the resize');
await page.keyboard.press('Control+Shift+z');
check(Math.abs((await byType(page, 'rect'))[0].w - rect.w) < 1, 'redo re-applies it');

// Style: make the selected rectangle blue with a tint.
await page.click('.ikb-style .ikb-swatch[aria-label="blue"]');
await page.click('.ikb-style button[aria-label="Tint"]');
rect = (await byType(page, 'rect'))[0];
check(rect.color === 'blue' && rect.fill === 'tint', 'style panel changes the selection');

// Copy and paste through the system clipboard.
{
  const n = (await shapes(page)).length;
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  const after = await shapes(page);
  check(after.length === n + 1 && after.filter((s) => s.type === 'rect').length === 2, 'copy + paste duplicates the selected rectangle');
  await page.keyboard.press('Delete');
}

// Arrow handles: bend it, then pull its end off the ellipse.
{
  const g = await page.evaluate((id) => {
    const p = document.querySelector(`[data-shape="${id}"] path`).getPointAtLength(60);
    const m = document.querySelector('.ikb-canvas g[transform]').getScreenCTM();
    return { x: m.a * p.x + m.e, y: m.d * p.y + m.f };
  }, arrow.id);
  await page.mouse.click(g.x, g.y);
  check((await page.evaluate(() => window.__inkboard.handle.current.getSelection()))[0] === arrow.id, 'clicking the arrow selects it');
  const grab = async (name, dx, dy) => {
    const h = await page.locator(`[data-handle="${name}"] circle`).last().boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2 + dx, h.y + h.height / 2 + dy, { steps: 5 });
    await page.mouse.up();
  };
  await grab('bend', 0, 60);
  let a = (await byType(page, 'arrow'))[0];
  check(Math.abs(a.bend) > 30, `bend handle curves the arrow (bend ${a.bend})`);
  await grab('to', -60, -130);
  a = (await byType(page, 'arrow'))[0];
  check(!a.to.bind && a.from.bind === rect.id, 'dragging an end off a shape detaches it');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  a = (await byType(page, 'arrow'))[0];
  check(a.bend === 0 && a.to.bind === ellipse.id, 'two undos restore the arrow');
  await click(page, rect.x + 4, rect.y + rect.h / 2);
}

// Marquee select everything, duplicate, delete the copies.
const n0 = (await shapes(page)).length;
await page.keyboard.press('Control+a');
await page.keyboard.press('Control+d');
check((await shapes(page)).length === n0 * 2, 'duplicate doubles the shapes');
await page.keyboard.press('Delete');
check((await shapes(page)).length === n0, 'delete removes the selection');

// Eraser.
await page.keyboard.press('e');
await drag(page, [740, 300], [940, 300], { steps: 30 });
check((await byType(page, 'draw')).length === 0, 'eraser removes the stroke');
await page.keyboard.press('Control+z');
check((await byType(page, 'draw')).length === 1, 'undo brings it back');
await page.keyboard.press('v');

// Zoom.
const zoomText = () => page.textContent('.ikb-zoom-value');
await page.click('.ikb-fit');
const z1 = await zoomText();
await page.click('.ikb-zoom button[aria-label^="Zoom in"]');
check((await zoomText()) !== z1, `zoom changes (${z1} → ${await zoomText()})`);
await page.keyboard.down('Control');
await page.mouse.move(640, 400);
await page.mouse.wheel(0, 240);
await page.keyboard.up('Control');
await page.click('.ikb-fit');
check((await zoomText()) === z1, 'fit returns to the same zoom');

// Export SVG through the handle and through the menu.
const svg = await page.evaluate(() => window.__inkboard.handle.current.exportSvg());
check(svg.startsWith('<svg') && svg.includes('Ideas') && svg.includes('@font-face'), 'exportSvg() returns a self-contained SVG');
const png = await page.evaluate(async () => (await window.__inkboard.handle.current.exportPng()).size);
check(png > 2000, `exportPng() returns a PNG (${png} bytes)`);
await page.keyboard.press('Escape');
await page.click('.ikb-export');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.ikb-export-svg')]);
check(dl.suggestedFilename() === 'board.svg', 'export menu downloads board.svg');
await dl.saveAs(path.join(out, 'export.svg'));
await page.click('.ikb-export');
const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('.ikb-export-png')]);
await dl2.saveAs(path.join(out, 'export.png'));

// Select the rectangle so the style panel shows, then screenshot.
await click(page, rect.x + 4, rect.y + rect.h / 2);
await page.screenshot({ path: path.join(out, 'desktop-light.png') });

// Same board in dark.
const doc = await page.evaluate(() => window.__inkboard.store.doc);
const dark = await open({ width: 1280, height: 800 }, 'dark');
await dark.evaluate((d) => window.__inkboard.store.commit(Object.values(d.shapes).sort((a, b) => (a.type === 'arrow') - (b.type === 'arrow')).map((shape) => ({ op: 'create', shape }))), doc);
await dark.click('.ikb-fit');
await dark.keyboard.press('a');
await dark.screenshot({ path: path.join(out, 'desktop-dark.png') });
await dark.context().close();

// ── phone ──────────────────────────────────────────────────────────────────
console.log('phone');
for (const theme of ['light', 'dark']) {
  const phone = await open({ width: 390, height: 844 }, theme, true);
  await phone.evaluate((d) => window.__inkboard.store.commit(Object.values(d.shapes).sort((a, b) => (a.type === 'arrow') - (b.type === 'arrow')).map((shape) => ({ op: 'create', shape }))), doc);
  await phone.tap('.ikb-fit');
  await phone.screenshot({ path: path.join(out, `phone-${theme}-board.png`) });
  check((await phone.getAttribute('.ikb-root', 'data-compact')) === 'true', `${theme}: compact layout on a phone`);
  const rail = await phone.locator('.ikb-rail').boundingBox();
  check(rail.y > 700 && rail.width <= 390, `${theme}: tools sit in a bottom bar`);
  const btn = await phone.locator('.ikb-tool-rect').boundingBox();
  check(btn.width >= 40 && btn.height >= 40, `${theme}: touch targets ≥ 40px (${btn.width}×${btn.height})`);
  // Draw with touch: tap the tool, then drag with a synthetic touch pointer.
  await phone.tap('.ikb-tool-rect');
  const n = (await byType(phone, 'rect')).length;
  const c = phone.context();
  const cdp = await c.newCDPSession(phone);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', 60, 120);
  for (let i = 1; i <= 6; i++) await touch('touchMove', 60 + i * 20, 120 + i * 10);
  await touch('touchEnd');
  check((await byType(phone, 'rect')).length === n + 1, `${theme}: rectangle drawn by touch`);
  await phone.click('.ikb-style-toggle'); // (raw CDP touches above leave Chromium's tap detection confused, so click)
  await phone.waitForSelector('.ikb-style');
  await phone.screenshot({ path: path.join(out, `phone-${theme}.png`) });
  const sheet = await phone.locator('.ikb-style').boundingBox();
  check(sheet.x >= 0 && sheet.x + sheet.width <= 390 && sheet.y + sheet.height <= rail.y, `${theme}: style sheet fits above the toolbar`);
  // Pinch with two fingers zooms.
  await phone.click('.ikb-sheet-head .ikb-btn');
  const zoomOf = () => phone.evaluate(() => document.querySelector('.ikb-canvas g[transform]').getScreenCTM().a);
  const z0 = await zoomOf();
  const two = (type, d) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 195 - d, y: 300, id: 1 }, { x: 195 + d, y: 300, id: 2 }] });
  await two('touchStart', 30);
  for (let d = 40; d <= 90; d += 10) await two('touchMove', d);
  await two('touchEnd', 0);
  const z1 = await zoomOf();
  check(z1 > z0 * 2, `${theme}: pinch zooms in (${z0.toFixed(2)} → ${z1.toFixed(2)})`);
  check((await byType(phone, 'rect')).length === n + 1, `${theme}: pinching draws nothing`);
  await phone.context().close();
}

await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
