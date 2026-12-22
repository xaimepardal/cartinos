// Barra «Sen conexión a internet» mientras el dispositivo no tenga red.
const bar = document.getElementById('offline-bar');
const update = () => {
  if (bar) bar.hidden = navigator.onLine;
};
for (const event of ['online', 'offline', 'pageshow']) addEventListener(event, update);
update();
export {};
