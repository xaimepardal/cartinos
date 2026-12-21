# Cloudflare: despliegue, configuración y mantenimiento

Colegas corre en un único Worker: `/api/*` lo atiende `apps/api/src/worker.ts`; el resto lo sirve Workers Static Assets desde `apps/web/dist`. Los datos viven en D1. Todo cabe en el plan gratuito y queda en `https://colegasapp.com` (`routes` en `apps/api/wrangler.jsonc`). `workers_dev: false`: no responde en `*.workers.dev`.

Toda orden de `wrangler` se ejecuta desde la raíz del repo con `--config apps/api/wrangler.jsonc` (los scripts de npm ya lo incluyen).

## 1. Primer despliegue

```sh
npm ci
npx wrangler login                                   # abre el navegador; cuenta gratuita
npx wrangler d1 create colegas-app                      # copia el database_id en apps/api/wrangler.jsonc
npx wrangler kv namespace create BACKUPS             # copia el id en kv_namespaces de apps/api/wrangler.jsonc
npx wrangler r2 bucket create colegas-app-files          # avatares y tickets (antes, activa R2 en el panel: pide tarjeta)
npm run db:migrate:remote                            # crea las tablas en D1
openssl rand -hex 32 > ~/colegas-secret.txt         # GUÁRDALO fuera del repo
npx wrangler secret put COLEGAS_SECRET --config apps/api/wrangler.jsonc < ~/colegas-secret.txt
npm run vapid                                        # opcional (push): sigue las instrucciones que imprime
npm run deploy                                       # build de la web + wrangler deploy
```

El dominio de `routes` tiene que ser una zona de la cuenta: `wrangler deploy` crea el DNS y el certificado (falla si ya hay un registro con ese nombre).

**Tras desplegar, en seguida:**

1. Abre la URL y **regístrate el primero**: con la base de datos vacía el registro está abierto solo para ese primer usuario (sin PIN), que es el administrador (`/admin`). Guarda tu enlace personal. Si al entrar no eres admin, alguien se te adelantó: borra la base de datos y vuelve a empezar.
2. El registro **viene cerrado**: los demás no pueden darse de alta. O creas tú las cuentas en `/admin` → Usuarios, o
3. en `/admin` → Ajustes **fijas un PIN de registro** de 4 dígitos y **abres el registro** si quieres. Pasa el PIN a quien vaya a apuntarse; tras 3 fallos seguidos el registro se bloquea 72 h y te llega un aviso (puedes desbloquearlo antes). Ciérralo cuando se haya apuntado todo el mundo.

## 2. Configuración

| Qué | Dónde | Notas |
|---|---|---|
| `database_id` | `apps/api/wrangler.jsonc` | No es secreto; va en el repo. |
| KV `BACKUPS` (id) | `kv_namespaces` en `apps/api/wrangler.jsonc` | Copias de seguridad. No es secreto. En local no hace falta. Sin binding, `/api/admin/backups` responde 503. |
| `COLEGAS_SECRET` | `wrangler secret put` | 32 bytes (hex o base64). Cifra los enlaces de acceso. **Si se pierde o cambia, todos los enlaces dejan de valer.** |
| `VAPID_PUBLIC_KEY` | `vars` en `apps/api/wrangler.jsonc` | Clave pública VAPID (de `npm run vapid`). Vacía = sin push: los avisos solo quedan en el historial y `GET /api/push/public-key` responde 503. |
| `VAPID_SUBJECT` | `wrangler secret put VAPID_SUBJECT` | Contacto `mailto:` del JWT VAPID. Secret para que el email no quede en el repo; sin él, `mailto:admin@example.com`. |
| `VAPID_PRIVATE_KEY` | `wrangler secret put VAPID_PRIVATE_KEY` | Escalar privado del par VAPID. Si se cambia el par, cada dispositivo debe volver a activar los avisos. |
| `ANDROID_PACKAGE` | `vars` en `apps/api/wrangler.jsonc` | applicationId de la TWA (`/.well-known/assetlinks.json`). |
| `ANDROID_CERT_SHA256` | `wrangler secret put ANDROID_CERT_SHA256` | Huellas SHA-256 separadas por comas (clave de subida y la de firma de Play). Sin ella, `assetlinks.json` da 404 y la app muestra la barra de URL. |
| Cron | `triggers.crons` en `apps/api/wrangler.jsonc` | Cada 5 min (`*/5 * * * *`): genera cargos, avisa del día de pago desde las 08:00 de Madrid, agrupa los avisos de pagos (regla 16), envía y reintenta push pendientes (48 h; libera los envíos de invocaciones que murieron) y en la hora de las 03:00 hace la copia automática (independiente del resto). Una vez por hora **purga** las sesiones sin uso en 180 días, los avisos leídos de más de 180 días y los que pasen de 500 por usuario. |
| Registro abierto y PIN | `/admin` → Ajustes | Por defecto cerrado: solo el admin crea cuentas. Para abrirlo hay que fijar antes un PIN de 4 dígitos (se guarda como HMAC). Desde ahí también se desbloquea tras 3 fallos de PIN. |
| URL pública | — | No se configura: se toma del origen de cada petición. |
| Local | `apps/api/.dev.vars` | Copia de `.dev.vars.example`. No se sube (`.gitignore`). |

Listar secretos: `npx wrangler secret list --config apps/api/wrangler.jsonc`.

## 3. Actualizar

```sh
git pull
npm ci
npm run check
npm run db:migrate:remote    # solo si hay migraciones nuevas en apps/api/migrations/
npm run deploy
```

Aplica las migraciones **antes** del deploy: el código nuevo espera el esquema nuevo. Las migraciones solo añaden; nunca se editan las ya aplicadas.

`0002_groups_notifications.sql` añade día de pago, grupos (retirados después en `0009_drop_groups.sql`) y notificaciones; marca los cargos existentes como ya avisados para que el primer cron no envíe avisos de día de pago atrasados.

`0004_payment_events.sql` añade la cola de avisos de pagos agrupados; las copias hechas con `0003` se siguen pudiendo restaurar.

`0005_security.sql` **cierra el registro** (también en despliegues que ya lo tenían abierto) y añade el índice para purgar sesiones caducadas. Para volver a abrirlo: fija un PIN y ábrelo en `/admin` → Ajustes.

`0006_prices.sql` crea el historial de precios (`product_prices`, con un tramo por producto: su precio actual desde que empezó), las pausas de los desarchivados (`product_pauses`) y la marca de cargos corregidos a mano (`charges.adjusted_at`). Las copias de `0003` a `0005` se siguen pudiendo restaurar: a cada producto se le crea su tramo inicial.

Volver a una versión anterior: `npx wrangler rollback --config apps/api/wrangler.jsonc` (no deshace migraciones de D1).

## 4. Mantenimiento

**Copias de seguridad**
- Desde `/admin` → Copias: crear, descargar (`.json.gz`), restaurar, subir un `.json.gz` y borrar. Se guardan en KV (`BACKUPS`). Automática cada día a las 03:00 de Madrid; se conservan 14 automáticas, 30 manuales y 5 `pre-restore`, ninguna de más de 30 días (la que se crea sola antes de cada restauración). Solo se restauran copias de un esquema compatible (hoy, hechas con 0003 a 0012; las anteriores a 0008, sin VPN, y las anteriores a 0009, sin los grupos retirados) y de como mucho 20 MB comprimidas y 8 M caracteres descomprimidas. Restaurar reemplaza todas las tablas (salvo las imágenes actuales, que se conservan), vacía `sessions` y `payment_events` y cierra todas las sesiones: cada uno vuelve a entrar con su enlace (los enlaces son los de la copia y solo valen con el mismo `COLEGAS_SECRET`).
- D1 Time Travel guarda 7 días en el plan gratuito. Restaurar a un momento: `npx wrangler d1 time-travel restore colegas-app --timestamp=<ISO8601> --config apps/api/wrangler.jsonc`.
- Copia fuera de Cloudflare (recomendado, p. ej. semanal desde tu homelab con cron):
  ```sh
  npx wrangler d1 export colegas-app --remote --output backup-$(date +%F).sql --config apps/api/wrangler.jsonc
  ```
  Guárdala junto con `COLEGAS_SECRET`: sin el secreto, la copia no permite entrar a nadie.

**Enlace de acceso perdido**: un admin lo ve en `/admin` → Usuarios (enlace y QR) y puede regenerarlo. Si quien lo perdió es el único admin:
```sh
COLEGAS_SECRET=$(cat ~/colegas-secret.txt) npm run admin -- reset-key <username> --url https://colegasapp.com
```
Imprime un enlace nuevo y cierra las sesiones de ese usuario.

**Administradores y cuentas** (sin secreto; añade `--local` para la D1 local):
```sh
npm run admin -- make-admin <username>     # da el rol de admin
npm run admin -- disable <username>        # desactiva y cierra sus sesiones (no si es el último admin activo)
npm run admin -- enable <username>
```

**Logs en vivo**: `npx wrangler tail --config apps/api/wrangler.jsonc`.

**Consultas manuales**: `npx wrangler d1 execute colegas-app --remote --command "SELECT id, username FROM users" --config apps/api/wrangler.jsonc`.

## 5. Límites del plan gratuito

- Workers: 100 000 peticiones/día y 10 ms de CPU por petición. Si se supera el cupo diario, la app responde error hasta medianoche UTC.
- D1: 500 MB por base de datos y 50 consultas por invocación (un `batch` cuenta como una). La API usa como máximo ~8 por petición (incluido el envío push posterior) y el cron 7.
- Subpeticiones: 50 `fetch` por invocación. El envío push usa como máximo 40 por invocación; lo que no cabe lo envía el cron siguiente (5 min).
- Cron Triggers: 5 por cuenta en el plan gratuito; Colegas usa 1.
- Imágenes: WebP de 256 px, máx. 100 KB. Las de producto en D1; los avatares en R2 (los antiguos de D1 los mueve el cron, 10 por ejecución).
- R2 (`FILES`): 10 GB, 1 M escrituras y 10 M lecturas/mes, salida gratis. Avatares y tickets de botes (≤ 10 MB). No van en las copias.
- KV: 1 000 escrituras/día y 1 GB. Las copias usan unas pocas al día.
- Copias y CPU: crear o restaurar se hace en una sola invocación. Las copias no incluyen imágenes (al restaurar se conservan las actuales), que era lo que más CPU consumía. Aun así, con muchos miles de filas podría superarse el límite de 10 ms (error 1102). La restauración es atómica, así que no cambia nada si falla. En ese caso usa Time Travel, `wrangler d1 export` o el plan de pago (30 s de CPU).

Estado de uso: panel de Cloudflare → Workers & Pages → `colegas-app` → Metrics, y D1 → `colegas-app`.

## 6. Desarrollo local

```sh
cp apps/api/.dev.vars.example apps/api/.dev.vars
sed -i "s/^COLEGAS_SECRET=.*/COLEGAS_SECRET=$(openssl rand -hex 32)/" apps/api/.dev.vars
npm run dev                                        # migraciones locales + wrangler :8787 + astro :4321
```

La D1 local vive en `apps/api/.wrangler/`; bórrala para empezar de cero.

Probar el cron en local: `npx wrangler dev --test-scheduled --config apps/api/wrangler.jsonc` y `curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"`.
