# Auditoría de seguridad

- **Fecha:** 2026-12-10
- **Revisión auditada:** `f739cf3` ("cabeceras de seguridad (CSP, frame-ancestors, nosniff) en estáticos y API")
- **Correcciones:** aplicadas a continuación sobre el árbol de trabajo (migración `0005_security.sql`, ver [§5](#5-hallazgos-y-estado))
- **Modelo de seguridad vigente:** [seguridad.md](seguridad.md)
- **Nota posterior:** la funcionalidad de grupos que se menciona en esta revisión (`routes/groups.ts`, `memberIds`, rutas `/groups`) se eliminó el 2026-12-10, después de la auditoría (migración `0009_drop_groups.sql`). El texto se conserva tal cual como registro de la revisión.

## 1. Alcance

Todo el repositorio:

- Worker `apps/api`: rutas, autenticación, criptografía, Web Push, cron y copias.
- Web estática `apps/web`: scripts, Service Worker y `_headers`.
- `packages/shared` (validación), `scripts/`, migraciones, `wrangler.jsonc`, CI, `.gitignore` e historial git.
- La documentación, en particular `seguridad.md`, contrastada con el código.

Áreas revisadas una a una:

1. Autenticación y sesiones.
2. Autorización (IDOR, 404/403, bypass de admin).
3. CSRF y CORS.
4. Inyección (SQL, textos, XSS, open redirect).
5. Criptografía.
6. Web Push (SSRF, límites).
7. Copias de seguridad.
8. Imágenes.
9. Cabeceras.
10. Secretos y configuración.
11. Denegación de servicio y límites del plan gratuito.
12. Lógica de negocio.

## 2. Método

1. **Lectura del código real**: todas las rutas de `apps/api/src/routes/*.ts` y `auth.ts`, más `crypto.ts`, `webpush.ts`, `push.ts`, `cron.ts`, `backup.ts`, `payment-events.ts` y `notify.ts`. En el frontend, todo lo que pinta datos o navega (`innerHTML`, `href`, `location`, `openWindow`).
2. **Pruebas de concepto** con el mismo arnés que los tests del repo: `createApp` más D1 sobre `node:sqlite` y KV en memoria (`apps/api/src/test-helpers.ts`). Tras corregir, se han convertido en tests de regresión **invertidos** (ahora comprueban que el ataque falla) en `apps/api/src/security.test.ts`.
3. **Scripts de apoyo** en `scripts/security/`:
   - `backup-bomb.ts`: memoria y CPU al restaurar una copia muy comprimible;
   - `open-redirect-url.mjs`: cómo resuelve el parser de URLs el filtro antiguo y el nuevo;
   - `cabeceras-wrangler.sh`: cabeceras reales con `wrangler dev`.
4. **Historial git** (`git log -p`) en busca de secretos.

## 3. Cómo reproducir

```bash
node --test apps/api/src/security.test.ts         # regresión de todos los hallazgos (18 tests)
npm test                                           # suite completa
node --expose-gc scripts/security/backup-bomb.ts   # H8: copia de 63 M caracteres → 413
node scripts/security/open-redirect-url.mjs        # H7: filtro antiguo y nuevo
npm run build && bash scripts/security/cabeceras-wrangler.sh   # cabeceras reales (puerto 18787)
```

## 4. Resumen

No había fallos críticos ni altos. La autorización, el CSRF, la inyección SQL, el XSS y la criptografía ya estaban bien resueltos. Los fallos reales estaban en tres zonas, y todos están corregidos:

- **Web Push:** SSRF a ciegas, borrado de suscripciones válidas y lotes colgados.
- **Valores por defecto del despliegue:** registro abierto.
- **Ciclo de vida de sesiones y datos:** sesiones sin caducidad, tablas sin límite y push a usuarios desactivados.

| # | Severidad | Hallazgo | Estado |
|---|---|---|---|
| H1 | Media | Registro abierto por defecto | Corregido (riesgo residual aceptado) |
| H2 | Media | SSRF a ciegas por el endpoint push | Corregido |
| H3 | Baja-media | Un error local de cifrado borraba suscripciones válidas | Corregido |
| H4 | Baja | Un endpoint que no responde colgaba el envío y podía impedir la copia diaria | Corregido |
| H5 | Baja | Sesiones sin caducidad en el servidor | Corregido |
| H6 | Baja | Un usuario desactivado seguía recibiendo push | Corregido |
| H7 | Baja | Filtro de URL de avisos saltable con `/\` | Corregido |
| H8 | Baja | Bomba gzip al restaurar (solo admin) | Corregido |
| H9 | Baja | Login CSRF en `/acceso` | Corregido |
| H10 | Baja | Tablas que crecen sin límite | Corregido |
| H11 | Baja | Reasignación de una suscripción ajena | Corregido |
| I1 | Informativa | CSRF sin `Origin` | Corregido (`Sec-Fetch-Site`) |
| I2 | Informativa | Cookie sin prefijo `__Host-` | Aceptado |
| I3 | Informativa | AES-GCM sin AAD | Aceptado |
| I4 | Informativa | El 500 de configuración revelaba el detalle | Corregido |
| I5 | Informativa | Secreto generado dentro del repo | Corregido |
| I6 | Informativa | CI sin `permissions` | Corregido |
| I7 | Informativa | Avatares de usuarios desactivados visibles | Corregido |
| I8 | Informativa | Restaurar no valida reglas de negocio | Aceptado |
| I9 | Informativa | Sin HSTS propio | Aceptado |

## 5. Hallazgos y estado

En cada hallazgo, **Antes** es el resultado de la prueba de concepto contra `f739cf3` y **Después** el del test de regresión de `apps/api/src/security.test.ts`, que ahora pasa.

### H1 · Media · Registro abierto por defecto

- **Dónde:** `migrations/0003_admin.sql` (`open_registration = '1'`) y `apps/api/src/auth.ts` (`/auth/register`).
- **Problema:**
  - Tras desplegar, quien se registre primero es el admin.
  - Después, mientras el registro siga abierto, cualquiera en Internet puede crear cuentas, enumerar los usernames (`GET /api/users?q=<letra>`), añadir a cualquier usuario a un producto (y cargarle una deuda visible de hasta 100 000 €/mes y avisos push) y meterlo en grupos.
- **Explotación:**
  1. `POST /api/auth/register`.
  2. `POST /api/products` con `shares: [{ userId: N, kind: 'percent', value: 10000 }]`.
- **Antes:** un desconocido registrado dejó a la víctima con `owesCents: 10000000` y un aviso sin leer.
- **Corrección:**
  - Migración `0005_security.sql`: `open_registration = '0'`. Ojo: también **cierra el registro en despliegues existentes**.
  - En `/auth/register`, el valor por defecto pasa a `'0'` y `/admin/settings` solo lo da por abierto con `'1'`.
  - Se mantiene la excepción "BD vacía → el primer registro se permite y es admin".
- **Después:** test `H1`. Con la configuración real de la migración, el primero se registra y es admin; el segundo recibe **403 `registration_closed`**.
- **Riesgo residual (aceptado):** quien se registre justo tras el despliegue, antes que el dueño, se queda el admin. Documentado en `seguridad.md`, `cloudflare.md` y el README (hay que registrarse nada más desplegar).

### H2 · Media · SSRF a ciegas mediante el endpoint de la suscripción push

- **Dónde:** `routes/notifications.ts` (`parseEndpoint` solo exigía `https:`) y `webpush.ts` (`sendPush`).
- **Problema:** cualquier usuario podía registrar como endpoint una URL `https` arbitraria: IPs privadas, hosts internos, webhooks de terceros con token en la query o la propia app. Cada aviso dirigido a él hacía que el Worker enviara un POST (siguiendo redirecciones) con `Authorization: vapid …`.
- **Antes:** el Worker hizo `POST https://127.0.0.1/admin/reset`, `https://10.0.0.1:8443/x`, `https://api.example-internal.corp/hook?token=1` y `https://cartinos.example.workers.dev/api/auth/logout`.
- **Corrección:** `isAllowedPushEndpoint` en `webpush.ts`.
  - Admite solo `https`, puerto 443, sin credenciales en la URL y sin IP literal (IPv4 en cualquier notación que normalice el parser, o IPv6).
  - Hosts: `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.push.services.mozilla.com`, `web.push.apple.com`, `*.push.apple.com` y `*.notify.windows.com`.
  - Se aplica en el alta (**400 `invalid_endpoint`**) y antes de cada envío: una fila no permitida (de una copia antigua, por ejemplo) se borra sin hacer fetch.
  - El fetch usa `redirect: 'manual'`, y un 3xx cuenta como `failed`.
- **Después:** tests `H2` (dos). Se rechazan 13 variantes: IPs en decimal y hexadecimal, `[::1]`, `http`, puerto 8443, `user:pw@`, sufijos falsos (`fcm.googleapis.com.evil.example`)… Se aceptan los cuatro servicios reales. El envío no llega a 127.0.0.1 y la petición lleva `redirect: 'manual'` y `signal`.

### H3 · Baja-media · Un error local de cifrado borraba suscripciones válidas

- **Dónde:** `webpush.ts` (`sendPush`: cualquier excepción de cifrado → `gone`) y `routes/groups.ts` (el cuerpo "Miembros: a, b, c…" no tenía límite).
- **Problema:** un payload de más de 4079 bytes, como el de un grupo de unos 160 miembros con nombres largos, hacía fallar el cifrado. El fallo se trataba como `gone` y se borraban las suscripciones de todos los destinatarios, sin consultar al servicio push.
- **Antes:** un grupo de 170 miembros dejó a la víctima sin suscripción, con 0 fetch.
- **Corrección:**
  - `sendPush` devuelve `failed` (no `gone`) cuando falla el cifrado.
  - Los textos se recortan (`clampNotice` en `notify.ts`): título ≤ 120 y cuerpo ≤ 400 caracteres, con "…". Se aplica al guardar (avisos de cambios, día de pago y pagos agrupados) y otra vez al cifrar el push.
  - Validación en `packages/shared/src/validate.ts`: `shares` ≤ 50 (`too_many_shares`) y `memberIds` ≤ 50 (`too_many_members`), también en `PUT /groups/:id/members`.
  - El alta exige que `p256dh` sea un punto válido de P-256.
- **Después:**
  - Test `H3`: 51 participantes o miembros se rechazan.
  - Un aviso de 5000 caracteres llega recortado (120 y 400, terminado en "…") y la suscripción sigue.
  - `sendPush` con un payload demasiado grande devuelve `failed`.
  - Un `p256dh` fuera de la curva da 400.
  - Además, un test en `packages/shared/src/domain.test.ts`.

### H4 · Baja · Un endpoint que no responde colgaba el envío

- **Dónde:** `push.ts` (`deliverPending`: `Promise.all` sin tiempo máximo) y `app.ts` (`scheduled`: la copia diaria iba en el `finally` de `runCron`).
- **Problema:**
  - Si la invocación moría colgada en el fetch, el lote de hasta 40 avisos, también de otros usuarios, quedaba con `pushed_at = 'claim:…'` para siempre: sin reintentos y sin limpiar suscripciones 404/410.
  - Si el cron se colgaba, no llegaba a la copia automática de las 03:00.
- **Antes:** 2 avisos seguían reclamados tras dos crons más. Lo de la copia diaria se dedujo del código.
- **Corrección:**
  - `AbortSignal.timeout(10 s)` en cada fetch push: el tiempo agotado cuenta como `retry`.
  - `deliverPending` libera primero las reclamaciones de más de 15 minutos.
  - En `scheduled`, `runCron` y `autoBackup` corren en paralelo con `Promise.allSettled`: cada una registra su error y la ejecución se marca como fallida si alguna falla.
- **Después:** tests `H4` (dos).
  - Con un servicio que no responde, el envío termina y el aviso queda pendiente para reintentar.
  - Una reclamación de hace 20 min se libera y se envía; una de hace 5 min no se toca.
  - Con el cron colgado en el envío, la copia automática de las 03:00 se ha hecho igualmente.

### H5 · Baja · Sesiones sin caducidad en el servidor

- **Dónde:** `auth.ts` (`loadSession`).
- **Problema:** la cookie dura 1 año, pero la fila no caducaba nunca. Una cookie robada o un dispositivo perdido servían indefinidamente.
- **Antes:** con el reloj tres años después, `GET /api/me` devolvía 200.
- **Corrección:** `loadSession` exige `last_seen_at` de los últimos 180 días (`SESSION_IDLE_MS`), y el cron purga las caducadas una vez por hora. Índice nuevo `sessions_last_seen` en `0005`.
- **Después:** test `H5`. A los 177 días la sesión vale y se renueva; a los 351 días sin uso da 401, y el cron borra la fila.

### H6 · Baja · Un usuario desactivado seguía recibiendo push

- **Dónde:** `push.ts` (la consulta de envío no miraba `disabled_at`) y `routes/admin.ts` (desactivar no tocaba las suscripciones).
- **Antes:** tras desactivar a un usuario, un cambio en su producto le envió un push con nombres e importes.
- **Corrección:**
  - Desactivar (en `/admin` y en `npm run admin -- disable`) borra sus suscripciones en el mismo batch.
  - El envío solo une suscripciones de usuarios activos; el aviso de un desactivado se da por entregado.
- **Después:** test `H6`. Las suscripciones desaparecen, y ni siquiera una fila reinsertada recibe nada.

### H7 · Baja · Filtro de URL de avisos saltable (`/\evil`)

- **Dónde:** `apps/web/src/sw/sw.ts` (`appUrl`) y `apps/web/src/scripts/notificaciones.ts` (`safeUrl`).
- **Problema:** el filtro "empieza por `/` y no por `//`" no basta, porque el parser WHATWG trata `\` como `/`: `/\evil.example/x` resuelve a `https://evil.example/x`. Solo era alcanzable restaurando una copia manipulada, pero permitía phishing a todos los usuarios desde un aviso legítimo.
- **Antes:** una copia restaurada con `url: "/\\evil.example/phish"` pasaba el filtro y resolvía a `https://evil.example/phish`.
- **Corrección:**
  - En el navegador (SW y `/notificaciones`), se rechaza `//` y `/\`, y además se comprueba `new URL(u, origin).origin === origin`.
  - En el servidor, `isAppPath` (`notify.ts`: `/…` con los caracteres de las rutas de la app) se valida en `parseBackup` (copia con url no válida → 400 `invalid_backup`) y en `notificationsInsert`.
- **Después:**
  - Test `H7`: se rechazan `/\evil…`, `//evil`, `https://…`, `javascript:` y rutas con espacios; no se restaura nada.
  - `scripts/security/open-redirect-url.mjs` muestra el filtro antiguo y el nuevo (`/\evil.example/x`: antes `https://evil.example/x`, ahora `/`).

### H8 · Baja · Bomba gzip al restaurar (solo admin)

- **Dónde:** `backup.ts` (`MAX_JSON_CHARS` = 64 M caracteres).
- **Problema:** el tope de descompresión superaba lo que cabe en el isolate (128 MB), porque el JSON se tiene en memoria varias veces. Solo un admin puede subir copias (el CSRF está bloqueado), así que el impacto era un fallo de memoria al restaurar.
- **Antes** (`scripts/security/backup-bomb.ts` con el tope antiguo): JSON de 63,2 M caracteres, gzip de 0,87 MB, **+219 MB de heap** y ~1,2 s de CPU.
- **Corrección:** `MAX_JSON_CHARS` = 8 M caracteres (de sobra para el uso previsto).
- **Después:**
  - Test `H8`: una copia que descomprime a más del tope da **413** sin llegar a parsearse.
  - `backup-bomb.ts`: la de 63 M se rechaza (~13 MB de heap); una de 7 M se acepta (~19 MB).

### H9 · Baja · Login CSRF en `/acceso`

- **Dónde:** `apps/web/src/scripts/acceso.ts` y `auth.ts` (`/auth/key`).
- **Problema:** un enlace `/acceso#k=<clave ajena>` cambiaba de cuenta sin avisar, y la sesión anterior quedaba viva en la BD.
- **Antes:** la víctima pasó a navegar como `attacker`, y quedaron en BD las sesiones de los dos usuarios.
- **Corrección:**
  - `/auth/key` (y `/auth/register`) borran en el mismo batch la sesión de la cookie que llegue.
  - Nueva ruta `POST /auth/key/check`: dice de quién es la clave sin abrir sesión y comparte el rate limit de `/auth/key`.
  - `/acceso` hace `GET /me`:
    - sin sesión, canjea directamente;
    - con sesión del mismo usuario, va a `/`;
    - con sesión de otro, muestra "Vas a entrar como X; se cerrará la sesión de Y" y solo canjea si se confirma.
- **Después:** test `H9`. `check` no pone cookie ni cambia de cuenta; tras canjear no queda la sesión de la víctima.

### H10 · Baja · Tablas que crecen sin límite

- **Dónde:** `payment-events.ts` (`digestRead`) y la falta de purgas de `notifications` y `sessions`.
- **Problema:** alternar pagar y desmarcar cada menos de 5 min impedía que el grupo (destinatario, actor) se avisara: la cola crecía sin límite. `notifications` y `sessions` no se purgaban nunca.
- **Antes:** 200 ciclos de pagar y desmarcar, con cron intercalado, dejaron 400 filas en `payment_events`.
- **Corrección:**
  - Un grupo se avisa también si su primer evento tiene más de 30 min (`DIGEST_MAX_WAIT_MS`).
  - `purge` en `cron.ts`, un batch una vez por hora (pase de los minutos 0–4 UTC), borra:
    - las sesiones caducadas;
    - los avisos leídos de más de 180 días;
    - por usuario, los avisos que pasen de los 500 más recientes.
- **Después:** tests `H10` (dos).
  - 11 ciclos en 40 min dejan como mucho 4 eventos en cola (antes, 22 y creciendo).
  - Con 510 avisos quedan 500 (se borran los más antiguos).
  - Un aviso leído de hace 11 meses se borra; uno sin leer igual de antiguo se conserva.

### H11 · Baja · Reasignación de una suscripción ajena

- **Dónde:** `routes/notifications.ts` (`ON CONFLICT (endpoint) DO UPDATE SET user_id = …`).
- **Problema:** quien conociera el endpoint de otro (una URL secreta del servicio push) se lo quedaba con sus propias claves.
- **Antes:** la fila pasó de `user_id` 1 a 2.
- **Corrección:** el `UPSERT` solo actualiza si es del mismo usuario o si coinciden `p256dh` y `auth` (el mismo navegador con otra cuenta). Si no, **409 `subscription_conflict`**.
- **Después:** test `H11`. Con claves distintas da 409 y la fila sigue siendo de alice; con las mismas claves se reasigna, como el caso legítimo.

### Informativas

- **I1 · CSRF sin `Origin` · Corregido.** Se rechazan las mutaciones con `Sec-Fetch-Site: cross-site` (403 `bad_origin`), además de la comprobación de `Origin`. Test `I1/P12`.
- **I2 · Cookie sin prefijo `__Host-` · Aceptado.** En `*.workers.dev` cada subdominio es un sitio distinto (está en la Public Suffix List), así que no cabe cookie tossing. Con un dominio propio compartido con subdominios de terceros convendría `__Host-cartinos_session`.
- **I3 · AES-GCM de la clave sin AAD · Aceptado.** Intercambiar blobs entre usuarios exige escribir en D1, y quien puede eso ya controla todo.
- **I4 · El 500 de configuración revelaba qué faltaba · Corregido.** Ahora responde "Error de configuración del servidor." y el detalle va al log. Test en `auth.test.ts`.
- **I5 · `docs/cloudflare.md` generaba el secreto en la raíz del repo · Corregido.** Ahora se guarda en `~/cartinos-secret.txt`, y `.gitignore` incluye `cartinos-secret.txt` y `*.secret.txt`.
- **I6 · CI sin `permissions` · Corregido.** Se añade `permissions: contents: read`. Las acciones siguen fijadas por tag (`@v6`), no por SHA (aceptado).
- **I7 · Avatares de usuarios desactivados · Corregido.** Siguen visibles para cualquier usuario con sesión, pero los de desactivados dan 404. Test `I7`.
- **I8 · Restaurar no valida reglas de negocio · Aceptado.** Solo el admin restaura, las CHECK del esquema siguen vigentes y se documenta que solo deben restaurarse copias de origen fiable.
- **I9 · Sin HSTS propio · Aceptado.** `.dev` está en la lista de precarga HSTS. Con un dominio propio, se activa en Cloudflare.

## 6. Verificado y correcto

Esto ya estaba bien antes de la auditoría y lo cubren tests:

- **Autenticación:**
  - claves y tokens de 256 bits con `crypto.getRandomValues`;
  - búsqueda por HMAC indexado (no hay comparación de secretos en JS, así que no hay timing aprovechable);
  - en BD solo `sha256(token)`;
  - sin fijación de sesión (el servidor genera el token);
  - el logout borra la fila y rotar cierra las demás sesiones;
  - los desactivados se rechazan;
  - la clave está acotada a 100 caracteres;
  - el primer admin se asigna de forma atómica;
  - Cloudflare fija `CF-Connecting-IP` y el cliente no puede falsificarla.
- **Autorización (test `P13`):**
  - un tercero recibe 404 en producto, imagen, editar y archivar, pagar, desmarcar, pagar todo y en todas las rutas de grupos;
  - el participante recibe 403 al editar o desmarcar lo ajeno;
  - `/admin/*` da 403 a quien no es admin;
  - el bypass de admin solo se aplica donde se consulta `ctx.isAdmin`, que se recalcula en cada petición;
  - ninguna ruta cambia el propietario.
- **Lógica de negocio:** porcentaje ≤ 100 %, Σ partes ≤ coste, el propietario no puede ser participante, importes acotados. Se valida con las reglas del propietario aunque edite el admin. Desmarcar repite la condición dentro del `UPDATE`.
- **CSRF y CORS (test `I1/P12`):**
  - `Origin` ajeno o `null` → 403;
  - tipos simples (`text/plain`, formulario) → 415;
  - sin cabeceras CORS;
  - los GET que escriben (generar los cargos pendientes) son idempotentes.
- **SQL:** todo lo interpolado son constantes del código; los datos van como parámetros o JSON a `json_each`; los `LIKE` están escapados. `scripts/admin.ts` usa `execFileSync` sin shell y solo interpola valores validados.
- **XSS:** el DOM se construye con nodos de texto (`h()`). `innerHTML` solo aparece para iconos constantes y el QR generado en local. La CSP no tiene `unsafe-inline` en scripts, y el build no genera scripts inline ni handlers `on*`.
- **Criptografía:**
  - HKDF-SHA256 con `info` distinto para cifrado y lookup;
  - AES-256-GCM con IV aleatorio de 96 bits;
  - VAPID ES256 con `aud` = origen del endpoint y `exp` de 12 h;
  - RFC 8291 correcto (ECDH efímero, salt de 16 bytes, `rs` 4096, delimitador `0x02`), comprobado con el vector del apéndice A.
- **Imágenes (test `P10`):**
  - firma WebP y 100 KB contados sobre el cuerpo;
  - siempre se sirven como `image/webp`, con `nosniff` y CSP `default-src 'none'`: un WebP con HTML dentro no se interpreta;
  - no se admiten SVG ni HTML subidos.
- **Cabeceras (`scripts/security/cabeceras-wrangler.sh`):**
  - `/`, los 404 y `/sw.js` llevan la CSP, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `Permissions-Policy` y COOP;
  - la API lleva `no-store` y CSP `default-src 'none'`.
- **Copias:** solo admin, protegidas contra CSRF, con id numérico (no se pueden inyectar claves de KV), nombre de archivo derivado del id, restauración atómica con copia previa y sesiones cerradas al terminar.
- **Secretos:**
  - ni `.dev.vars` ni secretos en el historial (el `.env.example` borrado tenía `CARTINOS_SECRET=` vacío);
  - `dist/`, `.wrangler/` y `.astro/` están ignorados;
  - los errores 500 son genéricos.
- **`/acceso`:** la clave va en el fragmento y se borra antes de canjear; `no-referrer`; tras el canje siempre va a `/` (no hay open redirect).

## 7. Registro de pruebas

| Hallazgo | Test (`apps/api/src/security.test.ts`) o script | Antes (`f739cf3`) | Después |
|---|---|---|---|
| H1 | `H1: registro cerrado por defecto…` | Un desconocido se registra y carga 100 000 € a otro | 2.º registro → 403 `registration_closed` |
| H2 | `H2: el alta de suscripción…`, `H2: antes de cada envío…` | 4 POST a destinos arbitrarios | 13 variantes → 400; 0 fetch a destinos no permitidos; `redirect: manual` |
| H3 | `H3: límites…` | Suscripción válida borrada, 0 fetch | Recortado a 120/400; suscripción conservada; `failed` |
| H4 | `H4: un endpoint que no responde…`, `H4: las reclamaciones…` | 2 avisos en `claim:` para siempre | Tiempo agotado → `retry`; reclamación caducada liberada; copia diaria hecha |
| H5 | `H5: la sesión caduca…` | 200 tres años después | 401 a los 180 días sin uso; fila purgada |
| H6 | `H6: desactivar…` | Push enviado al desactivado | 0 suscripciones, 0 push |
| H7 | `H7: url de aviso…` y `scripts/security/open-redirect-url.mjs` | Resolvía a `https://evil.example/phish` | 400 `invalid_backup`; el filtro devuelve `/` |
| H8 | `H8: una copia que descomprime…` y `scripts/security/backup-bomb.ts` | 0,87 MB → +219 MB de heap | 413 |
| H9 | `H9: canjear un enlace…` | Cambio de cuenta silencioso; sesión vieja viva | Sesión anterior borrada; `/acceso` pide confirmación |
| H10 | `H10: alternar pagar/desmarcar…`, `H10: el cron purga avisos…` | 400 eventos sin consumir | ≤ 4 en cola; 500 avisos por usuario; leídos antiguos purgados |
| H11 | `H11: el endpoint de otro…` | Reasignado a otro usuario | 409 `subscription_conflict` |
| I1 | `I1/P12: CSRF…` | `Sec-Fetch-Site: cross-site` aceptado | 403 `bad_origin` |
| I4 | `auth.test.ts`: `… → 500 genérico` | Mensaje con "CARTINOS_SECRET no está definido" | "Error de configuración del servidor." |
| I7 | `I7: avatares…` | Avatar de desactivado visible | 404 |
| P10 | `P10: una imagen políglota…` | Correcto | Correcto |
| P12 | Incluido en `I1/P12` | Correcto | Correcto |
| P13 | `P13: barrido IDOR…` | Correcto | Correcto |
