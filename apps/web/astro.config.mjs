import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'static',
  trailingSlash: 'never',
  build: { format: 'file' },
  vite: {
    server: { proxy: { '/api': 'http://localhost:3000' } },
  },
});
