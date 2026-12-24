import { defineConfig } from 'astro/config';

export default defineConfig({
  // Dominio público: canónicas, mapa del sitio y vista previa al compartir.
  site: 'https://colegasapp.com',
  output: 'static',
  trailingSlash: 'never',
  // Sin scripts ni estilos inline: la CSP (public/_headers) solo permite 'self'.
  build: { format: 'file', inlineStylesheets: 'never' },
  vite: {
    build: { assetsInlineLimit: 0 },
    // changeOrigin: false conserva Host (localhost:4321): el Worker valida Origin y construye enlaces con él.
    server: { proxy: { '/api': { target: 'http://localhost:8787', changeOrigin: false } } },
  },
});
