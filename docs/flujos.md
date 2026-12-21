# Flujos

## 1. Alta de usuario

```mermaid
sequenceDiagram
  actor U as Usuario
  participant W as Web (/)
  participant A as Worker /api
  participant D as D1
  U->>W: elige username
  W->>A: POST /auth/register {username}
  A->>A: rate limit por IP · ¿BD vacía? ¿registro abierto con PIN? ¿bloqueado?
  alt BD vacía (primer usuario)
    A->>D: batch[INSERT users … WHERE NOT EXISTS users (será admin), INSERT sessions]
  else registro abierto sin pin en el cuerpo
    A-->>W: 403 pin_required (no cuenta)
    W-->>U: modal del PIN (4 casillas)
    U->>W: PIN
    W->>A: POST /auth/register {username, pin}
    A->>D: batch único (ver flujo 10)
  end
  A->>A: clave = 32 bytes aleatorios<br/>lookup = HMAC(k_mac, clave)<br/>enc = AES-GCM(k_enc, clave)
  A-->>W: 201 {user, accessLink} + Set-Cookie
  W-->>U: enlace + copiar + QR ("guárdalo")
```

Un admin también puede crear usuarios desde `/admin`, con el mismo resultado pero sin PIN y sin sesión para el usuario nuevo. Con el registro cerrado: 403 `registration_closed`.

## 2. Entrar con el enlace personal

```mermaid
sequenceDiagram
  actor U as Usuario
  participant B as Navegador
  participant W as /acceso
  participant A as Worker
  participant D as D1
  U->>B: abre https://…/acceso#35;k=CLAVE
  Note over B: el fragmento #35;k= no se envía al servidor
  B->>W: GET /acceso (sin la clave)
  W->>W: lee location.hash y lo borra (history.replaceState)
  opt ya hay una sesión en este navegador
    W->>A: POST /auth/key/check {key}
    A-->>W: {user} (sin abrir sesión)
    W-->>U: "Vas a entrar como X, se cerrará la sesión de Y" (si es otro usuario)
    U->>W: confirma
  end
  W->>A: POST /auth/key {key}
  A->>D: SELECT … WHERE access_key_lookup = HMAC(clave)
  alt no existe
    A-->>W: 401 invalid_key
  else desactivado
    A-->>W: 403 account_disabled
  else válido
    A->>D: batch[DELETE la sesión anterior de la cookie, INSERT sessions (sha256(token))]
    A-->>W: 200 + Set-Cookie colegas_session (HttpOnly, 1 año)
    W-->>U: location.replace('/')
  end
```

## 3. Petición autenticada (cualquier `/api/*`)

```mermaid
flowchart TD
  R[Petición] --> M{¿ruta existe?}
  M -- no --> E404[404 not_found]
  M -- otro método --> E405[405 method_not_allowed]
  M -- sí --> C{¿mutación?}
  C -- sí --> O{¿Origin ausente o == origen?}
  O -- no --> E403[403 bad_origin]
  O -- sí --> D{¿DELETE?}
  D -- sí --> S
  D -- no --> T{Content-Type esperado?}
  T -- no --> E415[415 unsupported_media_type]
  T -- sí --> S
  C -- no --> S[cargar sesión:<br/>cookie → sha256 → sessions JOIN users<br/>usuario activo]
  S --> H[handler de la ruta]
  H --> U{¿sesión?}
  U -- no --> E401[401 unauthorized]
  U -- sí --> P{¿permiso?<br/>propietario · participante · miembro · admin}
  P -- no puede ver --> N404[404]
  P -- no puede editar --> N403[403]
  P -- sí --> B[lecturas de validación → db.batch atómico]
  B --> RSP[respuesta JSON · Cache-Control: no-store]
  B -. avisos generados .-> WU[waitUntil: enviar push]
```

Rutas públicas (sin el paso de sesión obligatoria): `/health`, `/auth/register`, `/auth/key`, `/auth/key/check`, `/settings/public` y `/push/public-key`.

## 4. Crear o editar un producto

```mermaid
sequenceDiagram
  actor X as Propietario
  participant A as Worker
  participant D as D1
  participant P as Servicios push
  X->>A: POST /products {name, coste, día, shares}
  A->>A: validateProductInput (Σ partes ≤ coste, sin share del propietario)
  A->>D: ¿existen los usuarios y están activos?
  A->>D: batch[INSERT products, INSERT shares (json_each),<br/>INSERT cargo si hoy ya es día de pago,<br/>INSERT notifications share_added]
  A-->>X: 201 ProductDetail
  A--)P: waitUntil → push a los participantes añadidos
```

Al editar (PATCH), un único batch hace todo esto:
1. Genera los cargos pendientes con los datos anteriores al cambio.
2. Actualiza el producto y, si cambia el precio, reemplaza sus tramos (flujo 9).
3. Aplica las altas, reactivaciones y cambios de participantes, y las bajas (`end_period` = mes anterior y borrado de su cargo pendiente del mes en curso).
4. Recalcula el cargo no pagado del mes en curso (con el precio de ese mes), salvo si está ajustado a mano.
5. Si hoy ya es día de pago, inserta el primer cargo de las altas y reactivaciones.
6. Inserta los avisos (`share_added`, `share_changed`, `price_changed`, `share_removed`; y al propietario si edita un admin).
7. Lee el detalle que se devuelve (en el mismo batch).

## 5. Marcar un pago

```mermaid
sequenceDiagram
  actor Q as Deudor (Andrea)
  participant A as Worker
  participant D as D1
  participant C as Cron (cada 5 min)
  actor O as Propietario (Xaime)
  Q->>A: POST /charges/:id/pay {}
  A->>D: ¿soy el deudor, el propietario o admin?
  A->>D: batch[INSERT payment_events (→ propietario) WHERE paid_at IS NULL,<br/>UPDATE charges SET paid_at, paid_marked_by … WHERE paid_at IS NULL,<br/>SELECT cargo + quién lo marcó]
  A-->>Q: 200 {charge: {…, paidBy, canUnpay}}
  Note over Q,D: más marcas/desmarcas de Andrea → más eventos en la cola
  C->>D: grupos (destinatario, actor) con el último evento ≥ 5 min
  C->>D: batch[INSERT avisos (normalmente 1 por grupo, uno por sentido si hay marcas y desmarcas), DELETE sus eventos]<br/>(solo si el grupo sigue intacto)
  C--)O: push "andrea ha marcado 3 pagos" · "Total 12,00 €: Netflix (noviembre y diciembre 2026), Spotify (diciembre 2026)."
```

- Los eventos van al **deudor y al propietario, salvo al que actúa** (un admin ajeno avisa a los dos). `pay-all` mete un evento por cargo.
- **Desmarcar** (`unpay`, con confirmación en la web): el propietario y el admin siempre; el deudor solo los pagos que marcó él (`paid_marked_by`), si no 403. El `UPDATE` y el evento llevan la misma condición, por si otro lo vuelve a marcar entre medias.
- En el cron, dentro de un grupo, un `pay` y un `unpay` del mismo cargo se anulan; si todo se anula, no hay aviso (los eventos se borran igual). `payment_marked` para marcas y `payment_unmarked` para desmarcas; con un solo pago el texto nombra producto, mes e importe, con varios da el nº y el total. `url`: el producto si es uno solo, o `/`.
- El detalle del producto (`GET /products/:id`) trae en cada share los 12 últimos pagados (`paid`), con `paidBy` y `canUnpay`, en una sola consulta más (`row_number() OVER (PARTITION BY share_id)`).

## 6. Avisos push: suscripción y entrega

```mermaid
sequenceDiagram
  actor U as Usuario
  participant PF as /perfil
  participant SW as Service Worker
  participant A as Worker
  participant PS as Servicio push
  U->>PF: activa "Avisos en este dispositivo"
  PF->>PF: Notification.requestPermission()
  PF->>A: GET /push/public-key
  PF->>SW: pushManager.subscribe(applicationServerKey = VAPID pública)
  SW-->>PF: {endpoint, p256dh, auth}
  PF->>A: POST /push/subscriptions
  A->>A: ¿host permitido? (FCM, Mozilla, Apple, Windows, https:443, sin IP) si no, 400 invalid_endpoint<br/>¿p256dh válido? ¿endpoint de otro usuario con otras claves? → 409 subscription_conflict
  Note over A: … más tarde, un evento genera un aviso …
  A->>A: liberar reclamaciones de más de 15 min<br/>reclamar avisos (pushed_at = token)<br/>endpoint no permitido → borrar sin fetch<br/>cifrar aes128gcm con p256dh/auth<br/>firmar JWT VAPID (ES256)
  A->>PS: POST endpoint (TTL 86400, Urgency normal, redirect manual, máx. 10 s)
  alt 2xx
    A->>A: pushed_at = ahora
  else 404/410
    A->>A: borrar suscripción
  else 429/5xx/red/tiempo agotado en todos los dispositivos, o sin presupuesto
    A->>A: liberar → lo reintenta el cron (máx. 48 h)
  else 3xx, otro 4xx o error local (p. ej. al cifrar)
    A->>A: se da por enviado (failed), la suscripción no se borra
  end
  PS->>SW: push
  SW->>U: showNotification(title, body)
  U->>SW: clic
  SW->>PF: enfoca una pestaña de la app y navega a data.url (si no, abre una nueva)
```

En iOS, el push solo funciona con la PWA añadida a la pantalla de inicio.

## 7. Cron cada 5 minutos

```mermaid
flowchart TD
  T([scheduled cada 5 min]) --> S[readSync global → 1 batch:<br/>INSERT cargos pendientes +<br/>leer cargos por avisar si ≥ 08:00 +<br/>leer avisos de pagos listos]
  S --> H8{hora Madrid ≥ 8?}
  H8 -- sí --> BD[cargos del último día de pago<br/>sin pagar ni avisar →<br/>INSERT billing_due + notified_at<br/>en un 2.º batch]
  H8 -- no --> PE
  BD --> PE{¿grupos de payment_events<br/>con el último evento ≥ 5 min?}
  PE -- sí --> PG[agrupar por destinatario y actor,<br/>anular pay+unpay del mismo cargo →<br/>INSERT avisos + DELETE eventos<br/>mismo batch, si el grupo sigue intacto]
  PE -- no --> PU
  PG --> PZ{¿primer pase de la hora?}
  PZ -- sí --> PR[purgas: sesiones sin uso 180 días,<br/>avisos leídos de más de 180 días,<br/>más de 500 avisos por usuario]
  PZ -- no --> PU
  PR --> PU{¿claves VAPID?}
  PU -- sí --> DP[liberar reclamaciones de más de 15 min →<br/>deliverPending ≤ 40 fetch, 10 s cada uno]
  PU -- no --> MK[marcar como procesados<br/>solo historial]
  DP --> F([fin])
  MK --> F
  T --> H3{hora Madrid = 3<br/>y sin copia hoy?}
  H3 -- sí --> BK[copia auto en KV + retención]
  H3 -- no --> F2([fin])
  BK --> F2
```

La copia automática va en paralelo e independiente (`Promise.allSettled`): si el envío push se cuelga o falla, la copia se hace igual, y la ejecución se marca como fallida si falla cualquiera de las dos. Los avisos de pagos de un grupo salen cuando pasan 5 min sin cambios o, como mucho, 30 min después del primer evento.

Doce ejecuciones por hora no duplican nada: los cargos usan `INSERT OR IGNORE`, el día de pago `notified_at`, los avisos de pagos borran sus eventos en el mismo batch (y no hacen nada si otra ejecución ya los consumió), el push reclama con un token y la copia automática solo se crea si no hay una `auto` de hoy.

Texto del aviso del día de pago: *"Hoy se paga Netflix — Envíale 4,00 € a xaime. Además debes 8,00 € de meses anteriores (total 12,00 €)."*

## 8. Copias de seguridad

```mermaid
sequenceDiagram
  actor AD as Admin
  participant UI as /admin#35;copias
  participant A as Worker
  participant D as D1
  participant K as KV BACKUPS
  AD->>UI: Crear copia
  UI->>A: POST /admin/backups
  A->>D: SELECT de cada tabla (salvo sessions, payment_events e imágenes)
  A->>A: JSON → gzip (CompressionStream)
  A->>K: put(id, gz, metadata{kind, fecha, tamaño, filas})
  AD->>UI: Restaurar (escribe RESTAURAR)
  UI->>A: POST /admin/backups/:id/restore
  A->>K: get(id) → gunzip (máx. 8 M caracteres) → validar formato, versión y migración (0003–0009,<br/>las anteriores a 0006 reciben el tramo de precio inicial de cada producto, las anteriores a 0008 sin VPN,<br/>las anteriores a 0009 sin tablas, columna ni avisos de grupos)
  A->>K: copia pre-restore del estado actual
  A->>D: batch único: borrar sesiones y payment_events → apartar imágenes actuales →<br/>borrar tablas (salvo el estado del bloqueo del PIN) → insertar filas → reponer imágenes
  A-->>UI: 204 + Set-Cookie que caduca la sesión → todos vuelven a entrar con su enlace
```

## 9. Cambio de precio con fecha (regla 25)

```mermaid
sequenceDiagram
  actor X as Propietario
  participant A as Worker
  participant D as D1
  X->>A: PATCH /products/:id {monthlyCostCents, priceFrom?, shares…}
  A->>A: priceFrom ausente y precio = vigente → historial sin cambios<br/>priceFrom ausente y otro precio → desde el mes siguiente al último día de pago<br/>priceFrom < mes en curso → 400 invalid_period
  A->>A: tramos = los anteriores a M + (M, precio), se fusionan los iguales consecutivos<br/>Σ partes ≤ precio en el tramo vigente y en todos los posteriores (400 over_assigned)
  A->>D: batch[cargos pendientes, UPDATE products, DELETE + INSERT product_prices,<br/>shares, recalcular el no pagado del mes en curso si M es ese mes,<br/>INSERT price_changed a quien le cambia la parte en M]
  A-->>X: ProductDetail (monthlyCostCents vigente + prices)
```

- Cada cargo que genere después la sincronización usa el precio del tramo de **su** mes. Los ya generados no cambian (regla 6).
- Cancelar un cambio programado para M: guardar el precio anterior desde M (el tramo se fusiona con el anterior y desaparece). Repetir lo mismo no hace nada ni avisa.

## 10. PIN de registro (regla 27)

```mermaid
sequenceDiagram
  actor U as Visitante
  participant A as Worker
  participant D as D1
  participant AD as Admins activos
  U->>A: POST /auth/register {username, pin}
  A->>A: rate limit por IP · formato (400) · ¿cerrado? (403) · ¿bloqueado? (423)
  A->>A: h = HMAC(k_pin, pin)
  A->>D: batch único:<br/>1. INSERT users … WHERE abierto AND no bloqueado AND registration_pin = h<br/>2. INSERT sessions … del usuario recién creado (si lo hay)<br/>3. pin_failures = 0 si se creó, +1 si abierto, no bloqueado y PIN distinto<br/>4. si pin_failures ≥ 3 → registration_locked_until = ahora + 72 h<br/>5. si pin_failures ≥ 3 → INSERT avisos registration_locked<br/>6. si pin_failures ≥ 3 → pin_failures = 0<br/>7. SELECT estado
  alt creado
    A-->>U: 201 + Set-Cookie
  else bloqueado
    A-->>U: 423 registration_locked {lockedUntil}
    A--)AD: push "Registro bloqueado durante 72 h"
  else PIN incorrecto
    A-->>U: 403 invalid_pin {remainingAttempts}
  end
```

Como todo se decide dentro del batch (una transacción), dos intentos simultáneos se serializan: el que llega tras el 3.er fallo ve el bloqueo y no cuenta ni entra, aunque traiga el PIN correcto. El bloqueo caduca solo a las 72 h o lo quita un admin (`PATCH /admin/settings {unlockRegistration: true}`).

## 11. Correcciones, atrasados, desarchivar y borrar (reglas 23 y 24)

- `POST /shares/:id/charges {from, to, amountCents}`: batch 1 = sincronizar + leer los meses que ya existen; batch 2 = `INSERT` de los que faltan (`adjusted_at`, `notified_at`) + un aviso `charges_added` al deudor. Si otro creó uno de esos meses entre medias, el `INSERT` falla entero (409 `conflict`).
- `PATCH /charges/:id {amountCents}`: batch = aviso `charge_changed` y `UPDATE`, ambos con la condición `paid_at IS NULL`.
- `POST /products/:id/unarchive`: batch = `UPDATE products SET archived_at = NULL WHERE archived_at = <leído>`, `start_period` de las shares activas = `firstPeriod(hoy)`, pausa con los meses archivados y avisos `product_unarchived`.
- `POST /products/:id/purge {name}`: `DELETE products WHERE archivado AND sin deuda` (cascada a shares, cargos, tramos, pausas y eventos) y borrado de los avisos con su url, en un batch.

## 12. VPN WireGuard (regla 29)

```mermaid
sequenceDiagram
  actor AD as Administrador de la suscripción
  participant W as Web (/product)
  participant A as Worker
  participant D as D1
  actor U as Usuario
  AD->>W: VPN de U → Subir .conf
  W->>W: file.text() + validateVpnConfig (mismo código que el servidor)
  W->>A: PUT /products/:id/members/:userId/vpn {fileName, config}
  A->>A: validar → AES-GCM(k_vpn, config)
  A->>D: batch: UPSERT product_vpns + aviso vpn_updated (no al actor) + SELECT
  A-->>W: {vpn, notes, links} (sin contenido)
  AD->>W: Notas e ligazóns → Gardar
  W->>A: PATCH /products/:id/members/:userId/vpn {notes, links}
  A->>D: batch: UPSERT extras_enc cifrado + un aviso si algo cambió
  U->>W: Detalle de la suscripción
  W->>A: GET /products/:id/vpn
  A-->>W: {vpn, notes, links} (no-store)
  U->>W: Descargar .conf (enlace a la API)
  W->>A: GET /products/:id/vpn/config
  A-->>U: text/plain, attachment, no-store
  U->>W: Mostrar QR
  W->>A: GET /products/:id/vpn/config (fetch, no-store)
  W->>W: uqr → SVG en el DOM (se borra al ocultar o salir)
```

Un administrador no tiene ruta para leer el `.conf` de otra persona: solo metadatos, notas y enlaces. `DELETE` borra el `.conf` (aviso `vpn_removed`) y conserva notas y enlaces.

## 13. Aviso del admin (regla 30)

```mermaid
sequenceDiagram
  actor AD as Admin
  participant A as Worker
  participant D as D1
  participant P as Servicios push
  AD->>A: POST /admin/messages {userIds | 'all', title, body}
  A->>A: validateAdminMessage + recorte de avisos
  A->>D: INSERT INTO notifications SELECT … FROM users<br/>WHERE activo AND (id IN json_each(lista) | id ≠ admin)
  A-->>AD: {sent}
  A--)P: waitUntil: deliverPending (presupuesto 40)
  Note over A,P: el resto lo envía el cron cada 5 min
```

## 14. Pago por adelantado y cambio de precio (regla 31)

```mermaid
sequenceDiagram
  actor Q as Deudor, propietario o admin
  participant A as Worker
  participant D as D1
  Q->>A: POST /shares/:id/advance {months | to | amountCents}
  A->>D: ¿deudor, propietario o admin? (si no, 404) · ¿activa y sin archivar? (409)
  A->>D: batch[sincronizar, SELECT deuda pendiente, SELECT meses futuros ya pagados]
  A->>A: planAdvance (shared): deuda completa más antigua → meses futuros completos (≤ 24) → resto a favor
  A->>D: batch[SELECT resto real, evento credit + shares.credit_cents += resto,<br/>eventos pay + UPDATE deuda, INSERT meses pagados (sin OR IGNORE) + eventos advance,<br/>saldo sobre lo pendiente]
  A-->>Q: 200 {debtPeriods, months, creditCents} (409 conflict si otro pagó esos meses)
```

```mermaid
sequenceDiagram
  actor X as Propietario
  participant A as Worker
  participant D as D1
  participant C as Sincronización (lectura o cron)
  X->>A: PATCH /products/:id {precio nuevo desde M}
  A->>D: batch[… , importe nuevo de los meses adelantados ≥ M conservando paid_cents<br/>(exceso pagado → shares.credit_cents), saldo sobre las diferencias, price_changed con la diferencia o el saldo]
  Note over D: sube: paid_cents < amount_cents, "pendente de axuste", no es deuda
  C->>D: al llegar su día de pago: paid_at = NULL → la diferencia es deuda
```

- Desmarcar un mes futuro lo borra (`unadvance`); lo que cubrió el saldo vuelve a él y el hueco se cobra al vencer.
- Archivar o quitar al participante: `refundAheadStatements` pasa lo adelantado al saldo y borra esos cargos; el saldo cubre la deuda y el resto queda a devolver hasta `POST /shares/:id/refund`.

## 15. Despliegue

```mermaid
flowchart LR
  DEV[git push] --> CI[GitHub Actions:<br/>npm ci · check · build ·<br/>wrangler deploy --dry-run]
  DEV -. manual .-> MIG[npm run db:migrate:remote]
  MIG --> DEP[npm run deploy<br/>astro build + wrangler deploy]
  DEP --> CF[(Cloudflare)]
```

La CI solo comprueba, no despliega. Hay que aplicar las migraciones antes de desplegar el código que las necesita. Los pasos detallados están en [cloudflare.md](cloudflare.md).
