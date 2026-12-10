# Cartiños

Gastos recurrentes compartidos (Spotify, Netflix, luz…): quién paga, cuánto le debe cada uno y qué meses faltan.

Cloudflare Workers + D1 + KV, web estática con Astro. Documentación técnica en [docs/](docs/README.md); decisiones y reglas en [PLAN.md](PLAN.md).

## Desarrollo local

Requiere Node 26 (`nvm install` lee `.nvmrc`).

```sh
npm ci
cp apps/api/.dev.vars.example apps/api/.dev.vars
sed -i "s/^CARTINOS_SECRET=.*/CARTINOS_SECRET=$(openssl rand -hex 32)/" apps/api/.dev.vars
npm run vapid        # opcional: claves para avisos push; pégalas en .dev.vars
npm run dev          # D1/KV locales + API :8787 + web :4321
```

Abre http://localhost:4321. El primer usuario que se registra es el administrador (sin PIN); para que se registren otros, fija un PIN en `/admin` → Ajustes y abre el registro, o crea las cuentas desde `/admin`.

`npm run dev` arranca todo (API + D1/KV locales en :8787 y web con recarga en caliente en :4321): no hace falta `npm run build`. El build solo se usa para desplegar (`npm run deploy` ya lo hace) o para probar como en producción en un único puerto (con service worker y cabeceras de `_headers`).

| Comando | Qué hace |
|---|---|
| `npm run dev` | Todo para desarrollar: API :8787 + web :4321 con recarga en caliente |
| `npm run check` | Typecheck y tests |
| `curl http://localhost:8787/cdn-cgi/local/scheduled` | Ejecuta el cron a mano |
| `rm -rf apps/api/.wrangler` | Borra los datos locales |
| Opcional — probar como en producción: `npm run build` + `npx wrangler dev --config apps/api/wrangler.jsonc` | Todo en :8787 en un único origen, con service worker y `_headers` |

## Despliegue en Cloudflare (gratis, sin dominio)

Una sola vez:

```sh
npx wrangler login
npx wrangler d1 create cartinos                 # id → database_id en apps/api/wrangler.jsonc
npx wrangler kv namespace create BACKUPS        # id → kv_namespaces en apps/api/wrangler.jsonc
openssl rand -hex 32 > ~/cartinos-secret.txt    # guárdalo fuera del repo
npx wrangler secret put CARTINOS_SECRET --config apps/api/wrangler.jsonc < ~/cartinos-secret.txt
npm run vapid                                   # opcional: push (pública en vars, privada con secret put)
npm run db:migrate:remote
npm run deploy
```

La URL (`https://cartinos.<tu-subdominio>.workers.dev`) la imprime `wrangler deploy`. **Entra y regístrate en seguida**: el primero es el admin (quien se registre antes que tú se lo quedaría). El registro viene cerrado: crea las cuentas desde `/admin`, o fija un PIN de registro en `/admin` → Ajustes y abre el registro si quieres (3 fallos de PIN seguidos lo bloquean 72 h).

## Redesplegar

```sh
git pull && npm ci && npm run check
npm run db:migrate:remote    # siempre antes del deploy (no hace nada si no hay migraciones nuevas)
                             # 0005 cierra el registro; 0006 crea el historial de precios
npm run deploy
```

Volver a la versión anterior del código: `npx wrangler rollback --config apps/api/wrangler.jsonc` (no deshace migraciones).

## Copias de seguridad

- **Desde la web** (`/admin` → Copias): crear, descargar `.json.gz`, restaurar, subir un archivo y restaurarlo, y borrar. Hay una copia automática cada día a las 03:00 (se guardan 14). Antes de restaurar se guarda sola una copia del estado actual. Después todos vuelven a entrar con su enlace.
- **Desde la terminal** (copia completa, sin límites):
  ```sh
  npx wrangler d1 export cartinos --remote --output cartinos-$(date +%F).sql --config apps/api/wrangler.jsonc
  ```
- **Vuelta atrás de emergencia** (D1 Time Travel, hasta 7 días):
  ```sh
  npx wrangler d1 time-travel restore cartinos --timestamp=2026-12-09T10:00:00Z --config apps/api/wrangler.jsonc
  ```

El cron también purga cada hora las sesiones sin uso en 180 días y los avisos antiguos (leídos de más de 180 días, o más de 500 por usuario).

Guarda `CARTINOS_SECRET` (y la clave privada VAPID) junto a las copias. Sin el secreto, los enlaces de acceso de una copia no sirven.

Las copias de la web no incluyen imágenes (avatares y fotos de producto), para no superar los 10 ms de CPU por petición del plan gratuito. Al restaurar se conservan las imágenes actuales. `wrangler d1 export` sí lo incluye todo.

## Administración por terminal

```sh
export CARTINOS_SECRET=$(cat ~/cartinos-secret.txt)
npm run admin -- reset-key <usuario> --url https://cartinos.<sub>.workers.dev   # nuevo enlace
npm run admin -- make-admin <usuario>
npm run admin -- disable|enable <usuario>
```

Añade `--local` para actuar sobre la base de datos de desarrollo. Todo esto también se puede hacer desde `/admin`.

Más detalle de operación en [docs/cloudflare.md](docs/cloudflare.md).
