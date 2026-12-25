import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:3456', changeOrigin: true },
      '/ws': {
        target: 'ws://127.0.0.1:3456',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Both the application and Monaco use this helper to load dynamic imports.
          if (id === '\0vite/preload-helper.js') return 'preload-helper';
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('/node_modules/monaco-editor/') || normalized.includes('/node_modules/@monaco-editor/')) {
            return 'monaco-vendor';
          }
          if (normalized.includes('/node_modules/@xterm/')) {
            return 'xterm-vendor';
          }
          if (normalized.includes('/node_modules/react/') || normalized.includes('/node_modules/react-dom/')) {
            return 'react-vendor';
          }
          return undefined;
        },
      },
    },
  },
});
