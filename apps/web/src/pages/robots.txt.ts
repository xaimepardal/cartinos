import type { APIRoute } from 'astro';

// Sin Disallow: las pantallas privadas llevan noindex, que solo se ve si se pueden rastrear.
export const GET: APIRoute = ({ site }) => new Response(`User-agent: *\nAllow: /\n\nSitemap: ${new URL('/sitemap.xml', site).href}\n`);
