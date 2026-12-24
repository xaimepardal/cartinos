# Diseño

Material You con CSS propio. Los tokens están en `apps/web/src/core/styles/tokens.css` y los componentes en `components.css`, en la misma carpeta. Todo el color deriva de la semilla `--md-ref-seed` (`#008856`).

## Paleta

Hex resultante en pantalla. En la app se usa siempre el token.

| Uso | Token (`--md-sys-color-…`) | Claro | Oscuro |
|---|---|---|---|
| Botones, enlaces, marca | `primary` | `#006738` | `#85d9ad` |
| Texto sobre el principal | `on-primary` | `#ffffff` | `#002a11` |
| Destacados | `primary-container` | `#bdefd3` | `#004527` |
| Seleccionado | `secondary-container` | `#d3ecdd` | `#24382d` |
| Fondo de la app | `surface` | `#f3f9f6` | `#0a100d` |
| Tarjetas | `surface-container-low` | `#ebefed` | `#161a17` |
| Texto | `on-surface` | `#141a17` | `#dfe7e2` |
| Texto secundario | `on-surface-variant` | `#3f4b44` | `#b3c2b9` |
| Bordes | `outline` | `#68756e` | `#829088` |
| Error | `error` | `#b7191c` | `#fda297` |
| Día ocupado | `--app-color-busy` | `#ffc184` | `#824103` |

El color de los avatares sin foto sale de `--avatar-hue`.

**Copias en hex.** Donde no llegan los tokens; si cambia la paleta, hay que cambiarlas a mano:

- Barra del navegador: `App.astro`, `theme.ts`, `public/theme.js` y `manifest.webmanifest`.
- Página sin conexión: `sw.ts`.
- Correos: `mail.ts`. Cabecera con el `primary` claro en los dos modos y tarjeta blanca en claro.
- Iconos: `icon.svg` e `icon-maskable.svg`, y sus PNG. La mano mantiene su amarillo.

## Pautas

- Primero móvil (desde 320 px). Dos columnas (`.split`) desde 1200 px; formularios y textos largos, estrechos.
- Claro y oscuro siempre, con contraste AA.
- Tipografía del sistema: texto a 14 y 16 px, títulos a 22 y 24.
- Esquinas de 4 a 28 px con `--md-sys-shape-corner-*`; botones redondeados del todo.
- Botones y campos de 40 a 56 px de alto.
- Transiciones de 150 a 300 ms con `--md-sys-motion-*`, que se anulan con `prefers-reduced-motion`.
- Iconos planos de `Icon.astro`, sin emojis en la interfaz. La única excepción es el logo.
- Títulos completos, sin «…». Acciones secundarias pequeñas, juntas en la esquina inferior.
- Secciones en `SectionCard` (icono, título y resumen), no con títulos sueltos. Sin datos, un solo mensaje con su botón.
- Para cambiar de grupo, tarjetas deslizables en vez de desplegables.
- Las personas, con su foto además del nombre. Las listas de miembros, plegadas.
- La portada pública (`landing.css`) es más expresiva: títulos grandes en negrita, superficies de color con esquinas de 28 a 40 px y textos con humor. Amarillo de la mano y neutros en las superficies; el verde, solo en una tarjeta y en las acciones.
