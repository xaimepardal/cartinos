# Cartiños — Plan de implementación

Gastos recurrentes compartidos. Un usuario crea un producto (p. ej. Spotify 10 €/mes), asigna a otros usuarios una parte (importe fijo o %) y la app acumula cada mes lo que cada uno debe hasta que se marca como pagado.

Repo: `xaimepardal/cartinos` (privado).

## Restricciones

- HTML + CSS + TypeScript puro. Sin frameworks de UI ni de servidor. Astro solo como generador estático (sin islas React/Vue/Svelte).
- Backend con `node:http` y `node:sqlite` (sin Express/Hono/ORM).
- Diseño Material You minimalista hecho **solo con CSS** (custom properties). Sin `@material/web` ni librerías de componentes.
- Últimas versiones LTS/estables de todo. Al hacer scaffold, resolver con `npm view <pkg> version` y fijar versión exacta (sin `^`).
  - Node **26 LTS** (`.nvmrc`, `engines`, imagen Docker `node:26-slim`).
  - TypeScript **7.0.2**, Astro **7.4.14**, `@types/node` **26.6.11**, `uqr` **0.1.3** (fijadas en F0).
  - TS 7 no expone API de compilador, así que `@astrojs/check` no se usa: la lógica de cliente vive en `.ts` (no inline en `.astro`) y se comprueba con `tsc`.
- Dependencias mínimas. Cualquier dependencia de runtime nueva requiere justificación en el PR.

## Estructura

```
cartinos/
├─ package.json            # npm workspaces, scripts raíz
├─ tsconfig.base.json      # strict, erasableSyntaxOnly, verbatimModuleSyntax
├─ packages/shared/        # tipos de la API + lógica de dominio pura (dinero, reparto, periodos)
├─ apps/api/               # node:http + node:sqlite; sirve /api/* y el build estático de web
│  ├─ src/db/migrations/   # 001_init.sql, ...  (aplicadas al arrancar, tabla schema_migrations)
│  └─ src/routes/
└─ apps/web/               # Astro (output: static) + <script> TS + CSS
```

- La API se ejecuta como `.ts` directamente con Node 26 (type stripping); `tsc --noEmit` solo para type-check.
- Dev: `astro dev` con proxy de Vite `/api → http://localhost:3000`. Prod: un único proceso Node sirve API + `apps/web/dist`.
- Tests: `node --test`. Nada de Jest/Vitest.

## Modelo de datos (SQLite, tablas `STRICT`)

Dinero siempre en **céntimos (INTEGER)**. Porcentajes en **puntos básicos** (100 % = 10000). Periodo = `'YYYY-MM'`.

```sql
users        (id INTEGER PK, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
              access_key_lookup TEXT UNIQUE NOT NULL,   -- HMAC-SHA256(secret, key)
              access_key_enc BLOB NOT NULL,             -- AES-256-GCM(secret, key) iv|tag|ct
              avatar BLOB NULL, avatar_mime TEXT NULL, avatar_updated_at TEXT NULL,
              created_at TEXT)
sessions     (token_hash TEXT PK, user_id → users, created_at, last_seen_at, user_agent)

products     (id PK, owner_id → users, name, monthly_cost_cents INTEGER CHECK > 0,
              image BLOB NULL, image_mime TEXT NULL, image_updated_at TEXT NULL,
              start_period TEXT, archived_at NULL, created_at)
shares       (id PK, product_id → products, user_id → users,
              kind TEXT CHECK IN ('fixed','percent'), value INTEGER CHECK > 0,
              start_period TEXT, end_period NULL,
              UNIQUE(product_id, user_id))
charges      (id PK, share_id → shares, period TEXT, amount_cents INTEGER,
              paid_at NULL, paid_marked_by NULL → users,
              UNIQUE(share_id, period))
```

## Reglas de dominio (en `packages/shared`, 100 % testeadas)

1. `username`: único, sin distinguir mayúsculas, `^[a-z0-9_.-]{3,24}$`. Es el único dato obligatorio.
2. El propietario paga el producto y **nunca tiene deuda consigo mismo**: no puede tener `share` ni `charge` en su propio producto.
3. La suma de shares **puede ser menor** que el coste. No puede superarlo: validar `Σ importe_mes ≤ monthly_cost_cents`. La parte del propietario (`coste − Σ shares`) se calcula al vuelo y se muestra solo como dato informativo ("tu parte"); no entra en saldos ni totales.
4. Importe mensual de una share: `fixed → value`; `percent → round_half_up(cost * value / 10000)`.
5. **Cargos perezosos**, sin cron: antes de leer saldos, `syncCharges(now)` hace `INSERT OR IGNORE` de un `charge` por share y periodo desde `max(start_period)` hasta el mes actual (sin pasar `end_period` ni `archived_at`). Idempotente.
6. El importe se congela en el `charge`. Editar coste o share solo recalcula cargos **no pagados del mes en curso**; los meses anteriores no se tocan.
7. Deuda = Σ `charges` no pagados. Se acumula mes a mes (Andrea no paga → debe 2, 4, 6…).
8. Marcar pagado: lo puede hacer el deudor o el propietario (se guarda `paid_marked_by`). Desmarcar: solo el propietario. Opción "pagar todo lo pendiente" por share.
9. Visibilidad: un producto lo ven su propietario y sus participantes. Cada participante ve solo su share; el propietario ve todas.

## Autenticación: enlace personal

Sin contraseñas que recordar, códigos, SMS ni notificaciones. Cada usuario tiene **un único enlace personal, reutilizable sin límite y sin caducidad** (solo cambia si el propio usuario lo regenera). Actúa como llave y lo guarda donde quiera (marcador, gestor de contraseñas, notas).

- Formato: `https://<host>/acceso#k=<access_key>`. La clave va en el **fragmento**, que el navegador no envía al servidor, así que no aparece en logs, proxies ni `Referer`.
- `access_key`: 32 bytes aleatorios en base64url. No incluye el username, así que cambiar de username no afecta al enlace.
- Almacenamiento: como el usuario debe poder volver a verlo, se guarda **cifrado** (AES-256-GCM, `node:crypto`) y se busca por HMAC. El secreto va en `CARTINOS_SECRET` (env, 32 bytes); sin él la API no arranca. Si se pierde el secreto, todos los enlaces quedan inválidos y hay que regenerarlos con el CLI.
- **Alta**: elegir `username`; tras crearse la cuenta se muestra el enlace con copiar y QR, y un aviso de que hay que guardarlo. Después se puede consultar siempre desde el perfil.
- `/acceso`: el script lee `location.hash`, hace `POST /api/auth/key {key}`, el servidor responde con una cookie de sesión y el cliente limpia la URL con `history.replaceState`.
- Sesión: cookie `HttpOnly; Secure; SameSite=Lax`, 1 año. Tabla `sessions` con hash del token. Abrir el enlace en cualquier dispositivo crea una sesión nueva.
- **Regenerar enlace** (si se filtra): invalida la clave anterior y cierra todas las sesiones del usuario.
- **Recuperación** (enlace perdido): CLI de admin `npm run admin -- reset-key <username>`, que imprime un enlace nuevo.
- Rate limit en `/auth/key` por IP (en memoria, p. ej. 10/min).
- CSRF: `SameSite=Lax` + exigir `Content-Type: application/json` + comprobar `Origin` en peticiones mutantes.
- Todo en un módulo `auth/` aislado, por si más adelante se añaden passkeys.

## API (JSON, prefijo `/api`)

Los tipos de request/response viven en `packages/shared/src/api.ts` y son el contrato entre agentes.

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/auth/register` | `{username}` → crea usuario + sesión, devuelve `access_key` (única vez) |
| POST | `/auth/key` | `{key}` → sesión |
| POST | `/auth/key/rotate` | nueva `access_key`, cierra las demás sesiones |
| POST | `/auth/logout` | |
| GET | `/me` | usuario actual + resumen: total que debo / me deben |
| PATCH | `/me` | `{username}` (regla 1, 409 si existe) |
| GET | `/me/access-link` | devuelve el enlace personal completo (`Cache-Control: no-store`) |
| PUT / DELETE | `/me/avatar` | sube (cuerpo binario `image/webp`, máx. 100 KB) / elimina |
| GET | `/users/:id/avatar` | imagen con `ETag` = `avatar_updated_at`; 404 si no tiene |
| GET | `/users?q=` | búsqueda por prefijo de username (para añadir participantes) |
| GET/POST | `/products` | listar con saldos ya calculados para la home (`myDebtCents` o `owedBy: [{user, cents}]`) / crear |
| GET/PATCH/DELETE | `/products/:id` | detalle con shares y saldos / editar / archivar |
| PUT | `/products/:id/shares` | reemplaza el conjunto de shares (validación regla 3) |
| PUT / DELETE / GET | `/products/:id/image` | igual que el avatar (WebP, 256 px, máx. 100 KB, `ETag`); solo el propietario escribe |
| GET | `/charges?status=unpaid` | mis cargos pendientes (como deudor) |
| POST | `/charges/:id/pay` · `/charges/:id/unpay` | reglas 8 |
| POST | `/shares/:id/pay-all` | paga todo lo pendiente |

Errores: `{error: {code, message}}` con el status HTTP correcto. Validación manual en `packages/shared/validate.ts`.

## Frontend

Páginas Astro estáticas, y los datos se piden por `fetch` desde `<script>` TS:

Interfaz deliberadamente simple: tres pantallas principales más el perfil.

- `/`: sin sesión, registro. Con sesión:
  - Lista de productos (propios y en los que participo), cada uno en una fila con imagen, nombre y deuda pendiente:
    - Si participo: lo que **debo** yo.
    - Si soy propietario: lo que **me deben**, desglosado por persona (avatar + importe).
  - Abajo, fijo, el **total**: "Debes X €" y "Te deben Y €".
  - FAB "+" para crear un producto.
- `/product?id=`: detalle del producto.
  - Cabecera con imagen, nombre y precio mensual (y "tu parte" si eres propietario).
  - Lista de **meses no pagados** agrupada por persona (o solo los míos si participo). Cada mes con un botón o checkbox para **marcarlo como pagado**, y "marcar todo".
  - El propietario ve además un acceso a editar.
- `/product/new` y `/product/edit?id=`: formulario.
  - Nombre, imagen/icono del producto (mismo procesado en cliente que el avatar; si no hay imagen, la inicial) y precio mensual.
  - Participantes: buscar usuario por username, añadirlo y fijar su parte en **€ o %** (selector por fila). Muestra en vivo la suma asignada y lo que queda para el propietario; bloquea si supera el precio.
  - Cualquier usuario puede crear productos; quien lo crea es el propietario.
- **Menú de perfil** (avatar en la top app bar → `/perfil`):
  - Foto: elegir imagen, recortarla a un cuadrado de 256 px y convertirla a WebP **en el cliente** con `<canvas>`, sin procesado de imágenes en el servidor. Botón quitar. Sin foto: círculo con la inicial (CSS).
  - Username: campo editable con validación en vivo.
  - Enlace de acceso: el enlace visible, botón **copiar** (`navigator.clipboard`) y debajo el **QR** en SVG.
  - Regenerar enlace (con diálogo de confirmación) y cerrar sesión.
- `/acceso#k=` → canjea la clave por sesión y redirige a `/`.

Diseño:
- `styles/tokens.css`: tokens Material You (`--md-sys-color-*`, `--md-sys-shape-corner-*`, `--md-sys-typescale-*`). Paleta derivada de un color semilla con `oklch()` + `color-mix()`; claro/oscuro con `light-dark()` y `color-scheme`.
- Componentes en CSS puro: botón filled/tonal/text, card, list item, text field outlined, chip, FAB, snackbar, top app bar. Clases semánticas, sin utilidades tipo Tailwind.
- Mobile-first, sin JS para layout. Accesible (focus visible, contraste AA, `prefers-reduced-motion`).
- Formato de moneda con `Intl.NumberFormat('es-ES', {style:'currency', currency:'EUR'})`.

## Fases para agentes

Cada fase termina con `npm run check` (type-check + tests) en verde y un PR pequeño.

**F0. Scaffold (1 agente, bloqueante)**
- Workspaces, tsconfig, versiones fijadas, `.nvmrc`, scripts `dev`/`build`/`check`/`start`.
- `packages/shared/src/api.ts` con todos los tipos del contrato.
- CI GitHub Actions: `npm ci && npm run check && npm run build`.
- ✅ `npm run dev` levanta web + api; `GET /api/health` → 200.

**F1. En paralelo**
- **A, dominio + BD**: migraciones, reglas 1–7 en `shared` con tests (redondeo, periodos, sync idempotente, cambio de coste).
- **B, sistema de diseño**: `tokens.css` + componentes + página `/styleguide` con todos los componentes en claro/oscuro.

**F2. En paralelo (depende de F1-A)**
- **A, auth y perfil**: register, canje de clave, cifrado/HMAC de la clave, rotación, sesiones, logout, rate limit, CLI admin, `PATCH /me`, avatar, `GET /me/access-link`. Tests de integración contra BD `:memory:`.
- **C, productos/cargos**: rutas de productos, shares y charges + reglas 8–9. Tests de permisos (un tercero recibe 404).
- **B, páginas**: todas las vistas consumiendo el contrato (con mocks si la API aún no está lista).

**F3. Integración (1 agente)**
- Sustituir mocks, flujo completo manual: Xaime crea Spotify 10 €, Andrea 2 €, Juan 3 €; avanzar el reloj (inyectar `now`) 3 meses; Andrea debe 6 €; paga; queda 0.
- Test e2e de ese flujo en `node --test` contra el servidor real.

**F4. Despliegue**
- `Dockerfile` multi-stage `node:26-slim`, volumen `/data` para `cartinos.db`, `CARTINOS_SECRET` por env/secret, `docker-compose.yml` + Caddy.
- Backup: `sqlite.backup()` diario a `/data/backups` (timer en proceso, rotación de 7).

## Convenciones para agentes

- No añadir dependencias de runtime sin justificarlo en el PR. Dev deps permitidas: `typescript`, `astro`, `@types/node`. Única excepción en el frontend: un generador de QR a SVG sin dependencias (p. ej. `uqr`).
- `now` siempre inyectado (nunca `new Date()` dentro del dominio) para poder testear meses.
- SQL siempre con statements preparados. Transacción en toda escritura que toque más de una tabla.
- Comentarios solo donde la intención no sea obvia. Sin documentación extra salvo este plan y el README mínimo.
- Commits pequeños, Conventional Commits.

## Fuera de alcance (MVP)

Pagos parciales, multimoneda, notificaciones, pagos reales (Bizum), grupos, reparto no mensual.
