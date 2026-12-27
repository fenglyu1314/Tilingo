import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ command }) => ({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    // 生产构建强制指向单一 React CJS 实现，避免 Vite 预构建缓存引发双实例
    alias: command === 'build'
      ? [{ find: /^react$/, replacement: resolve(root, 'node_modules/react/cjs/react.production.js') }]
      : [],
  },
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    rollupOptions: {
      input: {
        main: resolve(root, 'index.html'),
        preview: resolve(root, 'preview.html'),
        tileEditor: resolve(root, 'tile-editor.html'),
        settings: resolve(root, 'settings.html'),
        panelLayers: resolve(root, 'panel-layers.html'),
        panelTiles: resolve(root, 'panel-tiles.html'),
        panelPalette: resolve(root, 'panel-palette.html'),
        panelColor: resolve(root, 'panel-color.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/scheduler/')) {
            return 'react-vendor';
          }
        },
      },
    },
  },
}));
