import { $ } from './ui.ts';

/**
 * Pestañas con el patrón ARIA tabs (activación automática, flechas/Inicio/Fin) y la pestaña en el hash (#nombre).
 * Cada botón [role=tab] de `root` lleva data-tab="x" y controla el panel #panel-x.
 */
export function initTabs<T extends string>(opts: {
  root: ParentNode;
  tabs: readonly T[];
  fallback: T;
  /** Se llama al cambiar de pestaña (también la primera vez, con prev null). */
  onSelect: (tab: T, prev: T | null) => void;
  /** Si es false (p. ej. aún cargando), el cambio de hash se ignora. */
  active: () => boolean;
}): { select: (tab: T, focus?: boolean) => void; fromHash: () => T } {
  const buttons = [...opts.root.querySelectorAll<HTMLButtonElement>('[role=tab]')];
  const isTab = (s: string): s is T => (opts.tabs as readonly string[]).includes(s);
  let current: T | null = null;

  const fromHash = (): T => {
    const t = location.hash.slice(1);
    return isTab(t) ? t : opts.fallback;
  };

  function select(tab: T, focus = false): void {
    for (const btn of buttons) {
      const on = btn.dataset['tab'] === tab;
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
      $(`#panel-${btn.dataset['tab']}`).hidden = !on;
      if (on) {
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (focus) btn.focus();
      }
    }
    if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
    const prev = current;
    current = tab;
    if (prev !== tab) opts.onSelect(tab, prev);
  }

  for (const btn of buttons) {
    btn.addEventListener('click', () => select(btn.dataset['tab'] as T));
    btn.addEventListener('keydown', (e) => {
      const i = buttons.indexOf(btn);
      let next: number | null = null;
      if (e.key === 'ArrowRight') next = (i + 1) % buttons.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + buttons.length) % buttons.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = buttons.length - 1;
      if (next === null) return;
      e.preventDefault();
      select(buttons[next]!.dataset['tab'] as T, true);
    });
  }
  addEventListener('hashchange', () => {
    if (opts.active()) select(fromHash());
  });
  return { select, fromHash };
}
