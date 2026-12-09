# Cartiños

Gastos recurrentes compartidos entre usuarios. Diseño y decisiones en [PLAN.md](PLAN.md).

## Desarrollo

Requiere Node 26 (`.nvmrc`).

```sh
npm ci
export CARTINOS_SECRET=$(openssl rand -hex 32)
npm run dev      # API :3000 + web :4321
npm run check    # typecheck + tests
```

## Producción

```sh
cp .env.example .env   # DOMAIN y CARTINOS_SECRET
docker compose up -d --build
```

Haz copia de seguridad del volumen `data` **y** de `CARTINOS_SECRET`: sin el secreto, los enlaces de acceso dejan de funcionar.

Enlace perdido: `docker compose exec app node apps/api/src/admin.ts reset-key <username>`.
