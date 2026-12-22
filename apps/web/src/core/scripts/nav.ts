// Caixón de navegación en pantallas pequenas (regla 32). El <dialog> modal da fondo, Escape y foco atrapado.
const drawer = document.getElementById('nav-drawer') as HTMLDialogElement | null;
const openBtn = document.getElementById('nav-open');

if (drawer && openBtn) {
  openBtn.addEventListener('click', () => drawer.showModal());
  // Clic en el fondo (fuera del contenido) cierra.
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer) drawer.close();
  });
}
export {};
