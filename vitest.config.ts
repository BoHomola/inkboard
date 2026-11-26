import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@inkboard/core': path.resolve(__dirname, 'packages/core/src/index.ts') } },
  test: { include: ['packages/*/test/**/*.test.ts'], pool: 'forks' },
});
