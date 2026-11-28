// End-to-end test of live boards: two browsers and an agent (the CLI) on one board, history, restore, images.
// Usage: node apps/web/e2e/connected.mjs [baseUrl] [outDir]
//   Needs a running inkslate server; baseUrl is the web app (vite dev proxying /api, or the server itself).
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const base = process.argv[2] ?? 'http://127.0.0.1:4518';
const out = process.argv[3] ?? 'test-results';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const cli = path.join(root, 'packages/server/dist/cli.js');
const board = `e2e-${Date.now().toString(36)}`;
fs.mkdirSync(out, { recursive: true });

let failed = 0;
const check = (ok, msg) => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${msg}`);
  if (!ok) failed++;
};
const until = async (fn, ms = 5000) => {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (v || Date.now() - t > ms) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
};

const browser = await chromium.launch();
async function open(author, viewport = { width: 1280, height: 800 }, id = board) {
  const ctx = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, `page error (${author}): ${e.message}`));
  await page.goto(`${base}/?author=${author}#/b/${id}`);
  await page.waitForSelector('.ikb-status[data-status="live"]');
  return page;
}
const shapes = (page) => page.evaluate(() => Object.values(window.__inkslate.store.doc.shapes));
const at = (page, x, y) =>
  page.evaluate(([bx, by]) => {
    const m = document.querySelector('.ikb-canvas g[transform]').getScreenCTM();
    return { x: m.a * bx + m.e, y: m.d * by + m.f };
  }, [x, y]);
async function drag(page, from, to) {
  const a = await at(page, ...from);
  const b = await at(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

try {
  const ann = await open('Ann');
  const ben = await open('Ben');
  check(true, `two people opened board ${board}`);

  // Ann draws; Ben sees it.
  await ann.keyboard.press('r');
  await drag(ann, [-200, -100], [0, 0]);
  check(await until(async () => (await shapes(ben)).some((s) => s.type === 'rect')), "Ben sees Ann's rectangle");

  // Ben labels it; Ann sees the text.
  const rect = (await shapes(ben)).find((s) => s.type === 'rect');
  const c = await at(ben, rect.x + rect.w / 2, rect.y + rect.h / 2);
  await ben.mouse.dblclick(c.x, c.y);
  await ben.waitForSelector('.ikb-text-editor');
  await ben.keyboard.type('Plan');
  await ben.keyboard.press('Escape');
  check(await until(async () => (await shapes(ann)).find((s) => s.id === rect.id)?.text === 'Plan'), "Ann sees Ben's label");

  // An agent adds shapes through the CLI; both browsers see them without reloading.
  if (fs.existsSync(cli)) {
    const run = (...args) => execFileSync('node', [cli, '-b', board, ...args], { encoding: 'utf8', env: { ...process.env, INKSLATE_AUTHOR: 'smoke-agent' } });
    run('add', 'ellipse', 'From the agent', '--x', '120', '--y', '-100', '--color', 'green', '--fill', 'tint', '-m', 'Agent adds a step');
    const seen = await until(async () => (await shapes(ann)).some((s) => s.type === 'ellipse') && (await shapes(ben)).some((s) => s.type === 'ellipse'));
    check(seen, 'both browsers see the shape the agent added with the CLI');
    // …and the agent sees what the humans drew.
    // A label editor opened but not typed in must not overwrite what the agent writes meanwhile.
    await ben.mouse.dblclick(c.x, c.y);
    await ben.waitForSelector('.ikb-text-editor');
    run('set', rect.id, '--text', 'Agent plan');
    await until(async () => (await ben.evaluate((id) => window.__inkslate.store.committedDoc.shapes[id].text, rect.id)) === 'Agent plan');
    const revBefore = await ben.evaluate(() => window.__inkslate.store.rev);
    const away = await at(ben, rect.x - 150, rect.y + 200);
    await ben.mouse.click(away.x, away.y);
    await new Promise((r) => setTimeout(r, 600));
    check((await shapes(ann)).find((s) => s.id === rect.id)?.text === 'Agent plan', "closing an untouched editor keeps the agent's text");
    check((await ben.evaluate(() => window.__inkslate.store.rev)) === revBefore, '…and records no revision');
    run('set', rect.id, '--text', 'Plan');
    await until(async () => (await shapes(ann)).find((s) => s.id === rect.id)?.text === 'Plan');
    const list = run('ls');
    check(/Plan/.test(list), 'the agent reads the label a human typed (inkslate ls)');
  } else {
    console.log('  skip  CLI not built; agent cross-test skipped');
  }

  // Image upload (through the file picker).
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR42mP8z8Dwn4EIwDiqkL4KAbERCAFiPbvRAAAAAElFTkSuQmCC', 'base64');
  const [chooser] = await Promise.all([ann.waitForEvent('filechooser'), ann.click('.ikb-tool-image')]);
  await chooser.setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: png });
  const img = await until(async () => (await shapes(ben)).find((s) => s.type === 'image'));
  check(img && img.src.startsWith('asset:'), `image uploaded and synced (${img?.src})`);
  const loaded = await until(() => ben.evaluate(() => {
    const el = document.querySelector('.ikb-canvas image');
    return !!el && el.getBBox().width > 0 && el.href.baseVal.includes('/assets/');
  }));
  check(loaded, "the image renders in Ben's browser from the server asset URL");

  // Copy the image on this board, paste it on another: it is stored there too.
  {
    await ann.keyboard.press('Control+c');
    const other = await open('Ann', { width: 1280, height: 800 }, `${board}-b`);
    await other.keyboard.press('Control+v');
    const pasted = await until(async () => (await shapes(other)).find((s) => s.type === 'image'));
    check(pasted && pasted.src.startsWith('asset:'), `image pasted on another board (${pasted?.src})`);
    const status = pasted ? (await fetch(`${base}/api/boards/${board}-b/assets/${pasted.src.slice(6)}`)).status : 0;
    check(status === 200, `the other board has its own copy of the image (HTTP ${status})`);
    await other.context().close();
  }

  // Undo is per person: Ann's undo removes her image, not Ben's label.
  await ann.click('.ikb-undo');
  check(await until(async () => !(await shapes(ben)).some((s) => s.type === 'image')), "Ann's undo removes her image for everyone");
  check((await shapes(ben)).find((s) => s.id === rect.id)?.text === 'Plan', "…and leaves Ben's label alone");
  await ann.click('.ikb-redo');
  await until(async () => (await shapes(ben)).some((s) => s.type === 'image'));

  // History: list, preview an old revision, restore it.
  const count = (await shapes(ann)).length;
  await ann.click('.ikb-history-toggle');
  await ann.waitForSelector('.ikb-history-item');
  const items = await ann.locator('.ikb-history-item').count();
  check(items >= 3, `history lists entries (${items})`);
  const histText = await ann.locator('.ikb-history-list').innerText();
  check(/Ann/.test(histText) && /Ben/.test(histText), 'history names both people');
  check(!fs.existsSync(cli) || (/smoke-agent/.test(histText) && /Agent adds a step/.test(histText)), 'history shows the agent, with its message');
  await ann.screenshot({ path: path.join(out, 'connected-history.png') });
  await ann.locator('.ikb-history-item').last().click();
  await ann.waitForSelector('.ikb-banner');
  const shown = await ann.locator('.ikb-canvas [data-shape]').count();
  check(shown === 1, `oldest revision shows only the first shape (${shown})`);
  check((await shapes(ann)).length === count, 'previewing does not change the board');
  await ann.screenshot({ path: path.join(out, 'connected-viewing.png') });
  // Phone: picking an entry closes the sheet and keeps the preview with its banner.
  {
    const phone = await open('Pia', { width: 390, height: 844 });
    await phone.click('.ikb-history-toggle');
    await phone.waitForSelector('.ikb-history-item');
    await phone.locator('.ikb-history-item').last().click();
    await phone.waitForSelector('.ikb-banner');
    check((await phone.locator('.ikb-history').count()) === 0, 'phone: picking a revision closes the history sheet');
    check((await phone.locator('.ikb-canvas [data-shape]').count()) === 1 && (await phone.locator('.ikb-restore').count()) === 1, 'phone: the old revision is shown with Restore / Back to now');
    await phone.screenshot({ path: path.join(out, 'phone-viewing.png') });
    await phone.click('.ikb-back');
    check((await phone.locator('.ikb-banner').count()) === 0 && (await phone.locator('.ikb-canvas [data-shape]').count()) === count, 'phone: Back to now returns to the live board');
    await phone.context().close();
  }
  await ann.click('.ikb-restore');
  check(await until(async () => (await shapes(ben)).length === 1), 'restore brings everyone back to that revision');
  await ann.waitForSelector('.ikb-banner', { state: 'detached' });
  await ann.waitForFunction(() => /restore/i.test(document.querySelector('.ikb-history-item')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  const top = await ann.locator('.ikb-history-item').first().innerText();
  check(/restore/i.test(top), `the restore is itself in the history (${JSON.stringify(top.replace(/\n/g, ' | '))})`);

  // Reload: state persists.
  await ben.reload();
  await ben.waitForSelector('.ikb-status[data-status="live"]');
  check((await shapes(ben)).length === 1, 'the board survives a reload');

  // Board list shows it.
  await ben.goto(`${base}/#/`);
  await ben.waitForSelector('.app-list li');
  check(await ben.locator(`.app-list a[href="#/b/${board}"]`).count() === 1, 'the board list shows the board');
  await ben.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 8000 }).catch(() => check(false, 'board thumbnails did not load'));
  await ben.screenshot({ path: path.join(out, 'board-list.png') });
} finally {
  await fetch(`${base}/api/boards/${board}`, { method: 'DELETE' }).catch(() => {});
  await fetch(`${base}/api/boards/${board}-b`, { method: 'DELETE' }).catch(() => {});
  await browser.close();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
