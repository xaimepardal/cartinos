import { LANGS } from '@colegas/shared';
import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ site }) => {
  const abs = (path: string) => new URL(path, site).href;
  const alternates = [...LANGS.map((l) => [l, `/${l}`]), ['x-default', '/']]
    .map(([l, path]) => `<xhtml:link rel="alternate" hreflang="${l}" href="${abs(path!)}"/>`).join('');
  const urls = LANGS.map((l) => `<url><loc>${abs(`/${l}`)}</loc>${alternates}</url>`).join('\n');
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls}
</urlset>
`, { headers: { 'content-type': 'application/xml' } });
};
