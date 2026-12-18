import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Output is CommonJS (package.json has no "type": "module") because sandboxed
// preload scripts cannot be ES modules.
export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: { index: resolve(__dirname, 'electron/main/index.ts') },
      },
    },
  },
  preload: {
    build: {
      outDir: 'out/preload',
      // Sandboxed preloads can only require() a few electron modules, so every
      // dependency must be bundled into the single output file.
      externalizeDeps: false,
      isolatedEntries: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/preload/index.ts'),
          overlay: resolve(__dirname, 'electron/preload/overlay.ts'),
          panel: resolve(__dirname, 'electron/preload/panel.ts'),
          pages: resolve(__dirname, 'electron/preload/pages.ts'),
          sidebar: resolve(__dirname, 'electron/preload/sidebar.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].js' },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src'),
    build: {
      outDir: resolve(__dirname, 'out/renderer'),
      emptyOutDir: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/index.html'),
          overlay: resolve(__dirname, 'src/overlay.html'),
          panel: resolve(__dirname, 'src/panel.html'),
          newtab: resolve(__dirname, 'src/newtab.html'),
          history: resolve(__dirname, 'src/history.html'),
          bookmarks: resolve(__dirname, 'src/bookmarks.html'),
          downloads: resolve(__dirname, 'src/downloads.html'),
          settings: resolve(__dirname, 'src/settings.html'),
          vault: resolve(__dirname, 'src/vault.html'),
          sidebar: resolve(__dirname, 'src/sidebar.html'),
        },
      },
    },
    plugins: [react(), tailwindcss()],
  },
});
