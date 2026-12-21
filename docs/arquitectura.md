# Arquitectura

## Visión general

Una sola aplicación desplegada como **un Worker de Cloudflare**:

- **Web estática** (Astro → HTML/CSS/JS) servida por *Workers Static Assets*.
- **API JSON** en `/api/*`, ejecutada por el Worker (`apps/api/src/worker.ts`).
- **D1** (SQLite gestionado) como base de datos.
- **Workers KV** para las copias de seguridad.
- **Cron Trigger** cada 5 minutos para cargos, avisos (incluidos los de pagos agrupados), purgas y copias.
- **Web Push** saliente hacia los servicios push de cada navegador.

No hay servidores propios, contenedores ni puertos abiertos en tu red.

```mermaid
flowchart LR
  subgraph Cliente["Navegador / PWA"]
    UI["Páginas Astro + TS"]
    SW["Service Worker /sw.js"]
  end

  subgraph CF["Cloudflare (colegasapp.com)"]
    EDGE["Edge HTTPS :443"]
    ASSETS["Static Assets<br/>apps/web/dist"]
    W["Worker<br/>fetch() · scheduled()"]
    D1[("D1<br/>SQLite")]
    KV[("KV BACKUPS")]
    CRON(["Cron */5 * * * *"])
  end

  PUSH["Servicios push<br/>FCM · Mozilla · Apple"]

  UI -- "GET /, /perfil…" --> EDGE --> ASSETS
  UI -- "fetch /api/* (cookie)" --> EDGE --> W
  W --> D1
  W --> KV
  CRON --> W
  W -- "HTTPS POST cifrado (VAPID)" --> PUSH -- "push" --> SW
```

Reparto de peticiones (`wrangler.jsonc` → `assets.run_worker_first: ["/api/*"]`):

| Ruta | Quién responde |
|---|---|
| `/api/*` | Worker (router propio) |
| Cualquier otra con archivo en `dist` | Static Assets, sin ejecutar el Worker (`/perfil` → `perfil.html`) |
| Otra sin archivo | Worker → delega en `ASSETS` → 404 |

## Puertos y red

| Entorno | Puerto | Proceso | Notas |
|---|---|---|---|
| Producción | 443 (HTTPS) | Edge de Cloudflare | TLS gestionado por Cloudflare. HTTP se redirige a HTTPS. |
| Producción, saliente | 443 | Worker → servicios push | Única conexión saliente: `fetch` a la URL de cada suscripción. |
| Desarrollo | 4321 | `astro dev` | Web con recarga en caliente; proxy de `/api` → 8787 (conserva `Host`). |
| Desarrollo | 8787 | `wrangler dev` | Worker + D1 y KV locales (`apps/api/.wrangler/`). Sirve también `dist` si existe. |

En desarrollo se abre **:4321**. Para probar como en producción (un solo origen, Service Worker incluido): `npm run build` y `wrangler dev` en :8787.

## Estructura del repositorio

```
colegas-app/
├─ packages/shared/      Contrato HTTP (api.ts) y dominio puro: dinero, periodos, historial de precios, validación
├─ apps/api/             Worker
│  ├─ wrangler.jsonc     Bindings (DB, ASSETS, BACKUPS), cron, vars
│  ├─ migrations/        0001 base · 0002 día de pago y avisos · 0003 admin · 0004 cola de avisos de pagos ·
│  │                     0005 seguridad (registro cerrado, índice de sesiones) · 0006 precios, pausas y cargos ajustados ·
│  │                     0007 índice de copias · 0008 VPN · 0009 retirada de los grupos · … · 0015 administradores · 0016 moderación
│  │                     y VPN por suscripción
│  └─ src/
│     ├─ worker.ts       Punto de entrada (export default)
│     ├─ app.ts          createApp(): fetch + scheduled, CSRF, sesión, despacho
│     ├─ context.ts      Ctx por petición, AppEnv, requireUser/requireAdmin
│     ├─ d1.ts           Subconjunto tipado de D1 (stmt, first, all, run, batch)
│     ├─ model.ts        Filas, USER_COLS, isWebp, nextVersion
│     ├─ images.ts       Lectura WebP (≤100 KB) y respuesta con ETag
│     ├─ http.ts         Router, errores, lectura de cuerpos, cookies
│     ├─ auth.ts         Registro, sesiones, rate limit
│     ├─ email-login.ts · mail.ts · passkeys.ts   Acceso con email (Resend) y passkeys (regla 27)
│     ├─ account.ts      Eliminar la cuenta (regla 34)
│     ├─ crypto.ts       HKDF (subclaves: códigos de acceso y VPN), HMAC, AES-GCM, SHA-256 (WebCrypto)
│     ├─ ledger.ts       Sincronización perezosa de cargos (precio por tramos), saldos y vistas
│     ├─ notify.ts       Inserción de avisos en el historial
│     ├─ push.ts         Entrega de push con presupuesto de subpeticiones
│     ├─ webpush.ts      VAPID (RFC 8292) y cifrado aes128gcm (RFC 8291)
│     ├─ payment-events.ts Cola y agrupación de avisos de pagos
│     ├─ cron.ts         Tarea programada (cada 5 min)
│     ├─ backup.ts       Copias en KV
│     └─ routes/         users (+ /me/summary), products (+ unarchive/purge), charges (+ correcciones y atrasados),
│                        notifications, admin (+ ajustes y avisos), vpn (regla 29)
├─ apps/web/             Astro estático
│  ├─ src/pages/         Una página por pantalla
│  ├─ src/scripts/       Lógica de cada página (TS)
│  ├─ src/lib/           api(), UI común, buscador, tarjetas y filas de producto, admin, iconos
│  ├─ src/components/ · src/layouts/ · src/styles/   Formularios, layout App.astro, tokens.css y components.css
│  ├─ src/sw/sw.ts       Service Worker (compilado a public/sw.js)
│  ├─ scripts/build-sw.ts  Compila src/sw/sw.ts → public/sw.js
│  └─ public/            manifest, iconos, _headers (CSP y cabeceras)
├─ scripts/              dev, admin (CLI), vapid
└─ docs/
```

## Módulos del backend

```mermaid
classDiagram
  direction LR
  class worker_ts {
    +default ExportedHandler~Env~
  }
  class App {
    +fetch(Request, Env, ExecCtx) Response
    +scheduled(Controller, Env, ExecCtx)
    -checkCsrf()
    -keysFor(secret) Keys
  }
  class Router {
    +add(method, pattern, handler)
    +match(method, path)
  }
  class Ctx {
    db: Db
    keys: Keys
    now() Date
    limiter: RateLimiter
    req: Request
    url: URL
    user: UserRow?
    isAdmin: boolean
    sessionHash: string?
    pushPending: boolean
    backups: Kv?
    vapid() Vapid?
  }
  class RateLimiter {
    +check(key)
  }
  class Ledger {
    +readSync()
    +syncWrites()
    +parsePrices()
    +currentPrice()
    +totalsFor()
    +listViews()
    +detailView()
  }
  class Notify {
    +notificationsInsert(actor, items) Stmt
  }
  class Push {
    +deliverPending(budget=40)
    +vapidLoader()
  }
  class WebPush {
    +vapidAuthorization()
    +encryptPayload()
    +sendPush()
  }
  class Cron {
    +runCron()
  }
  class PaymentEvents {
    +paymentEventsInsert()
    +digestRead()
    +sendDigests()
  }
  class Backup {
    +createBackup()
    +listBackups()
    +restore()
    +autoBackup()
  }
  class Routes {
    auth · users · products · charges · notifications · admin · vpn
  }

  worker_ts --> App
  App --> Router
  App --> RateLimiter
  App ..> Ctx : crea por petición
  Router --> Routes
  Routes --> Ledger
  Routes --> Notify
  Notify ..> Push : pushPending → waitUntil
  Push --> WebPush
  App --> Cron : scheduled()
  Routes --> PaymentEvents
  Cron --> Ledger
  Cron --> PaymentEvents
  Cron --> Push
  App --> Backup : scheduled() · autoBackup
  Routes --> Backup : /admin/backups
```

Principios:

- **Sin estado en memoria que importe.** Cada petición crea su `Ctx`. Lo único por isolate es la caché de claves derivadas, la de claves VAPID importadas y el rate limit (best-effort).
- **D1 es asíncrono y sin transacciones interactivas.** Toda escritura que toca varias tablas va en un único `db.batch()`, que es atómico. Las lecturas de validación van antes del batch.
- **Límites del plan gratuito.** Como máximo 50 consultas y 50 subpeticiones por invocación. La API usa unas 8 consultas en el peor caso, y el push tiene un presupuesto de 40 `fetch`. Sin N+1: las listas viajan como JSON a `json_each` y los agregados (saldos, "desde cuándo", resumen) se calculan con `GROUP BY` o subconsultas en el mismo batch.
- **Atomicidad.** Las decisiones que dependen del estado (límites de email, purgar, desarchivar, corregir un cargo) se repiten como condición en SQL dentro del batch, no solo en la lectura previa.
- **Reloj inyectable** (`createApp({ now })`) para que los tests simulen meses.

## Frontend

```mermaid
flowchart TB
  L["layouts/App.astro<br/>top bar · campana · registro del SW"] --> P
  subgraph P["Páginas"]
    H["/ inicio (tarjetas)"]
    PR["/product · /product/new · /product/edit"]
    N["/notificaciones"]
    PF["/perfil"]
    A["/admin · /usuario"]
    AC["/acceso#t="]
  end
  P --> S["scripts/*.ts"]
  S --> LIB["lib/api.ts · lib/ui.ts · lib/products.ts · lib/user-search.ts"]
  LIB --> SH["@colegas/shared<br/>tipos + formatCents + validación"]
  LIB -- "fetch /api" --> API[(API)]
```

- **Páginas estáticas.** Los datos se cargan con `fetch` al abrir cada página. Si la API responde 401, se redirige a `/`.
- **Diseño Material You con CSS propio** (`styles/tokens.css` y `styles/components.css`), con claro/oscuro mediante `light-dark()`.
- **Imágenes** (avatar y producto): el navegador las recorta y convierte a WebP de 256 px antes de subirlas.
- **PWA instalable:** manifest, iconos y metas de iOS. El Service Worker solo gestiona los avisos push; no cachea ni funciona offline.

## Tareas programadas

Un único cron cada 5 minutos (`*/5 * * * *`, en UTC) que decide qué hacer según la hora local de Madrid. Cada paso es idempotente, así que repetirlo 12 veces por hora (o dos ejecuciones a la vez) no duplica nada:

| Paso | Cuándo | Qué |
|---|---|---|
| Cargos | Siempre | Genera los cargos pendientes de todos los productos. |
| Avisos de día de pago | A partir de las 08:00 de Madrid | Avisa a cada participante con el cargo del mes sin pagar y lo marca como avisado. |
| Avisos de pagos | Siempre | Agrupa la cola `payment_events` por destinatario y actor; si el último evento del grupo tiene ≥ 5 min, crea un aviso y borra los eventos (regla 16). |
| Avisos de pagos (límite) | Siempre | Un grupo cuyo primer evento tiene > 30 min se envía aunque siga habiendo cambios. |
| Purgas | Primer pase de cada hora (minuto < 5 UTC) | Borra sesiones sin uso en 400 días, códigos de acceso de más de 24 h, avisos leídos de más de 180 días y los que pasen de 500 por usuario. |
| Push pendientes | Siempre | Libera las reclamaciones de más de 15 min (invocaciones que murieron), envía los avisos nuevos y reintenta los de las últimas 48 h, hasta 40 envíos con 10 s de tiempo máximo cada uno. |
| Copia automática | En la hora de las 03:00 de Madrid, una al día | Guarda una copia en KV y aplica la retención. Corre en paralelo e independiente del resto: si el envío se cuelga o falla, la copia se hace igual. |
