import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));
const pkg = (p: string) => path.join(root, '../../packages', p);

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@inkslate/react/style.css', replacement: pkg('react/src/style.css') },
      { find: '@inkslate/react', replacement: pkg('react/src/index.ts') },
      { find: '@inkslate/core', replacement: pkg('core/src/index.ts') },
    ],
  },
  server: {
    host: '127.0.0.1',
    allowedHosts: ['.goomba.boserver.org'],
    proxy: { '/api': { target: process.env.INKSLATE_API ?? 'http://127.0.0.1:4517', changeOrigin: false } },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
