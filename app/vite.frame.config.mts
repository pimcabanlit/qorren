// Builds the Related work diagram's Frame (src/frame/related-graph) into static/related-graph, the
// manifest resource the Frame loads. The output is committed, so a deploy never ships a stale or missing
// diagram; CI rebuilds it and fails if the committed files differ (npm run build:frame:check).
// File names carry no hash, so a rebuild with no change gives the same files.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('./src/frame/related-graph', import.meta.url)),
  base: './',
  logLevel: 'warn',
  build: {
    outDir: fileURLToPath(new URL('./static/related-graph', import.meta.url)),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    // No inline scripts or styles: the Frame's content security policy has no 'unsafe-inline'.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});
