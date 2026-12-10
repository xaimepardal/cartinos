# Seguridad

## Modelo

- **Usuarios de confianza** (amigos, familia). Lo que se protege: que nadie ajeno entre ni lea o modifique datos, y que un usuario no vea ni toque lo que no le corresponde.
- **No hay contraseñas.** La credencial es un **enlace personal** con una clave aleatoria de 256 bits. Quien tenga el enlace entra como ese usuario. Es un "bearer token" de larga duración.
- **El admin** puede hacerlo todo. La cuenta de Cloudflare es el nivel por encima: quien la controle controla datos, secretos y copias.

## Credenciales y secretos

| Elemento | Dónde vive | Cómo se protege |
|---|---|---|
| Clave del enlace | Solo en el enlace del usuario (fragmento `#k=`) | En D1 se guardan `HMAC-SHA256` (para buscar) y `AES-256-GCM` (para poder mostrarla otra vez). Las subclaves se derivan con HKDF de `CARTINOS_SECRET`. |
| `CARTINOS_SECRET` | Secret del Worker | Nunca sale del Worker. Si se filtra junto con la BD, se pueden descifrar los enlaces. Si se pierde, ningún enlace vale. |
| Token de sesión | Cookie `cartinos_session` | `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS, 1 año. En D1 solo `SHA-256(token)`. |
| `VAPID_PRIVATE_KEY` | Secret del Worker | Firma los envíos push. Si cambia, todas las suscripciones dejan de valer. |
| Claves push del navegador (`p256dh`, `auth`) | D1 | Solo sirven para cifrar avisos hacia ese dispositivo. |

Por qué la clave va en el **fragmento** (`#k=`) y no en `?k=`: el navegador no envía el fragmento al servidor, así que no aparece en logs, proxies ni en la cabecera `Referer`. Además, `/acceso` lo borra de la barra de direcciones en cuanto canjea la clave.

## Sesiones

- Una por dispositivo. `last_seen_at` se actualiza como mucho una vez al día.
- **Cerrar sesión** borra la fila y caduca la cookie.
- **Regenerar enlace** cambia la clave y borra las demás sesiones del usuario.
- **Desactivar usuario** (admin) borra sus sesiones. Además, cualquier sesión de un usuario desactivado se rechaza al cargarla.
- **Restaurar una copia** borra todas las sesiones: todos vuelven a entrar con su enlace.

## CSRF y origen

Para POST, PUT, PATCH y DELETE:

1. Si llega `Origin`, tiene que ser igual al origen de la propia petición. Si no, **403 `bad_origin`**.
2. El `Content-Type` tiene que ser `application/json`, salvo en las rutas de imagen (`image/webp`) y en la subida de copias (`application/gzip`). Si no, **415**. Un formulario HTML de otra web no puede enviar estos tipos sin un preflight CORS, y la API no responde con cabeceras CORS.
3. La cookie es `SameSite=Lax`, así que no se envía en peticiones POST desde otros sitios.

## Autorización

| Recurso | Ver | Modificar |
|---|---|---|
| Producto | Propietario, participantes (actuales o con deuda) y admin | Propietario y admin |
| Share de otro | Solo el propietario y el admin; el participante solo ve la suya | — |
| Cargo | Deudor, propietario y admin | Marcar: deudor, propietario y admin. Desmarcar: propietario y admin |
| Grupo | Miembros y admin | Administrador del grupo y admin. Salir: cualquier miembro salvo el administrador |
| Avisos | Su destinatario | Su destinatario (marcar como leídos) |
| `/admin/*` | Admin | Admin. Siempre queda al menos un admin activo, y un admin no puede desactivarse a sí mismo |

Si no puedes ver un recurso, la respuesta es **404**, no 403, para no revelar que existe. Si lo ves pero no puedes modificarlo, **403**.

## Validación de entrada

- **Esquema compartido** (`packages/shared/validate.ts`) en cliente y servidor: usernames con `^[a-z0-9_.-]{3,24}$`, nombres con longitud acotada, importes enteros positivos con máximo, porcentajes ≤ 100 %, Σ partes ≤ coste y día de pago entre 1 y 31.
- **SQL:** siempre con sentencias preparadas y parámetros. Las listas viajan como JSON a `json_each`, nunca concatenadas.
- **Imágenes:** se comprueba la firma `RIFF…WEBP` y un tamaño máximo de 100 KB. Se sirven con su propio tipo y `ETag`, y solo a quien puede ver el recurso.
- **Cuerpos JSON:** límite de 64 KB. Copias subidas: límite propio.
- **Suscripciones push:** el endpoint tiene que ser `https`, y cada usuario tiene como máximo 10.

## Cabeceras HTTP

- **Estáticos** (`apps/web/public/_headers`):
  - CSP solo `'self'`: sin scripts ni hojas de estilo inline (Astro está configurado para no generarlos). Se permiten los atributos `style=` sueltos, y en imágenes `data:`/`blob:` para la vista previa del recorte.
  - `frame-ancestors 'none'` y `X-Frame-Options: DENY`: ninguna web puede incrustar la app.
  - Además: `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` restrictiva y `COOP same-origin`.
- **API** (`app.ts`): `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `nosniff`, `no-referrer` y `Cache-Control: no-store`, salvo las imágenes, que usan `ETag`.

## Rate limiting

`/auth/register` y `/auth/key` admiten 10 intentos por minuto e IP (`CF-Connecting-IP`). El contador vive en memoria de cada isolate, así que es una protección **best-effort**: frena abusos, no ataques distribuidos. Adivinar una clave de 256 bits por fuerza bruta no es viable de todos modos.

## Web Push

- **Contenido:** cifrado de extremo a extremo (RFC 8291, `aes128gcm`). El servicio push (Google, Mozilla, Apple) lo transporta pero no puede leerlo.
- **Identidad del servidor:** VAPID (RFC 8292, JWT ES256). Solo quien tiene la clave privada puede enviar a esas suscripciones.
- **Contenido de los avisos:** nombres de producto, usernames e importes. Ningún aviso incluye enlaces de acceso.

## Copias de seguridad

- Contienen toda la BD salvo las sesiones y las imágenes, incluidas las claves de acceso **cifradas**. Sin `CARTINOS_SECRET` no permiten entrar.
- Se guardan en KV dentro de la cuenta de Cloudflare. Un `.json.gz` descargado hay que tratarlo como dato sensible.
- Solo el admin puede crearlas, descargarlas o restaurarlas. Restaurar exige escribir RESTAURAR y antes guarda automáticamente el estado actual.

## Riesgos conocidos y mejoras posibles

| Riesgo | Estado |
|---|---|
| Un enlace filtrado da acceso hasta que se regenera | Aceptado por diseño. Se mitiga regenerándolo desde el perfil o el admin. |
| Rate limit no global | Aceptado. Si hiciera falta, usar el binding de Rate Limiting de Workers. |
| El admin ve los enlaces de todos | Por diseño (regla 20). |
| Sin registro de auditoría de acciones del admin | Pendiente. Los afectados reciben aviso de los cambios en sus productos y grupos. |
