import { h } from './ui.ts';

export const PIN_LENGTH = 4;

export type PinInput = {
  /** Dígitos escritos (puede tener menos de 4). */
  value(): string;
  clear(): void;
  focus(): void;
  setDisabled(disabled: boolean): void;
  /** Sacudida y estado de error (la quita al volver a escribir). Sin animación con prefers-reduced-motion. */
  error(): void;
};

type Options = {
  /** Se llama al completar los 4 dígitos (escribiendo o pegando). */
  onComplete?: (pin: string) => void;
  /** Se llama en cada cambio. */
  onChange?: (pin: string) => void;
  /** autocomplete="one-time-code" en la primera casilla (registro). En ajustes de admin, no. */
  oneTimeCode?: boolean;
};

const digitsOf = (s: string) => s.replace(/\D/g, '');

/**
 * Cuatro casillas de un dígito (regla 27). Avance automático, Backspace a la anterior, flechas, y pegar o autorrellenar
 * los 4 dígitos de una vez los reparte. `container` recibe la clase .pin y las casillas.
 */
export function createPinInput(container: HTMLElement, opts: Options = {}): PinInput {
  const boxes = Array.from({ length: PIN_LENGTH }, (_, i) =>
    h('input', {
      class: 'pin__digit',
      type: 'text',
      inputmode: 'numeric',
      pattern: '[0-9]',
      maxlength: String(PIN_LENGTH), // permite que el autorrelleno de iOS meta el código entero en la primera
      autocomplete: i === 0 && opts.oneTimeCode ? 'one-time-code' : 'off',
      'aria-label': `Díxito ${i + 1} de ${PIN_LENGTH}`,
      spellcheck: 'false',
    }),
  );
  container.classList.add('pin');
  container.replaceChildren(...boxes);

  const value = () => boxes.map((b) => b.value).join('');
  /** Valor de cada casilla antes del último evento input. */
  const previous: string[] = [];
  let lastCompleted = '';

  const changed = () => {
    boxes.forEach((b, j) => (previous[j] = b.value));
    container.classList.remove('pin--error');
    const v = value();
    opts.onChange?.(v);
    if (v.length === PIN_LENGTH && /^\d+$/.test(v)) {
      // Evita enviar dos veces el mismo PIN por eventos duplicados (input + paste).
      if (v !== lastCompleted) {
        lastCompleted = v;
        opts.onComplete?.(v);
      }
    } else lastCompleted = '';
  };

  /** Escribe `digits` desde la casilla `from` y deja el foco en la siguiente vacía (o la última). */
  const fill = (from: number, digits: string) => {
    let i = from;
    for (const d of digits) {
      if (i >= PIN_LENGTH) break;
      boxes[i]!.value = d;
      i++;
    }
    boxes[Math.min(i, PIN_LENGTH - 1)]!.focus();
    changed();
  };

  boxes.forEach((box, i) => {
    box.addEventListener('focus', () => box.select());
    box.addEventListener('input', () => {
      let d = digitsOf(box.value);
      const prev = previous[i] ?? '';
      box.value = '';
      // Teclado virtual sobre una casilla con dígito no seleccionado: "3" + "5" → "35"; vale el nuevo.
      if (prev && d.length === 2 && d.startsWith(prev)) d = d.slice(1);
      if (d.length === 0) return changed();
      // Varios dígitos de golpe (autorrelleno de "one-time-code" o teclados que pegan): se reparten.
      fill(d.length >= PIN_LENGTH ? 0 : i, d.length >= PIN_LENGTH ? d.slice(0, PIN_LENGTH) : d);
    });
    box.addEventListener('paste', (e) => {
      e.preventDefault();
      const d = digitsOf(e.clipboardData?.getData('text') ?? '');
      if (!d) return;
      fill(d.length >= PIN_LENGTH ? 0 : i, d.slice(0, PIN_LENGTH));
    });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace') {
        e.preventDefault();
        if (box.value) box.value = '';
        else if (i > 0) {
          boxes[i - 1]!.value = '';
          boxes[i - 1]!.focus();
        }
        changed();
      } else if (e.key === 'Delete') {
        e.preventDefault();
        box.value = '';
        changed();
      } else if (e.key === 'ArrowLeft' && i > 0) {
        e.preventDefault();
        boxes[i - 1]!.focus();
      } else if (e.key === 'ArrowRight' && i < PIN_LENGTH - 1) {
        e.preventDefault();
        boxes[i + 1]!.focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        boxes[e.key === 'Home' ? 0 : PIN_LENGTH - 1]!.focus();
      } else if (e.key.length === 1 && /\d/.test(e.key) && !e.ctrlKey && !e.metaKey) {
        // Sobrescribe la casilla aunque ya tenga dígito y avanza.
        e.preventDefault();
        fill(i, e.key);
      }
    });
  });

  container.addEventListener('animationend', () => container.classList.remove('pin--shake'));

  return {
    value,
    clear() {
      for (const b of boxes) b.value = '';
      previous.length = 0;
      lastCompleted = '';
    },
    focus() {
      const first = boxes.find((b) => !b.value) ?? boxes[0]!;
      first.focus();
    },
    setDisabled(disabled) {
      for (const b of boxes) b.disabled = disabled;
    },
    error() {
      container.classList.remove('pin--shake');
      // Reinicia la animación aunque ya estuviera puesta.
      void container.offsetWidth;
      container.classList.add('pin--error', 'pin--shake');
    },
  };
}
