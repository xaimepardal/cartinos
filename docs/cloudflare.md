# Cloudflare: despliegue, configuración y mantenimiento

Cartiños corre en un único Worker: `/api/*` lo atiende `apps/api/src/worker.ts`; el resto lo sirve Workers Static Assets desde `apps/web/dist`. Los datos viven en D1. Todo cabe en el plan gratuito y queda en `https://cartinos.<tu-subdominio>.workers.dev`.

Toda orden de `wrangler` se ejecuta desde la raíz del repo con `--config apps/api/wrangler.jsonc` (los scripts de npm ya lo incluyen).

## 1. Primer despliegue

```sh
npm ci
npx wrangler login                                   # abre el navegador; cuenta gratuita
npx wrangler d1 create cartinos                      # copia el database_id en apps/api/wrangler.jsonc
npm run db:migrate:remote                            # crea las tablas en D1
openssl rand -hex 32 > cartinos-secret.txt           # GUÁRDALO fuera del repo
npx wrangler secret put CARTINOS_SECRET --config apps/api/wrangler.jsonc < cartinos-secret.txt
npm run vapid                                        # opcional (push): sigue las instrucciones que imprime
npm run deploy                                       # build de la web + wrangler deploy
```

La primera vez, Cloudflare pide elegir el subdominio de `workers.dev` de la cuenta. La URL final la imprime `wrangler deploy`. Abre la URL, regístrate y guarda tu enlace personal.

## 2. Configuración

| Qué | Dónde | Notas |
|---|---|---|
| `database_id` | `apps/api/wrangler.jsonc` | No es secreto; va en el repo. |
| `CARTINOS_SECRET` | `wrangler secret put` | 32 bytes (hex o base64). Cifra los enlaces de acceso. **Si se pierde o cambia, todos los enlaces dejan de valer.** |
| `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` | `vars` en `apps/api/wrangler.jsonc` | Clave pública VAPID (de `npm run vapid`) y contacto `mailto:`. Vacía = sin push: los avisos solo quedan en el historial y `GET /api/push/public-key` responde 503. |
| `VAPID_PRIVATE_KEY` | `wrangler secret put VAPID_PRIVATE_KEY` | Escalar privado del par VAPID. Si se cambia el par, cada dispositivo debe volver a activar los avisos. |
| Cron | `triggers.crons` en `apps/api/wrangler.jsonc` | Cada hora (`0 * * * *`): genera cargos, avisa del día de pago desde las 08:00 de Madrid y reintenta push pendientes (48 h). |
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

`0002_groups_notifications.sql` añade día de pago, grupos y notificaciones; marca los cargos existentes como ya avisados para que el primer cron no envíe avisos de día de pago atrasados.

Volver a una versión anterior: `npx wrangler rollback --config apps/api/wrangler.jsonc` (no deshace migraciones de D1).

## 4. Mantenimiento

**Copias de seguridad**
- D1 Time Travel guarda 7 días en el plan gratuito. Restaurar a un momento: `npx wrangler d1 time-travel restore cartinos --timestamp=<ISO8601> --config apps/api/wrangler.jsonc`.
- Copia propia (recomendado, p. ej. semanal desde tu homelab con cron):
  ```sh
  npx wrangler d1 export cartinos --remote --output backup-$(date +%F).sql --config apps/api/wrangler.jsonc
  ```
  Guárdala junto con `CARTINOS_SECRET`: sin el secreto, la copia no permite entrar a nadie.

**Enlace de acceso perdido**
```sh
CARTINOS_SECRET=$(cat cartinos-secret.txt) npm run admin -- reset-key <username> --url https://cartinos.<sub>.workers.dev
```
Imprime un enlace nuevo y cierra las sesiones de ese usuario.

**Logs en vivo**: `npx wrangler tail --config apps/api/wrangler.jsonc`.

**Consultas manuales**: `npx wrangler d1 execute cartinos --remote --command "SELECT id, username FROM users" --config apps/api/wrangler.jsonc`.

## 5. Límites del plan gratuito

- Workers: 100 000 peticiones/día y 10 ms de CPU por petición. Si se supera el cupo diario, la app responde error hasta medianoche UTC.
- D1: 500 MB por base de datos y 50 consultas por invocación (un `batch` cuenta como una). La API usa como máximo ~8 por petición (incluido el envío push posterior) y el cron 5.
- Subpeticiones: 50 `fetch` por invocación. El envío push usa como máximo 40 por invocación; lo que no cabe lo envía el cron de la hora siguiente.
- Cron Triggers: 5 por cuenta en el plan gratuito; Cartiños usa 1.
- Imágenes (avatar y producto): WebP de 256 px, máx. 100 KB, guardadas en D1. Con un uso entre amigos, el límite de 500 MB está lejos.

Estado de uso: panel de Cloudflare → Workers & Pages → `cartinos` → Metrics, y D1 → `cartinos`.

## 6. Desarrollo local

```sh
cp apps/api/.dev.vars.example apps/api/.dev.vars   # pon CARTINOS_SECRET=$(openssl rand -hex 32)
npm run dev                                        # migraciones locales + wrangler :8787 + astro :4321
```

La D1 local vive en `apps/api/.wrangler/`; bórrala para empezar de cero.

Probar el cron en local: `npx wrangler dev --test-scheduled --config apps/api/wrangler.jsonc` y `curl "http://localhost:8787/__scheduled?cron=0+*+*+*+*"`.
