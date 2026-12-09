# Cartiños

Gastos recurrentes compartidos entre usuarios. Diseño y decisiones en [PLAN.md](PLAN.md).

Cloudflare Workers (API en `apps/api`) + D1 + Workers Static Assets (build de `apps/web`).

## Desarrollo

```sh
npm ci
cp apps/api/.dev.vars.example apps/api/.dev.vars   # CARTINOS_SECRET=$(openssl rand -hex 32)
npm run dev      # migraciones D1 locales + wrangler dev :8787 + astro dev :4321
npm run check    # typecheck + tests
```

## Despliegue (gratis en `*.workers.dev`)

```sh
npx wrangler login
npx wrangler d1 create cartinos          # copia el database_id en apps/api/wrangler.jsonc
npm run db:migrate:remote
openssl rand -hex 32 | npx wrangler secret put CARTINOS_SECRET --config apps/api/wrangler.jsonc
npm run deploy
```

Guarda `CARTINOS_SECRET` en lugar seguro: sin él, los enlaces de acceso dejan de funcionar.
Copia de seguridad: `npx wrangler d1 export cartinos --remote --output backup.sql --config apps/api/wrangler.jsonc` (D1 además tiene Time Travel: 7 días en el plan gratuito).

Enlace perdido: `CARTINOS_SECRET=… npm run admin -- reset-key <username> --url https://cartinos.<sub>.workers.dev` (`--local` para la BD de desarrollo).
