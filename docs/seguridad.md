# Seguridad

Este documento describe lo que hace el código. El detalle de la última revisión (pruebas, hallazgos y correcciones) está en [auditoria-seguridad.md](auditoria-seguridad.md).

## Modelo

- **Usuarios de confianza** (amigos, familia). Se protege que:
  - nadie ajeno entre ni lea o modifique datos;
  - un usuario no vea ni toque lo que no le corresponde.
- **No hay contraseñas.** La credencial es un **enlace personal** con una clave aleatoria de 256 bits. Quien tenga el enlace entra como ese usuario: es un "bearer token" de larga duración.
- **El admin** puede hacerlo todo. Por encima está la cuenta de Cloudflare: quien la controle controla datos, secretos y copias.
- **Registro cerrado por defecto** (migración `0005`). Solo el admin crea cuentas, salvo que active "registro abierto" en `/admin` → Ajustes, que exige haber fijado antes un **PIN de registro** (ver abajo).
  - Excepción: con la base de datos vacía, el primer registro se permite siempre y ese usuario es el admin (atómico: `NOT EXISTS` en el mismo `INSERT`).
  - **Riesgo residual:** entre el `wrangler deploy` y tu primer registro, quien abra antes la URL se queda el admin. Regístrate en cuanto despliegues. Si al entrar no eres admin, borra la base de datos y vuelve a empezar.

## Credenciales y secretos

| Elemento | Dónde vive | Cómo se protege |
|---|---|---|
| Clave del enlace | Solo en el enlace del usuario (fragmento `#k=`) | En D1 se guardan `HMAC-SHA256` (para buscar) y `AES-256-GCM` (para poder mostrarla otra vez). Las subclaves se derivan con HKDF de `COLEGAS_SECRET`. |
| `COLEGAS_SECRET` | Secret del Worker | Nunca sale del Worker. Si se filtra junto con la BD, se pueden descifrar los enlaces. Si se pierde, ningún enlace vale. Si falta o es incorrecto, la API responde 500 `misconfigured` con un mensaje genérico; el detalle va al log. |
| PIN de registro | Solo lo conoce quien lo fija (admin) y a quien se lo diga | En D1 solo `HMAC-SHA256` con una subclave HKDF propia (`colegas/registration-pin/mac`) de `COLEGAS_SECRET`; nunca en claro ni en respuestas. Sin el secreto, el HMAC de 4 dígitos no se puede probar offline. |
| Token de sesión | Cookie `colegas_session` | `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS, `Max-Age` de 1 año. En D1 solo `SHA-256(token)`. |
| Configuración VPN (`.conf` WireGuard, con la clave privada del cliente), notas y enlaces | D1 (`product_vpns`) y copias | `AES-256-GCM` con una subclave HKDF propia (`colegas/vpn/enc`), formato `iv \| tag \| ct`. Nunca en claro en D1, en las copias ni en logs. Ver abajo. |
| `VAPID_PRIVATE_KEY` | Secret del Worker | Firma los envíos push. Si cambia, todas las suscripciones dejan de valer. |
| Claves push del navegador (`p256dh`, `auth`) | D1 | Solo sirven para cifrar avisos hacia ese dispositivo. |

La clave va en el **fragmento** (`#k=`) y no en `?k=` porque el navegador no envía el fragmento al servidor: no aparece en logs, proxies ni en la cabecera `Referer`. `/acceso` lo **borra de la barra de direcciones antes de canjear** la clave (`history.replaceState`).

Guarda `COLEGAS_SECRET` fuera del repo (`~/colegas-secret.txt`). `.gitignore` ignora `colegas-secret.txt` y `*.secret.txt` por si acaso.

## PIN de registro (regla 27)

- Con el registro abierto, darse de alta exige el PIN de 4 dígitos. El primer usuario (BD vacía) y las cuentas que crea el admin no lo piden. Sin PIN configurado el registro no cuenta como abierto (ni siquiera si una copia antigua restaurada trae `open_registration = '1'`), y no se puede abrir (409 `pin_required`).
- **3 fallos seguidos, globales (no por IP)** → registro **bloqueado 72 h** (423 `registration_locked` con `lockedUntil`), aviso `registration_locked` (historial + push) a todos los admins activos, una sola vez por bloqueo. Un acierto pone los fallos a 0; al bloquear también, para que al caducar vuelva a haber 3 intentos. El admin ve el estado y puede desbloquear antes.
- Sin PIN en la petición (403 `pin_required`) o con un formato que no son 4 dígitos (400) no cuenta como fallo: no revela nada.
- **Atómico:** la comparación del HMAC, la comprobación del bloqueo, el alta, el contador, el bloqueo nuevo y el aviso van en un único batch con las condiciones en SQL. Dos intentos simultáneos se serializan: no hay 4.º intento aunque traiga el PIN correcto (test `registration-pin.test.ts`).
- El rate limit por IP (10/min) sigue aplicándose antes. Con 3 intentos por 72 h, adivinar 1 de 10 000 PIN lleva de media unos 14 años (5 000 intentos a 3 cada 72 h).
- El estado del bloqueo (`pin_failures`, `registration_locked_until`) no va en las copias ni se toca al restaurar; el HMAC del PIN sí va.
- **Riesgo residual:** el bloqueo global permite a cualquiera bloquear el registro 72 h fallando 3 veces (denegación de servicio del alta, no de la app). Aceptado: el admin lo desbloquea o crea la cuenta desde `/admin`.

## Sesiones

- Se crea una por cada canje de enlace o registro.
  - Canjear o registrarse con una cookie de sesión ya puesta **cierra esa sesión anterior**.
  - Si `/acceso` detecta una sesión de **otro** usuario, pide confirmación antes de canjear: "Vas a entrar como X; se cerrará la sesión de Y". Para saber quién es X usa `POST /auth/key/check`, que no abre sesión.
- **Caducan a los 180 días sin uso.** `last_seen_at` se actualiza como mucho una vez al día, y una sesión con `last_seen_at` de hace más de 180 días se rechaza. El cron borra las caducadas una vez por hora.
- **Cerrar sesión** borra la fila y caduca la cookie.
- **Regenerar enlace** cambia la clave y borra las demás sesiones del usuario.
- **Desactivar usuario** (admin o `npm run admin -- disable`) borra sus sesiones y sus suscripciones push. Además, cualquier sesión de un usuario desactivado se rechaza al cargarla.
- **Restaurar una copia** borra todas las sesiones: todos vuelven a entrar con su enlace.

## CSRF y origen

Para POST, PUT, PATCH y DELETE:

1. Con `Sec-Fetch-Site: cross-site`: **403 `bad_origin`**.
2. Si llega `Origin`, tiene que ser igual al origen de la petición; si no (incluido `null`), **403 `bad_origin`**. Sin `Origin` ni `Sec-Fetch-Site` se acepta (clientes que no son navegador).
3. `Content-Type` (salvo DELETE, que no lleva cuerpo y entre orígenes siempre exige preflight):
   - `image/webp` solo en el PUT de `/me/avatar` y `/products/:id/image`;
   - `application/gzip` solo en `/admin/backups/restore-upload`;
   - `application/json` en el resto.

   Si no coincide, **415**. Un formulario HTML de otra web no puede enviar estos tipos sin un preflight CORS, y la API no responde con cabeceras CORS.
4. La cookie es `SameSite=Lax`, así que no se envía en peticiones POST desde otros sitios.

## Autorización

| Recurso | Ver | Modificar |
|---|---|---|
| Producto | Propietario, participantes actuales y pasados, y admin | Propietario y admin |
| Share de otro | Solo el propietario y el admin; el participante solo ve la suya | — |
| Cargo | Deudor, propietario y admin | Marcar: deudor, propietario y admin. Desmarcar: propietario y admin siempre; el deudor, solo lo que marcó él (nadie, si lo pagó el saldo a favor). Corregir importe y dar de alta meses atrasados: propietario y admin |
| Adelantos y saldo a favor (regla 31) | Los de una share: su deudor, el propietario y el admin; nunca otro participante | Pagar por adelantado: deudor, propietario y admin (cualquier otro, incluido otro participante, recibe el mismo 404 que una share que no existe). Marcar el saldo como devuelto: propietario y admin (el deudor, 403) |
| Avisos | Su destinatario | Su destinatario (marcar como leídos) |
| Avatares | Cualquier usuario con sesión, salvo los de usuarios desactivados (404) | El propio usuario; quitarlo, también el admin |
| VPN (regla 29) | `.conf`: solo su usuario (`/products/:id/vpn/config`), mientras participe. Metadatos, notas y enlaces: su usuario y los administradores de la suscripción | Solo los administradores de la suscripción (el admin de la app, si no lo es, no). **Nadie puede leer el `.conf` de otro usuario**: no existe esa ruta |
| `/admin/*` | Admin | Admin. Siempre queda al menos un admin activo, y un admin no puede quitarse el rol ni desactivarse a sí mismo (409) |

- **Un participante solo ve sus propias deudas; nunca las de otros participantes. El propietario y los administradores de la suscripción (regla 36) ven lo que debe cada uno; el admin, todo.** Vale para productos, `/me/summary` (solo filas del propio usuario) y avisos (`charges_added`, `charge_changed` y `price_changed` solo van al propio deudor; nunca nombran a otros participantes). Test: `privacy.test.ts`.
- Correcciones de cargos, meses atrasados, desarchivar y borrar definitivamente: solo propietario, administradores de la suscripción y admin. El deudor recibe 403 y un tercero 404.
- Si no puedes ver un recurso, la respuesta es **404**, no 403, para no revelar que existe. Si lo ves pero no puedes modificarlo, **403**.
- En `/admin/*`, sin sesión se responde **401** y con sesión de no admin, **403 `not_admin`**.

## Validación de entrada

- **Esquema compartido** (`packages/shared/src/validate.ts`) en cliente y servidor:
  - usernames con `^[a-z0-9_.-]{3,24}$`;
  - nombres con longitud acotada;
  - importes enteros positivos con máximo;
  - porcentajes ≤ 100 % y Σ partes ≤ coste (en el tramo de precio vigente y en todos los futuros);
  - meses `AAAA-MM`; cargos atrasados: ≤ 36 meses por petición, nunca futuros y como mucho 10 años atrás;
  - PIN: exactamente 4 dígitos;
  - día de pago entre 1 y 31;
  - como mucho **50 participantes** por producto.
- **SQL:** siempre con sentencias preparadas y parámetros. Las listas viajan como JSON a `json_each`, nunca concatenadas. Lo único interpolado son constantes del código (nombres de tabla o columna). `scripts/admin.ts` solo interpola usernames validados, ids numéricos y hexadecimal.
- **Imágenes:** se comprueba la firma `RIFF…WEBP` y un máximo de 100 KB, contados sobre el cuerpo y no sobre `Content-Length`. Se sirven siempre como `image/webp`, con `nosniff`, CSP `default-src 'none'` y `ETag`.
- **Cuerpos JSON:** límite de 64 KB.
- **Copias subidas:** 20 MB comprimidas y **8 M caracteres descomprimidas** (si no, 413). Las url de los avisos tienen que ser rutas internas.
- **VPN (regla 29):** `.conf` UTF-8 ≤ 8 KB sin bytes nulos, con `[Interface]` (`PrivateKey` base64 de 32 bytes, `Address`) y ≥ 1 `[Peer]` (`PublicKey` base64 de 32 bytes, `Endpoint` host:puerto); nombre de archivo saneado (`[A-Za-z0-9._-]`, `.conf`, ≤ 64; si no, `colegas.conf`), también al servirlo en `Content-Disposition`. Notas ≤ 2000 caracteres de texto plano; enlaces ≤ 10, solo `https://` sin credenciales (se vuelven a filtrar al leer y en el navegador).
- **Avisos del admin (regla 30):** título ≤ 120 y texto ≤ 400, texto plano; destinatarios `'all'` o 1–500 ids.
- **Textos de avisos:** título ≤ 120 caracteres y cuerpo ≤ 400, recortados con "…" al guardar y otra vez al cifrar el push. La url tiene que ser una ruta interna (`/…` sin `//` ni `\`, con fragmento opcional como `/product?id=1#vpn`).

## Cabeceras HTTP

- **Estáticos** (`apps/web/public/_headers`):
  - CSP solo `'self'`: sin scripts ni hojas de estilo inline (Astro está configurado para no generarlos). Se permiten los atributos `style=` sueltos, y en imágenes `data:`/`blob:` para la vista previa del recorte.
  - `frame-ancestors 'none'` y `X-Frame-Options: DENY`: ninguna web puede incrustar la app.
  - Además: `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` restrictiva y `COOP same-origin`. `/sw.js` va con `Cache-Control: no-cache`.
- **API** (`app.ts`): `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `nosniff`, `no-referrer` y `Cache-Control: no-store`. Excepciones de caché:
  - imágenes: `private, max-age=0, must-revalidate` con `ETag`;
  - `/push/public-key`: `public, max-age=3600`.
- HSTS: no lo pone el Worker; en `colegasapp.com` se activa en Cloudflare (*SSL/TLS → Edge Certificates → HSTS*).

## Rate limiting

- `/auth/register` y `/auth/key` (con `/auth/key/check`, que comparte contador) admiten 10 intentos por minuto e IP (en el registro, además del bloqueo global del PIN) (`CF-Connecting-IP`), con un contador por ruta.
- El contador vive en memoria de cada isolate, así que es una protección **best-effort**: frena abusos, no ataques distribuidos.
- Adivinar una clave de 256 bits por fuerza bruta no es viable de todos modos.

## Web Push

- **Contenido:** cifrado de extremo a extremo (RFC 8291, `aes128gcm`). El servicio push (Google, Mozilla, Apple, Microsoft) lo transporta pero no puede leerlo.
- **Identidad del servidor:** VAPID (RFC 8292, JWT ES256). Solo quien tiene la clave privada puede enviar a esas suscripciones.
- **Endpoints permitidos:** solo `https`, puerto 443, sin credenciales en la URL, sin IP literal y con host:
  - `fcm.googleapis.com`;
  - `updates.push.services.mozilla.com` o `*.push.services.mozilla.com`;
  - `web.push.apple.com` o `*.push.apple.com`;
  - `*.notify.windows.com`.

  Se comprueba al dar de alta (400 `invalid_endpoint`) y antes de cada envío; una fila que no cumpla se borra sin hacer fetch. El fetch no sigue redirecciones (3xx = fallo) y tiene un tiempo máximo de 10 s.
- **Suscripciones:**
  - cada usuario tiene como mucho 10; al pasar de 10 se borran las más antiguas;
  - `p256dh` tiene que ser un punto válido de P-256;
  - un endpoint que ya es de otro usuario solo pasa a este si coinciden `p256dh` y `auth` (el mismo navegador con otra cuenta); si no, **409 `subscription_conflict`**.
- **Errores:**
  - 404/410 del servicio borran la suscripción;
  - 429/5xx y tiempo agotado se reintentan desde el cron;
  - un error local (por ejemplo, al cifrar) cuenta como fallo y **no** borra la suscripción;
  - una invocación que muere a medias deja avisos reclamados (`claim:…`), que se liberan pasados 15 min.
- **Usuarios desactivados:** no reciben push, aunque quede alguna fila.
- **Contenido de los avisos:** nombres de producto, usernames e importes. Ningún aviso incluye enlaces de acceso.
- **En el navegador:** el Service Worker (`notificationclick`) y `/notificaciones` solo navegan a rutas del propio origen. Rechazan `//` y `/\`, y comprueban el origen de la URL resuelta.

## Copias de seguridad

- **Contenido:**
  - toda la BD salvo `sessions`, `payment_events` (cola efímera de avisos) y las imágenes;
  - incluye las claves de acceso y las configuraciones VPN (con notas y enlaces) **cifradas**: sin `COLEGAS_SECRET` no permiten entrar ni se pueden leer.
- **Almacenamiento:** KV, dentro de la cuenta de Cloudflare. Un `.json.gz` descargado hay que tratarlo como dato sensible.
- **Permisos:** solo el admin puede crearlas, descargarlas o restaurarlas. Restaurar exige escribir RESTAURAR y antes guarda automáticamente el estado actual.
- **Restaurar un archivo subido:**
  - comprueba formato, versión y esquema (copias de `0003` a `0009`; a las anteriores a `0006` se les crea el tramo de precio inicial, las anteriores a `0008` se restauran sin VPN y en las anteriores a `0009` se ignoran los grupos retirados) y tamaño;
  - comprueba que las url de los avisos sean rutas internas;
  - no comprueba las reglas de negocio (por ejemplo, la suma de partes): **restaura solo copias de origen fiable**.
- **Copia automática diaria:** va en paralelo con el resto del cron y no depende de que este termine.

## VPN WireGuard (regla 29)

- **Cifrado en reposo:** el `.conf` y el JSON de notas y enlaces se cifran con AES-256-GCM (subclave HKDF `colegas/vpn/enc` de `COLEGAS_SECRET`, IV aleatorio). En D1 y en las copias no aparece ni el texto ni la `PrivateKey` (test `vpn.test.ts`). Sin el mismo secreto, una copia restaurada no se puede descifrar.
- **Quién ve qué:** el `.conf` solo lo lee su usuario (`GET /products/:id/vpn/config`). Los administradores de la suscripción lo suben, sustituyen o eliminan y ven metadatos (nombre, fecha, tamaño), notas y enlaces, pero **no hay ninguna ruta** que les devuelva el contenido de otro usuario. Un usuario desactivado no puede leerla (401). El contenido nunca se registra en logs ni va en avisos.
- **Respuestas:** `Cache-Control: no-store` en todas; el `.conf` va como `text/plain; charset=utf-8` con `Content-Disposition: attachment`, `nosniff` y la CSP `default-src 'none'` de la API.
- **En el navegador:** el QR se genera localmente (uqr) solo al pulsar "Mostrar QR", con el aviso de que contiene la clave privada, y se borra del DOM al ocultarlo, al pasar a segundo plano y al salir. Las notas se pintan con `textContent` y los enlaces con `target="_blank" rel="noopener noreferrer"`.
- **Riesgo residual:** un administrador puede sustituir el `.conf` por otro (por ejemplo, con otro `Endpoint`); el usuario recibe aviso de cada cambio. Quien controle la cuenta de Cloudflare (BD + secreto) puede descifrarlo, igual que los enlaces.

## Avisos del admin (regla 30)

- Solo admins (`POST /admin/messages`; 401/403 si no). Texto plano: en la web se pinta con `textContent`; en el push va cifrado (RFC 8291) como el resto de avisos y con el mismo recorte.
- No llegan a usuarios desactivados. `'all'` excluye al admin que lo envía; una lista explícita puede incluirlo.
- Un aviso a todos es una sola consulta; el push respeta el presupuesto de 40 envíos por invocación y el cron reparte el resto.

## Riesgos conocidos y mejoras posibles

| Riesgo | Estado |
|---|---|
| Un enlace filtrado da acceso hasta que se regenera | Aceptado por diseño. Se mitiga regenerándolo desde el perfil o el admin. |
| El primer registro tras desplegar se queda el admin | Aceptado. Regístrate nada más desplegar ([auditoría, H1](auditoria-seguridad.md)). |
| Con el registro abierto, cualquiera que conozca la URL puede crear cuenta, ver los usernames y añadir a otros a productos | Aceptado. Por eso viene cerrado por defecto; ábrelo solo mientras se apunta la gente. |
| Rate limit no global y sin límites por usuario en las rutas autenticadas | Aceptado. Si hiciera falta, usar el binding de Rate Limiting de Workers. |
| El admin ve los enlaces de todos | Por diseño (regla 20). |
| Sin registro de auditoría de acciones del admin | Pendiente. Los afectados reciben aviso de los cambios en sus productos. |
| Cookie sin prefijo `__Host-`; AES-GCM de la clave sin AAD ligado al usuario; la restauración no valida reglas de negocio; sin HSTS con dominio propio | Defensa en profundidad no aplicada ([auditoría, I2, I3, I8, I9](auditoria-seguridad.md)). |
