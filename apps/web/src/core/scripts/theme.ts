import { tr } from '../i18n.ts';
// Botón de la top app bar: alterna claro/oscuro y guarda la elección (ver public/theme.js).
const KEY = 'colegas-theme';
const COLORS = { light: '#f3f9f6', dark: '#0a100d' } as const;
type Mode = keyof typeof COLORS;

const media = matchMedia('(prefers-color-scheme: dark)');
const button = document.querySelector<HTMLButtonElement>('#theme-toggle');

function current(): Mode {
  const forced = document.documentElement.dataset.theme;
  if (forced === 'light' || forced === 'dark') return forced;
  return media.matches ? 'dark' : 'light';
}

function render(): void {
  if (!button) return;
  const mode = current();
  button.dataset.mode = mode;
  button.setAttribute('aria-label', mode === 'dark' ? tr('Cambiar ao tema claro') : tr('Cambiar ao tema escuro'));
}

function apply(mode: Mode): void {
  document.documentElement.dataset.theme = mode;
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute('content', COLORS[mode]);
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // Sin almacenamiento (modo privado estricto): el cambio vale solo para esta página.
  }
  render();
}

button?.addEventListener('click', () => apply(current() === 'dark' ? 'light' : 'dark'));
media.addEventListener('change', render);
render();
