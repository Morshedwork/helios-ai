import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { realpathSync } from 'node:fs';

export default defineConfig({
  root: realpathSync('frontend'),
  plugins: [react()],
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
  // Keep lazy-loaded chunks available to demo tabs opened before a local rebuild.
  build: { chunkSizeWarningLimit: 850, emptyOutDir: false }
});
