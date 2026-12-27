import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const host = process.env.TAURI_DEV_HOST;
const pixiStub = path.resolve(__dirname, 'src/stubs/empty-pixi.ts');

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@pixi/app': pixiStub,
      '@pixi/core': pixiStub,
      '@pixi/display': pixiStub,
      '@pixi/filter-blur': pixiStub,
      '@pixi/filter-bulge-pinch': pixiStub,
      '@pixi/filter-color-matrix': pixiStub,
      '@pixi/sprite': pixiStub,
    },
  },
  clearScreen: false,
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'zustand'],
          'vendor-fluent': ['@fluentui/react-components', '@fluentui/react-icons'],
          'vendor-lyric': [
            '@applemusic-like-lyrics/lyric',
            '@applemusic-like-lyrics/core',
            '@applemusic-like-lyrics/react',
          ],
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**', '**/sidecar/**'],
    },
  },
});
