import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'static',
  trailingSlash: 'never',
  build: { format: 'file' },
  vite: {
    // changeOrigin: false conserva Host (localhost:4321): el Worker valida Origin y construye enlaces con él.
    server: { proxy: { '/api': { target: 'http://localhost:8787', changeOrigin: false } } },
  },
});
