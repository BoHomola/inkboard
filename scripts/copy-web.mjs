// Copies the built web app into the server package so `inkslate serve` can serve it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'apps/web/dist');
const dst = path.join(root, 'packages/server/public');
if (fs.existsSync(src)) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
  console.log('copied web app → packages/server/public');
} else {
  console.log('apps/web/dist not built; `inkslate serve` will run without the web UI');
}
