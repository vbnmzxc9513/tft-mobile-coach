import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import fs from 'node:fs';
import { bundledDataPackModule } from './scripts/bundled-data-pack.mjs';

export default defineConfig({
  plugins: [react(), {
    name: 'active-data-pack',
    resolveId(id) { return id === 'virtual:tft-data-pack' ? '\0virtual:tft-data-pack' : null; },
    load(id) {
      if (id !== '\0virtual:tft-data-pack') return null;
      const packRoot = path.resolve(__dirname, '../S19').replace(/\\/g, '/');
      const manifestPath = path.join(packRoot, 'current.json');
      this.addWatchFile(manifestPath);
      return bundledDataPackModule(JSON.parse(fs.readFileSync(manifestPath, 'utf-8')))
        .replaceAll('__PACK_ROOT__', packRoot);
    },
  }],
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
