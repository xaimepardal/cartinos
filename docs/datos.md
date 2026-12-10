# Modelo de datos

## Entidades (D1)

Todas las tablas son `STRICT`. Importes en **céntimos** (enteros), porcentajes en **puntos básicos** (10 000 = 100 %), meses como `'YYYY-MM'` y fechas en ISO 8601 UTC.

```mermaid
erDiagram
  users ||--o{ sessions : "tiene"
  users ||--o{ products : "es propietario"
  users ||--o{ shares : "participa"
  users ||--o{ group_members : "es miembro"
  users ||--o{ groups : "administra"
  users ||--o{ notifications : "recibe"
  users ||--o{ push_subscriptions : "dispositivos"
  users ||--o{ payment_events : "recibe / provoca"
  users |o--o{ charges : "marca pagado"
  products ||--o{ payment_events : ""
  groups ||--o{ group_members : ""
  groups |o--o{ products : "agrupa"
  products ||--o{ shares : "se reparte en"
  shares ||--o{ charges : "genera (1 por mes)"

  users {
    int id PK
    text username UK "minúsculas, 3–24"
    text access_key_lookup UK "HMAC de la clave"
    blob access_key_enc "AES-GCM de la clave"
    blob avatar "WebP ≤100 KB"
    int is_admin
    text disabled_at
  }
  sessions {
    text token_hash PK "SHA-256 del token de la cookie"
    int user_id FK
    text last_seen_at
  }
  products {
    int id PK
    int owner_id FK
    text name
    int monthly_cost_cents
    int billing_day "1–31"
    int group_id FK "nullable"
    blob image
    text start_period
    text archived_at
  }
  shares {
    int id PK
    int product_id FK
    int user_id FK
    text kind "fixed | percent"
    int value "céntimos o pb"
    text start_period
    text end_period "null = activa"
  }
  charges {
    int id PK
    int share_id FK
    text period "YYYY-MM, único por share"
    int amount_cents "congelado"
    text paid_at
    int paid_marked_by FK
    text notified_at
  }
  groups {
    int id PK
    int owner_id FK "administrador del grupo"
    text name
  }
  group_members {
    int group_id PK, FK
    int user_id PK, FK
  }
  notifications {
    int id PK
    int user_id FK
    text kind
    text title
    text body
    text url
    text read_at
    text pushed_at
  }
  push_subscriptions {
    int id PK
    int user_id FK
    text endpoint UK
    text p256dh
    text auth
  }
  payment_events {
    int id PK
    int recipient_id FK
    int actor_id FK
    int product_id FK
    int charge_id "sin FK"
    text action "pay | unpay"
    int amount_cents
    text period
    text created_at
  }
  settings {
    text key PK "open_registration"
    text value
  }
```

El diagrama está simplificado: se omiten las columnas de auditoría y de imagen `created_at` (users, sessions, products, groups, notifications, push_subscriptions), `user_agent` (sessions), `added_at` (group_members), `avatar_mime` / `avatar_updated_at` (users) e `image_mime` / `image_updated_at` (products). El esquema completo está en `apps/api/migrations/*.sql`.

`payment_events` es la cola de avisos de pagos agrupados (regla 16): cada marca/desmarca inserta una fila por cargo y destinatario en el mismo batch, y el cron las convierte en avisos y las borra. `charge_id` no tiene FK para que el aviso no se pierda si un cargo pendiente se borra al editar el producto; el evento ya guarda importe y mes. No va en las copias de seguridad (como `sessions`) y se vacía al restaurar.

Fuera de D1:

| Almacén | Contenido |
|---|---|
| KV `BACKUPS` | Copias `.json.gz` (sin imágenes). Los metadatos (tipo, fecha, tamaño, filas) permiten listarlas sin leerlas. |
| Secrets del Worker | `CARTINOS_SECRET`, `VAPID_PRIVATE_KEY` |
| Vars del Worker | `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` |

## Vista de clases del dominio

El código es funcional, sin clases de dominio, pero conceptualmente:

```mermaid
classDiagram
  class User {
    username
    isAdmin
    disabled
    accessLink()
  }
  class Product {
    name
    monthlyCostCents
    billingDay
    ownerPartCents()
    archive()
  }
  note for Product "ownerPartCents = coste − Σ partes"
  class Share {
    kind: fixed|percent
    value
    monthlyCents()
    unpaidCents()
  }
  note for Share "monthlyCents: fixed → value; percent → round_half_up(coste×value/10000)"
  class Charge {
    period
    amountCents
    paidAt
    pay(by)
    unpay()
  }
  class Group {
    name
    totals()
  }
  class Notification {
    kind
    title
    body
    url
  }
  User "1" --> "*" Product : propietario
  User "1" --> "*" Share : participante
  Product "1" --> "*" Share
  Share "1" --> "*" Charge
  Group "0..1" --> "*" Product
  Group "*" --> "*" User : miembros
  User "1" --> "*" Notification
```

## Reglas clave

| Regla | Resumen |
|---|---|
| Propietario | Paga el producto y nunca se debe nada a sí mismo: no tiene share. "Tu parte" (coste − Σ partes) es solo informativa. |
| Reparto | Σ partes ≤ coste. Puede ser menor; el resto lo pone el propietario. |
| Importe | `fixed` → `value`; `percent` → `round_half_up(coste × value / 10000)`. |
| Día de pago | `billing_day` 1–31, recortado al último día en meses cortos. El cargo del mes aparece ese día (hora de Madrid). |
| Inicio | Algo creado después del día de pago empieza a cobrar el mes siguiente (`firstPeriod`). |
| Congelado | El importe se guarda en el cargo. Editar el precio o la parte solo recalcula el cargo no pagado del mes en curso. |
| Deuda | Σ cargos con `paid_at` NULL, acumulados mes a mes. |
| Quitar participante | `end_period` = mes anterior. Su deuda pendiente se mantiene. |
| Archivar | Deja de generar cargos desde ese mes. Se muestra mientras haya deuda. |
| Grupos | Solo organizan. Elegir un grupo precarga participantes, pero las shares son independientes del grupo. |

## Ciclo de vida de un cargo

```mermaid
stateDiagram-v2
  [*] --> Pendiente : llega el día de pago<br/>(lectura o cron, INSERT OR IGNORE)
  Pendiente --> Pendiente : cambia precio/parte<br/>(solo mes en curso)
  Pendiente --> Avisado : cron ≥ 08:00 Madrid<br/>notified_at + aviso billing_due
  Avisado --> Pagado : deudor, propietario o admin marca<br/>paid_at, paid_marked_by
  Pendiente --> Pagado : marcado antes del aviso
  Pagado --> Pendiente : desmarca (si no se había avisado)
  Pagado --> Avisado : desmarca el propietario o un admin<br/>(o el deudor si lo marcó él; notified_at se conserva)
  Pendiente --> [*] : se quita al participante o se archiva el producto<br/>(se borra el cargo pendiente del mes en curso)
```

Generación **perezosa**: no hay una tarea que cree los cargos de un mes de golpe. Cualquier lectura de saldos, y también el cron, ejecuta `readSync` + `chargesInsert` (un único `INSERT OR IGNORE` con `json_each`), que inserta los que falten desde el último cargo de cada share hasta el último día de pago alcanzado. Es idempotente gracias a `UNIQUE(share_id, period)` y `INSERT OR IGNORE`.
