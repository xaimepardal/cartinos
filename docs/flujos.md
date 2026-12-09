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
  U->>B: abre https://…/acceso#k=CLAVE
  Note over B: el fragmento #k= no se envía al servidor
  B->>W: GET /acceso (sin la clave)
  W->>W: lee location.hash
  W->>A: POST /auth/key {key}
  A->>D: SELECT … WHERE access_key_lookup = HMAC(clave)
  alt no existe
    A-->>W: 401 invalid_key
  else desactivado
    A-->>W: 403 account_disabled
  else válido
    A->>D: INSERT sessions (sha256(token))
    A-->>W: 200 + Set-Cookie cartinos_session (HttpOnly, 1 año)
    W->>W: history.replaceState (borra la clave de la URL)
    W-->>U: redirige a /
  end
```

## 3. Petición autenticada (cualquier `/api/*`)

```mermaid
flowchart TD
  R[Petición] --> M{¿ruta existe?}
  M -- no --> E404[404 not_found]
  M -- sí --> C{¿mutación?}
  C -- sí --> O{Origin == origen?}
  O -- no --> E403[403 bad_origin]
  O -- sí --> T{Content-Type esperado?}
  T -- no --> E415[415]
  T -- sí --> S
  C -- no --> S[cargar sesión:<br/>cookie → sha256 → sessions JOIN users<br/>usuario activo]
  S --> H[handler de la ruta]
  H --> P{¿permiso?<br/>propietario · participante · miembro · admin}
  P -- no puede ver --> N404[404]
  P -- no puede editar --> N403[403]
  P -- sí --> B[lecturas de validación → db.batch atómico]
  B --> RSP[respuesta JSON · Cache-Control: no-store]
  B -. avisos generados .-> WU[waitUntil: enviar push]
```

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
3. Aplica las altas, reactivaciones, cambios y bajas de participantes.
4. Recalcula el cargo no pagado del mes en curso.
5. Inserta los avisos (`share_changed`, `share_removed`…).

## 5. Marcar un pago

```mermaid
sequenceDiagram
  actor Q as Deudor (Andrea)
  participant A as Worker
  participant D as D1
  actor O as Propietario (Xaime)
  Q->>A: POST /charges/:id/pay {}
  A->>D: ¿soy el deudor, el propietario o admin?
  A->>D: batch[UPDATE charges SET paid_at … WHERE paid_at IS NULL,<br/>INSERT notification payment_marked → propietario]
  A-->>Q: 200 {charge}
  A--)O: push "andrea ha pagado Netflix"
```

Si quien marca es el propietario, el aviso es `payment_confirmed` y va al deudor. Desmarcar (`unpay`) solo puede hacerlo el propietario o un admin, y genera `payment_unmarked`.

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
  alt 201
    A->>A: pushed_at = ahora
  else 404/410
    A->>A: borrar suscripción
  else 429/5xx/red
    A->>A: liberar → lo reintenta el cron (máx. 48 h)
  end
  PS->>SW: push
  SW->>U: showNotification(title, body)
  U->>SW: clic
  SW->>PF: enfoca la pestaña o abre data.url
```

En iOS, el push solo funciona con la PWA añadida a la pantalla de inicio.

## 7. Cron horario

```mermaid
flowchart TD
  T([scheduled cada hora]) --> S[syncCharges global<br/>1 batch]
  S --> H8{hora Madrid ≥ 8?}
  H8 -- sí --> BD[cargos del último día de pago<br/>sin pagar ni avisar →<br/>INSERT billing_due + notified_at<br/>mismo batch]
  H8 -- no --> PU
  BD --> PU{¿claves VAPID?}
  PU -- sí --> DP[deliverPending ≤ 40 fetch]
  PU -- no --> MK[marcar como procesados<br/>solo historial]
  DP --> H3{hora Madrid = 3<br/>y sin copia hoy?}
  MK --> H3
  H3 -- sí --> BK[copia auto en KV + retención]
  H3 -- no --> F([fin])
  BK --> F
```

Texto del aviso del día de pago: *"Hoy se paga Netflix — Envíale 4,00 € a xaime. Además debes 8,00 € de meses anteriores (total 12,00 €)."*

## 8. Copias de seguridad

```mermaid
sequenceDiagram
  actor AD as Admin
  participant UI as /admin#copias
  participant A as Worker
  participant D as D1
  participant K as KV BACKUPS
  AD->>UI: Crear copia
  UI->>A: POST /admin/backups
  A->>D: SELECT de cada tabla (salvo sessions e imágenes)
  A->>A: JSON → gzip (CompressionStream)
  A->>K: put(id, gz, metadata{kind, fecha, tamaño, filas})
  AD->>UI: Restaurar (escribe RESTAURAR)
  UI->>A: POST /admin/backups/:id/restore
  A->>K: get(id) → gunzip → validar formato y versión
  A->>K: copia pre-restore del estado actual
  A->>D: batch único: apartar imágenes actuales → borrar tablas →<br/>insertar filas → reponer imágenes → borrar sesiones
  A-->>UI: 204 → todos vuelven a entrar con su enlace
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
