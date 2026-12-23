# Modelo de datos

## Entidades (D1)

Todas las tablas son `STRICT`. Importes en **céntimos** (enteros), porcentajes en **puntos básicos** (10 000 = 100 %), meses como `'YYYY-MM'` y fechas en ISO 8601 UTC.

```mermaid
erDiagram
  users ||--o{ sessions : "tiene"
  users ||--o{ products : "es propietario"
  users ||--o{ shares : "participa"
  users ||--o{ notifications : "recibe"
  users ||--o{ push_subscriptions : "dispositivos"
  users ||--o{ payment_events : "recibe / provoca"
  users ||--o{ activity_events : "provoca"
  users ||--o{ notification_mutes : "desactiva"
  users |o--o{ charges : "marca pagado"
  products ||--o{ payment_events : ""
  products ||--o{ shares : "se reparte en"
  products ||--|{ product_prices : "precio por tramos"
  products ||--o{ product_pauses : "meses archivados"
  shares ||--o{ charges : "genera (1 por mes)"
  products ||--o{ product_admins : "nombrados (regla 36)"
  users ||--o{ product_admins : ""
  products ||--o{ product_vpns : "VPN por persona (regla 29)"
  users ||--o{ product_vpns : ""
  users ||--o{ passkeys : "regla 27"
  users ||--o{ blocks : "bloquea / bloqueado (regla 37)"
  users ||--o{ reports : "denuncia / autor (regla 37)"

  users {
    int id PK
    text username UK "minúsculas, 3–24"
    text email UK "null: cuenta sin email o eliminada"
    text handle UK "id opaco para WebAuthn"
    blob avatar "WebP ≤100 KB"
    int is_admin
    text disabled_at
    text deleted_at "regla 34"
    text locale "gl | es | en; null = automático (regla 38)"
    text locale_seen "último idioma del dispositivo"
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
    int monthly_cost_cents "caché del último tramo"
    int billing_day "1–31"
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
    int credit_cents "abonos a favor − devuelto (regla 31)"
  }
  charges {
    int id PK
    int share_id FK
    text period "YYYY-MM, único por share"
    int amount_cents "debido"
    int paid_cents "pagado (≤ amount_cents)"
    int from_credit_cents "parte del saldo a favor"
    text paid_at
    int paid_marked_by FK
    text notified_at
    text adjusted_at "alta o corrección a mano"
    text held_by "módulo que asumió la deuda (solo pagados)"
  }
  product_prices {
    int product_id PK, FK
    text from_period PK "YYYY-MM"
    int monthly_cost_cents
  }
  product_pauses {
    int product_id PK, FK
    text from_period PK
    text to_period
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
    int debtor_id FK "nullable"
    int product_id FK
    int charge_id "sin FK"
    text action "pay | unpay | advance | unadvance | credit"
    int amount_cents
    text period
    text created_at
  }
  activity_events {
    int id PK
    int actor_id FK
    text scope "pot | calendar"
    int target_id "sin FK"
    text verb
    int ref "quedada o gasto (nullable)"
    text data "JSON"
    text created_at
  }
  notification_mutes {
    int user_id PK, FK
    text topic PK
  }
  product_admins {
    int product_id PK, FK
    int user_id PK, FK
    text added_at
  }
  product_vpns {
    int product_id PK, FK
    int user_id PK, FK
    text file_name "nullable, *.conf saneado"
    blob config_enc "AES-GCM del .conf (nullable)"
    int size_bytes
    text config_updated_at
    blob extras_enc "AES-GCM de JSON notes + links (nullable)"
    text updated_at
    int updated_by FK
  }
  settings {
    text key PK "open_registration, registration_pin, pin_failures, registration_locked_until"
    text value
  }
```

El diagrama está simplificado: se omiten las columnas de auditoría y de imagen `created_at` (users, sessions, products, notifications, push_subscriptions), `user_agent` (sessions), `avatar_mime` / `avatar_updated_at` (users) e `image_mime` / `image_updated_at` (products). El esquema completo está en `apps/api/migrations/*.sql`.

`product_prices` (regla 25) guarda el precio por tramos: un tramo rige desde `from_period` hasta el siguiente. Cada cargo usa el precio del tramo de su mes; antes del primer tramo, el primero. El "precio vigente" que muestran las vistas es el del mes del último día de pago. `products.monthly_cost_cents` se mantiene como caché del último tramo. `product_pauses` (regla 24) guarda los meses en que un producto desarchivado estuvo archivado, para no contarlos en el resumen (regla 26). `charges.adjusted_at` marca los cargos dados de alta o corregidos a mano (regla 23), que editar el producto no recalcula.

Regla 31 (migración 0010): `charges.paid_cents` es lo pagado y `amount_cents` lo debido; la deuda de un cargo pendiente es la diferencia. `from_credit_cents` ≤ `paid_cents` ≤ `amount_cents`. Los cargos de meses futuros existen solo pagados (adelantos); uno cuyo precio subió conserva `paid_at` hasta su día de pago y entonces pasa a pendiente. El saldo a favor de una share es `shares.credit_cents` − Σ `from_credit_cents` de sus cargos, así que borrar o reducir un cargo cubierto con saldo lo devuelve solo.

`login_codes` guarda los hashes de los códigos y enlaces del email durante 24 h (también cuentan para los límites de envío) y `passkey_challenges` los retos pendientes. Ninguna va en las copias.

`product_vpns` (regla 29, migración 0015) guarda por persona y suscripción el `.conf` de WireGuard y las notas y enlaces de sus administradores, todo cifrado con la subclave HKDF `colegas/vpn/enc` (formato `iv | tag | ct`). Las cuatro columnas del `.conf` son todas nulas o ninguna, y la fila existe solo si hay `.conf` o extras (CHECK). Va en las copias (cifrada). `product_admins` (regla 36) no incluye al propietario, que es administrador siempre. `reports.target_id` apunta a la tabla que diga `type`, sin FK, y `label` guarda el texto denunciado: la denuncia sobrevive a su borrado. Los avisos del admin (regla 30) son filas de `notifications` con `kind = 'admin_message'`.

`payment_events` es la cola de avisos de pagos agrupados (regla 16): cada marca/desmarca inserta una fila por cargo y destinatario en el mismo batch, y el cron las convierte en avisos y las borra. `charge_id` no tiene FK para que el aviso no se pierda si un cargo pendiente se borra al editar el producto; el evento ya guarda importe y mes. No va en las copias de seguridad (como `sessions`) y se vacía al restaurar. `activity_events` hace lo mismo con la actividad de botes y calendarios (regla 42). `notification_mutes` (los tipos de aviso desactivados) sí va en las copias.

Fuera de D1:

| Almacén | Contenido |
|---|---|
| KV `BACKUPS` | Contenido de las copias `.json.gz` (sin imágenes). El listado sale de la tabla `backups` de D1 (migración 0007), porque `kv.list` es eventualmente consistente. Los metadatos (tipo, fecha, tamaño, filas) permiten listarlas sin leerlas. También `deleted:<id>:<created_at>`, sin contenido y con caducidad de 30 días, por cada cuenta eliminada (regla 34). |
| R2 `FILES` | `avatars/<userId>` (WebP; `users.avatar_updated_at` es la versión) y `tickets/<expenseId>` (regla 33). No va en las copias. |
| Secrets del Worker | `COLEGAS_SECRET`, `RESEND_API_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `ANDROID_CERT_SHA256` |
| Vars del Worker | `VAPID_PUBLIC_KEY`, `ANDROID_PACKAGE`, `MAIL_FROM` |

## Migraciones

| Migración | Qué hace |
|---|---|
| `0001_init.sql` | users, sessions, products, shares, charges |
| `0002_groups_notifications.sql` | Día de pago, grupos (retirados en 0009), avisos y suscripciones push; marca los cargos existentes como avisados |
| `0003_admin.sql` | `is_admin`, `disabled_at`, `settings`; el usuario más antiguo pasa a admin |
| `0004_payment_events.sql` | Cola de avisos de pagos agrupados |
| `0005_security.sql` | Registro cerrado por defecto (también en despliegues existentes) e índice para purgar sesiones caducadas |
| `0006_prices.sql` | `product_prices` (con el tramo inicial de cada producto: su precio desde `start_period`), `product_pauses` y `charges.adjusted_at` |
| `0007_backup_index.sql` | Índice de copias `backups` en D1 |
| `0008_vpn.sql` | `vpn_configs`: `.conf` WireGuard, notas y enlaces por usuario, cifrados (regla 29) |
| `0009_drop_groups.sql` | Retira los grupos: borra `groups`, `group_members`, `products.group_id` y los avisos de grupo (ver abajo) |
| `0010_advance_payments.sql` | `charges.paid_cents` (los pagados, = `amount_cents`) y `from_credit_cents`, `shares.credit_cents` (0); reconstruye `payment_events` para admitir `advance`, `unadvance` y `credit` (regla 31) |
| `0011_meetups.sql` | Quedadas: calendarios, miembros, marcas, propuestas y votos (regla 32) |
| `0012_pots.sql` | Botes: `pots`, `pot_members`, `pot_expenses` (gastos y transferencias, `charge_id` de subscrición, `ticket_type`), `pot_splits` (regla 33) |
| `0013_accounts.sql` | `users.email`, `handle` (reutiliza la columna de la clave de acceso) y `deleted_at`; `login_codes`, `passkeys` y `passkey_challenges`. Los enlaces de acceso dejan de valer y se retira el PIN (reglas 27 y 34) |
| `0014_invitations.sql` | `users.hidden` e `invitations`: una fila por invitación sin responder a un producto (con su parte), calendario o bote (regla 35) |
| `0015_product_admins.sql` | `product_admins` y `product_vpns` (reglas 36 y 29); borra `vpn_configs` |
| `0016_moderation.sql` | `users.terms_version` y `terms_accepted_at`, `blocks` y `reports` (regla 37) |
| `0017_modules.sql` | `charges.held_by` (módulo que asumió la deuda); `invitations` y `reports` admiten destinos de cualquier módulo |
| `0018_locale.sql` | `users.locale` y `users.locale_seen` (regla 38) |
| `0019_storage.sql` | `users.avatar_bytes`, `pot_expenses.ticket_bytes` y `ticket_by` (regla 39); los tickets anteriores cuentan 0 |
| `0020_usage.sql` | `usage_events` (cada acción, por usuario), `usage_days` (sus totales diarios, para los informes), `usage_totals` (totales sin usuario) y `users.usage_off` (regla 41) |
| `0021_activity.sql` | `activity_events`, `notification_mutes` y `payment_events.debtor_id` (regla 42) |
| `0022_ticket_items.sql` | `pot_items`, `pot_item_claims`, `pot_expenses.settles_id` y `ai_usage` (regla 43) |

Las copias de 0003–0005 se restauran sin pérdida: a cada producto se le crea su tramo inicial, como hace la migración. Las de 0003–0014 se restauran sin administradores nombrados ni VPN (la VPN por usuario se descarta). Las de 0003–0015, sin bloqueos ni denuncias, y hay que volver a aceptar las condiciones. En las de 0003–0008 se ignoran las tablas `groups` y `group_members`, la columna `products.group_id` y los avisos de grupo (lo mismo que borra 0009). En las de 0003–0009 los cargos pagados quedan con `paid_cents = amount_cents` y el saldo a 0 (como 0010). En las de 0003–0012 se ignoran las claves de acceso y se conservan el email y las passkeys actuales.

**0009 y las FK.** SQLite no permite `DROP COLUMN` de una columna con `FOREIGN KEY`, así que 0009 reconstruye `products`. D1 no deja apagar las FK y el `DELETE` implícito de `DROP TABLE products` dispara los `ON DELETE CASCADE` de las hijas (`shares` → `charges`, `product_prices`, `product_pauses`, `payment_events`), aunque estén diferidas con `PRAGMA defer_foreign_keys`. Por eso la migración copia antes `products` y sus hijas a tablas auxiliares, borra y recrea `products` (mismas columnas, `CHECK`, `DEFAULT` e índice, sin `group_id`) y vuelve a insertar todas las filas con sus mismos id, padres antes que hijos; las hijas referencian `products` por nombre y siguen apuntando a la tabla nueva. Va entera en la transacción de la migración y con las FK diferidas: si quedara alguna referencia rota, falla sin cambiar nada. `migrations.test.ts` lo comprueba con datos en todas las tablas (`PRAGMA foreign_key_check` vacío e `integrity_check` ok).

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
| Congelado | El importe se guarda en el cargo. Editar el precio o la parte solo recalcula el cargo no pagado del mes en curso, salvo que esté ajustado a mano. |
| Precio por tramos | Cambiar el precio pide desde qué mes (en curso o futuro; por defecto, el próximo día de pago pendiente) y sustituye los tramos posteriores. Σ partes ≤ precio en el tramo vigente y en los futuros. |
| Deuda | Σ (importe − pagado) de los cargos con `paid_at` NULL, acumulados mes a mes. Los condonados (importe 0) no cuentan ni salen como pendientes. |
| Adelantos y saldo | Meses futuros pagados (≤ 24); si sube su precio la diferencia es deuda al vencer, si baja el exceso pasa al saldo a favor, que cubre lo pendiente más antiguo. Al archivar o quitar al participante, lo adelantado queda a devolver (regla 31). |
| Atrasados | El propietario puede dar de alta meses pasados (≤ 36 por vez) y corregir importes no pagados. La sincronización no los rellena ni los pisa. |
| Desarchivar | Vuelve a cobrar desde `firstPeriod(hoy)`; los meses archivados no se cobran (se adelanta `start_period` de las shares activas). |
| Borrar | Solo archivados sin deuda; cascada a shares, cargos, precios, pausas, eventos y avisos del producto. |
| Quitar participante | `end_period` = mes anterior. Su deuda pendiente se mantiene. |
| Archivar | Deja de generar cargos desde ese mes. Se muestra mientras haya deuda. |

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
  [*] --> Ajustado : alta de mes atrasado (regla 23)<br/>adjusted_at, notified_at
  Pendiente --> Ajustado : el propietario corrige el importe
  Ajustado --> Condonado : importe 0
  Condonado --> Ajustado : importe mayor que 0
  Ajustado --> Pagado : se marca pagado
  Pendiente --> [*] : se quita al participante o se archiva el producto<br/>(se borra el cargo pendiente del mes en curso)
  [*] --> Adelantado : pago por adelantado (regla 31)<br/>mes futuro, paid_at y paid_cents
  Adelantado --> Pagado : llega su día de pago
  Adelantado --> Pendiente : llega su día de pago con diferencia<br/>(subió el precio)
  Adelantado --> [*] : se desmarca, se archiva o se quita al participante<br/>(lo pagado va al saldo a favor)
```

Generación **perezosa**: no hay una tarea que cree los cargos de un mes de golpe. Cualquier lectura de saldos, y también el cron, ejecuta `readSync` + `syncWrites`: un único `INSERT OR IGNORE` con `json_each`, que inserta los que falten desde el último cargo de cada share hasta el último día de pago alcanzado, y, si hace falta, la aplicación del saldo a favor y el paso a pendiente de las diferencias de meses adelantados que vencen (regla 31). El "último cargo" no cuenta los meses futuros pagados por adelantado. Es idempotente gracias a `UNIQUE(share_id, period)` y `INSERT OR IGNORE`. Solo rellena hacia delante (meses posteriores al último cargo de la share) y cada mes usa el precio de su tramo; una huella de la share y de los tramos evita insertar con datos que cambiaron entre la lectura y la escritura.
