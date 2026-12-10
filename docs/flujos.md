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
  A->>A: rate limit por IP · ¿registro abierto o primer usuario?
  A->>A: clave = 32 bytes aleatorios<br/>lookup = HMAC(k_mac, clave)<br/>enc = AES-GCM(k_enc, clave)
  A->>D: batch[INSERT users (is_admin = no hay usuarios), INSERT sessions]
  A-->>W: 201 {user, accessLink} + Set-Cookie
  W-->>U: enlace + copiar + QR ("guárdalo")
```

Un admin también puede crear usuarios desde `/admin`, con el mismo resultado pero sin sesión para el usuario nuevo.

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
  W->>A: POST /auth/key {key}
  A->>D: SELECT … WHERE access_key_lookup = HMAC(clave)
  alt no existe
    A-->>W: 401 invalid_key
  else desactivado
    A-->>W: 403 account_disabled
  else válido
    A->>D: INSERT sessions (sha256(token))
    A-->>W: 200 + Set-Cookie cartinos_session (HttpOnly, 1 año)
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

Rutas públicas (sin el paso de sesión obligatoria): `/health`, `/auth/register`, `/auth/key`, `/settings/public` y `/push/public-key`.

## 4. Crear o editar un producto

```mermaid
sequenceDiagram
  actor X as Propietario
  participant A as Worker
  participant D as D1
  participant P as Servicios push
  X->>A: POST /products {name, coste, día, grupo, shares}
  A->>A: validateProductInput (Σ partes ≤ coste, sin share del propietario)
  A->>D: ¿existen los usuarios? ¿soy miembro del grupo?
  A->>D: batch[INSERT products, INSERT shares (json_each),<br/>INSERT cargo si hoy ya es día de pago,<br/>INSERT notifications share_added]
  A-->>X: 201 ProductDetail
  A--)P: waitUntil → push a los participantes añadidos
```

Al editar (PATCH), un único batch hace todo esto:
1. Genera los cargos pendientes con los datos anteriores al cambio.
2. Actualiza el producto.
3. Aplica las altas, reactivaciones y cambios de participantes, y las bajas (`end_period` = mes anterior y borrado de su cargo pendiente del mes en curso).
4. Recalcula el cargo no pagado del mes en curso.
5. Si hoy ya es día de pago, inserta el primer cargo de las altas y reactivaciones.
6. Inserta los avisos (`share_added`, `share_changed`, `share_removed`; y al propietario si edita un admin).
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
  Note over A: … más tarde, un evento genera un aviso …
  A->>A: reclamar avisos (pushed_at = token)<br/>cifrar aes128gcm con p256dh/auth<br/>firmar JWT VAPID (ES256)
  A->>PS: POST endpoint (TTL 86400, Urgency normal)
  alt 2xx
    A->>A: pushed_at = ahora
  else 404/410 o claves no válidas
    A->>A: borrar suscripción
  else 429/5xx/red en todos los dispositivos, o sin presupuesto
    A->>A: liberar → lo reintenta el cron (máx. 48 h)
  else otro 4xx
    A->>A: se da por enviado (failed)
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
  PG --> PU{¿claves VAPID?}
  PU -- sí --> DP[deliverPending ≤ 40 fetch]
  PU -- no --> MK[marcar como procesados<br/>solo historial]
  DP --> H3{hora Madrid = 3<br/>y sin copia hoy?}
  MK --> H3
  H3 -- sí --> BK[copia auto en KV + retención]
  H3 -- no --> F([fin])
  BK --> F
```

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
  A->>K: get(id) → gunzip → validar formato, versión y migración (0003/0004)
  A->>K: copia pre-restore del estado actual
  A->>D: batch único: borrar sesiones y payment_events → apartar imágenes actuales →<br/>borrar tablas → insertar filas → reponer imágenes
  A-->>UI: 204 + Set-Cookie que caduca la sesión → todos vuelven a entrar con su enlace
```

## 9. Despliegue

```mermaid
flowchart LR
  DEV[git push] --> CI[GitHub Actions:<br/>npm ci · check · build ·<br/>wrangler deploy --dry-run]
  DEV -. manual .-> MIG[npm run db:migrate:remote]
  MIG --> DEP[npm run deploy<br/>astro build + wrangler deploy]
  DEP --> CF[(Cloudflare)]
```

La CI solo comprueba, no despliega. Hay que aplicar las migraciones antes de desplegar el código que las necesita. Los pasos detallados están en [cloudflare.md](cloudflare.md).
