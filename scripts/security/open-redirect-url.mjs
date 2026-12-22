// Auditoría H7: el filtro antiguo "empieza por / y no por //" no basta, porque el parser WHATWG trata "\" como "/"
// en URLs http(s). Compara el filtro antiguo con el actual (apps/web/src/sw/sw.ts y core/scripts/notificaciones.ts).
//   node scripts/security/open-redirect-url.mjs
const origin = 'https://colegas-app.example.workers.dev';
const before = (u) => new URL(u.startsWith('/') && !u.startsWith('//') ? u : '/', origin).href;
function after(u) {
  if (typeof u === 'string' && u.startsWith('/') && !u.startsWith('//') && !u.startsWith('/\\')) {
    try {
      const r = new URL(u, origin);
      if (r.origin === origin) return r.href;
    } catch {}
  }
  return new URL('/', origin).href;
}
for (const u of ['/\\evil.example/x', '/\\/evil.example', '/\t/evil.example', '//evil.example', '/product?id=1']) {
  console.log(JSON.stringify(u).padEnd(22), 'antes →', before(u).padEnd(50), 'ahora →', after(u));
}
