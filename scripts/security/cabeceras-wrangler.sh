#!/usr/bin/env bash
# Cabeceras reales de estáticos y API con `wrangler dev` (estado en un directorio temporal, puerto 18787).
#   npm run build && bash scripts/security/cabeceras-wrangler.sh
set -u
cd "$(dirname "$0")/../.."
state=$(mktemp -d)
setsid npx wrangler dev --local --config apps/api/wrangler.jsonc --port 18787 --persist-to "$state" \
  --var COLEGAS_SECRET:"$(openssl rand -hex 32)" > "$state/wrangler.log" 2>&1 &
pid=$!
for _ in $(seq 60); do curl -s -o /dev/null http://127.0.0.1:18787/api/health && break; sleep 1; done
for p in / /no-existe /sw.js /api/health; do echo "== $p"; curl -s -D - -o /dev/null "http://127.0.0.1:18787$p"; done
kill -- "-$pid"  # todo el grupo (npx y wrangler)
