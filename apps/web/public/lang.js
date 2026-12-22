// Idioma: el elegido en el perfil (localStorage) o el del dispositivo; si la app no lo tiene, inglés. Bloqueante en <head>:
// el HTML está en gallego y no se muestra hasta traducirlo (core/lib/lang.ts).
(function () {
  var root = document.documentElement;
  var tags = navigator.languages ? navigator.languages.slice() : [navigator.language];
  try { tags.unshift(localStorage.getItem('colegas-lang')); } catch (e) {}
  var lang = tags.map(function (t) { return (t || '').slice(0, 2).toLowerCase(); }).find(function (t) { return t === 'gl' || t === 'es' || t === 'en'; }) || 'en';
  root.lang = lang;
  if (lang !== 'gl') root.classList.add('translating');
})();
