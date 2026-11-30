import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  server: {
    port: 4173,
    strictPort: false,
    watch: {
      awaitWriteFinish: {
        stabilityThreshold: 150,
        pollInterval: 50,
      },
    },
  },
  build: {
    outDir: 'dist-web',
    rollupOptions: {
      input: {
        game: path.resolve(__dirname, 'index.html'),
        viewer: path.resolve(__dirname, 'develop_skills/action-asset-protocol/tools/action-viewer.html'),
      },
    },
  },
});
