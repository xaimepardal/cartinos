// Tema guardado ('light' | 'dark'); sin valor se sigue el del sistema. Se carga bloqueante en <head> para evitar el parpadeo.
(function () {
  var COLORS = { light: '#f6faf7', dark: '#111613' };
  var theme = null;
  try { theme = localStorage.getItem('cartinos-theme'); } catch (e) {}
  if (theme !== 'light' && theme !== 'dark') return;
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) { m.setAttribute('content', COLORS[theme]); });
})();
