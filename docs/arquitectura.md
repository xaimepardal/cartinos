# Arquitectura

## Visión general

Una sola aplicación desplegada como **un Worker de Cloudflare**:

- **Web estática** (Astro → HTML/CSS/JS) servida por *Workers Static Assets*.
- **API JSON** en `/api/*`, ejecutada por el Worker (`apps/api/src/worker.ts`).
- **D1** (SQLite gestionado) como base de datos.
- **Workers KV** para las copias de seguridad y **R2** para avatares y tickets.
- **Workers AI** para leer tickets y **Resend** para los emails.
- **Cron Trigger** cada 5 minutos para cargos, avisos (incluidos los agrupados), purgas y copias.
- **Web Push** (VAPID, RFC 8291/8292, con WebCrypto y sin librerías) saliente hacia los servicios push de cada navegador.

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
| `/es`, `/gl`, `/en` | Portada pública estática (`pages/[lang].astro`). `/` es la app: en el navegador y sin sesión redirige a la portada, salvo con `?entrar` |
| Otra sin archivo | Worker → delega en `ASSETS` → 404 |

## Puertos y red

| Entorno | Puerto | Proceso | Notas |
|---|---|---|---|
| Producción | 443 (HTTPS) | Edge de Cloudflare | TLS gestionado por Cloudflare. HTTP se redirige a HTTPS. |
| Producción, saliente | 443 | Worker → servicios push, Resend y GitHub | `fetch` a la URL de cada suscripción, a la API de Resend y, al anunciar una versión, a la de GitHub (sin token). |
| Desarrollo | 4321 | `astro dev` | Web con recarga en caliente; proxy de `/api` → 8787 (conserva `Host`). |
| Desarrollo | 8787 | `wrangler dev` | Worker + D1 y KV locales (`apps/api/.wrangler/`). Sirve también `dist` si existe. |

En desarrollo se abre **:4321**. Para probar como en producción (un solo origen, Service Worker incluido): `npm run build` y `wrangler dev --local` en :8787.

## Estructura del repositorio

```
colegas-app/
├─ packages/shared/      Contrato HTTP y dominio puro: core (`@colegas/shared`) y uno por módulo (`@colegas/shared/subs`…)
├─ apps/api/             Worker
│  ├─ wrangler.jsonc     Bindings (DB, ASSETS, BACKUPS, FILES, AI), cron, vars
│  ├─ migrations/        Una secuencia para todos los módulos (docs/datos.md)
│  └─ src/
│     ├─ worker.ts · app.ts   Entrada y createApp(): fetch + scheduled, CSRF, sesión, despacho
│     ├─ modules.ts      Los módulos activos
│     ├─ schema.ts       Versión del esquema y adaptación de copias antiguas
│     ├─ core/           Cuentas, avisos y push, invitaciones, grupos, moderación, administración, copias, router, D1
│     ├─ contracts/      Puertos entre módulos
│     └─ modules/        subs · pots · meetups
├─ apps/web/             Astro estático
│  ├─ src/pages/         Una página por pantalla: une el núcleo y los módulos
│  ├─ src/layouts/       App.astro
│  ├─ src/modules.ts · modules-admin.ts   Lo que aporta cada módulo a la navegación, avisos, perfil y panel de administración
│  ├─ src/core/          components, lib (api(), UI común, iconos), scripts y styles
│  ├─ src/modules/       subs · pots · meetups
│  ├─ src/sw/sw.ts       Service Worker (compilado a public/sw.js)
│  ├─ scripts/           build-sw.ts (src/sw/sw.ts → public/sw.js) y check-i18n.ts
│  └─ public/            manifest, iconos, _headers (CSP y cabeceras)
├─ scripts/              dev (con correo e IA locales), admin (CLI), vapid, gifs
└─ docs/
```

## Módulos

```mermaid
flowchart TB
  APP["app.ts · modules.ts"] --> subs & pots & meetups
  subgraph M["modules/"]
    subs["subs<br/>productos, cargos, VPN"]
    pots["pots<br/>botes"]
    meetups["meetups<br/>calendarios, quedadas"]
  end
  C["contracts/<br/>ChargesPort"]
  subs -- "publica" --> C
  pots -- "usa" --> C
  M --> CORE["core/"]
```

- Un módulo solo importa de `core/`, de `contracts/` (solo tipos) y de sí mismo; el núcleo no importa ninguno. Su SQL solo nombra sus tablas y las del núcleo. Lo comprueba `boundaries.test.ts`, que además arranca la app con cada módulo por separado.
- Cada módulo exporta un `AppModule` (`core/module.ts`) con lo que aporta: rutas, tablas (para las copias), destinos de invitación y de denuncia, cierre y borrado de cuentas, tipos de aviso (`topics`) y cómo se cuenta su actividad (`activity`), bytes que ocupa cada usuario (`storage`), cron y datos para el panel del admin.
- **Entre módulos** se habla por puertos (`provides` → `ctx.modules.ports`). Los que escriben devuelven sentencias que van en el `db.batch()` de quien llama, así que la operación es atómica aunque toque dos módulos; con eventos asíncronos un cargo podría quedar pagado sin estar en el bote. Un puerto puede faltar si su módulo no está activo.
- `ChargesPort`: el bote pide los cargos pendientes (`pending`), los da por pagados (`settle`) y los devuelve (`release`). `charges.held_by` guarda qué módulo asumió el cargo.

Añadir un módulo:

1. `packages/shared/src/<id>/` con sus tipos y reglas, y su entrada en `exports`.
2. Migración con sus tablas; subir `SCHEMA_MIGRATION` en `schema.ts` y marcar las tablas con `since`.
3. `apps/api/src/modules/<id>/index.ts` (con su `usage`) y una línea en `modules.ts`. Si otro módulo necesita algo suyo, un puerto en `contracts/`.
4. Un `i18n.ts` en cada lado (API y web) con sus textos.
5. `apps/web/src/modules/<id>/module.ts` (y `admin.ts` si sale en la ficha de usuario), una línea en `modules.ts` y sus páginas en `pages/`.

## Decisiones técnicas

- **TypeScript, HTML y CSS sin frameworks**, ni de interfaz ni de servidor. Astro es solo el generador estático, sin islas.
- **Dependencias mínimas**, con versión exacta. Una nueva en ejecución hay que justificarla en el PR; la única hoy es `uqr` (QR).
- **TypeScript 7** no expone la API del compilador, así que `@astrojs/check` no funciona: la lógica de cliente va en `.ts`, no dentro del `.astro`, y se comprueba con `tsc`.
- **Tests** con `node --test` sobre `createApp().fetch()` y un adaptador de D1 en `node:sqlite`.
- **SQL** siempre con sentencias preparadas.
- **Sin estado en memoria que importe.** Cada petición crea su `Ctx`. Lo único por isolate es la caché de claves derivadas, la de claves VAPID importadas y el rate limit (best-effort).
- **D1 es asíncrono y sin transacciones interactivas.** Toda escritura que toca varias tablas va en un único `db.batch()`, que es atómico. Las lecturas de validación van antes del batch.
- **Límites del plan gratuito.** Como máximo 50 consultas y 50 subpeticiones por invocación. La API usa unas 8 consultas en el peor caso, y el push tiene un presupuesto de 40 `fetch`. Sin N+1: las listas viajan como JSON a `json_each` y los agregados (saldos, "desde cuándo", resumen) se calculan con `GROUP BY` o subconsultas en el mismo batch.
- **Atomicidad.** Las decisiones que dependen del estado (límites de email, purgar, desarchivar, corregir un cargo) se repiten como condición en SQL dentro del batch, no solo en la lectura previa.
- **Reloj inyectable** (`createApp({ now })`) para que los tests simulen meses: el dominio nunca llama a `new Date()`.

## Uso de la app

`core/usage.ts` (regla 41). Cada módulo declara en `AppModule.usage` sus pantallas y acciones; una acción es la ruta de la API que la acaba y, si se sabe, la que la empieza (ruta, pantalla o diálogo). `app.ts` apunta el resultado de cada petición tras responder, sin tocar los handlers, y el navegador manda con `sendBeacon`, en lotes, lo que solo sabe él (`core/lib/track.ts`). Los nombres no declarados se descartan.

Cada evento va a `usage_events` y suma en `usage_days`, que es lo que leen los informes: 100 eventos al día por 64 usuarios son unos 2,3 M de filas al año (≈ 220 MB de los 500 de D1). El cron pasa cada hora los días a `usage_totals` y borra lo caducado.

## Idiomas

El texto gallego del código es la clave; cada módulo y el núcleo traducen los suyos en su `i18n.ts` (`{ gl: [es, en] }`), y una clave sin traducir no compila.

- **API:** `msg('… {dato}', { dato })` devuelve un `Text` que se resuelve al final: los errores, con `Accept-Language` (la web manda el idioma de la página); los avisos se generan en los tres idiomas y el `INSERT` elige el del destinatario, sin consultas extra.
- **Web:** `public/lang.js` fija `<html lang>` antes de pintar. Los scripts usan `tr('…')`; el HTML estático sale en gallego y `dictionary()` lo traduce al cargar. `scripts/check-i18n.ts` hace fallar el build si a una página le falta un texto o a un diccionario le sobra. Las páginas legales llevan los tres textos y el CSS muestra uno.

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
    G["/botes · /quedadas"]
    AC["/acceso#t= · /convite#"]
  end
  P --> M["modules/*"]
  P --> S["core/scripts"]
  M --> LIB["core/lib"]
  S --> LIB
  LIB --> SH["@colegas/shared<br/>tipos + formatCents + validación"]
  LIB -- "fetch /api" --> API[(API)]
```

- **Páginas estáticas.** Los datos se cargan con `fetch` al abrir cada página. Si la API responde 401, se redirige a `/`.
- **Diseño Material You con CSS propio** (`core/styles/`), con clases semánticas y claro/oscuro mediante `light-dark()`. Pautas en [DESIGN.md](../DESIGN.md).
- **Imágenes** (avatar y producto): el navegador las recorta y convierte a WebP de 256 px antes de subirlas.
- **PWA instalable:** manifest, iconos y metas de iOS. La app no funciona offline ni guarda datos en caché. El Service Worker gestiona los avisos push y, si falla la navegación, responde con una página propia «Necesitas internet» incluida en `sw.ts`. Con la página ya abierta avisan una barra (`offline.ts`) y `NetworkError` (`api.ts`).

## Tareas programadas

Un único cron cada 5 minutos (`*/5 * * * *`, en UTC) que decide qué hacer según la hora local de Madrid. Cada paso es idempotente, así que repetirlo 12 veces por hora (o dos ejecuciones a la vez) no duplica nada:

| Paso | Cuándo | Qué |
|---|---|---|
| Límites | Siempre | Avisa a los administradores si los usuarios o el espacio total llegan al 90 % (regla 39). |
| Correo a los administradores | Con novedades, como mucho cada 3 h por administrador | Denuncias, altas y bajas desde el último correo (regla 40). |
| Cargos | Siempre | Genera los cargos pendientes de todos los productos. |
| Avisos de día de pago | A partir de las 08:00 de Madrid | Avisa a cada participante con el cargo del mes sin pagar y lo marca como avisado. |
| Avisos de pagos | Siempre | Agrupa la cola `payment_events` por destinatario y actor; si el último evento del grupo tiene ≥ 10 min, crea un aviso y borra los eventos (regla 16). |
| Avisos de actividad | Siempre | Lo mismo con `activity_events`, por actor y bote o calendario; como mucho 20 grupos por ejecución (regla 42). |
| Límite de espera | Siempre | Un grupo cuyo primer evento tiene > 30 min se envía aunque siga habiendo cambios. |
| Purgas | Primer pase de cada hora (minuto < 5 UTC) | Suma los totales de uso y borra el detalle de más de un año. Borra sesiones sin uso en 400 días, códigos de acceso de más de 24 h, avisos leídos de más de 180 días y los que pasen de 500 por usuario. |
| Push pendientes | Siempre | Libera las reclamaciones de más de 15 min (invocaciones que murieron), envía los avisos nuevos y reintenta los de las últimas 48 h, hasta 40 envíos con 10 s de tiempo máximo cada uno. |
| Copia automática | En la hora de las 03:00 de Madrid, una al día | Guarda una copia en KV y aplica la retención. Corre en paralelo e independiente del resto: si el envío se cuelga o falla, la copia se hace igual. |
