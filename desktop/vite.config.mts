import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        chrome: resolve(__dirname, 'src/renderer/chrome.html'),
        pages: resolve(__dirname, 'src/renderer/pages.html'),
      },
    },
  },
});
