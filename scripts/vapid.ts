// Genera un par de claves VAPID (P-256) para Web Push e imprime cómo configurarlo.
//   npm run vapid
import { generateVapidKeys } from '../apps/api/src/core/webpush.ts';

const { publicKey, privateKey } = await generateVapidKeys();
const config = '--config apps/api/wrangler.jsonc';
console.log(`VAPID_PUBLIC_KEY=${publicKey}
VAPID_PRIVATE_KEY=${privateKey}

Producción:
  1. apps/api/wrangler.jsonc → "vars": { "VAPID_PUBLIC_KEY": "${publicKey}" }
  2. echo '${privateKey}' | npx wrangler secret put VAPID_PRIVATE_KEY ${config}
     echo 'mailto:<tu email>' | npx wrangler secret put VAPID_SUBJECT ${config}
  3. npm run deploy

Local: copia las dos líneas de arriba en apps/api/.dev.vars.

Guarda la clave privada fuera del repo. Si cambias el par, las suscripciones existentes dejan de valer:
hay que volver a activar los avisos en cada dispositivo.`);
