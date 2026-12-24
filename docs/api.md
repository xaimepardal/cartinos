# API

JSON con prefijo `/api`. Los cuerpos y respuestas están tipados, con sus errores, junto a cada ruta en `packages/shared/src/{core,subs,pots,meetups}`. Los errores son `{error: {code, message}}` y se validan a mano, sin librerías. Permisos en [seguridad.md](seguridad.md#autorización).

## Núcleo

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/auth/email/start` · `/check` · `/verify` | Envía código y enlace · de quién es el enlace, sin gastarlo · abre sesión o, sin cuenta, da un `ticket` |
| POST | `/auth/register` | Crea el usuario con ese `ticket` y abre sesión |
| POST | `/auth/passkey/options` · `/login` | Reto · abre sesión |
| POST | `/auth/logout` · `/auth/logout-others` | Cierra esta sesión · las demás |
| GET / PATCH | `/me` | Usuario actual y resumen / nombre, `hidden`, `usage` o `locale` |
| GET, POST, DELETE | `/me/account`, `/me/email/start` · `/verify`, `/me/passkeys[/options\|/:id]` | Email y passkeys propios |
| PUT / DELETE | `/me/avatar` | Sube (`image/webp`, máx. 100 KB) / quita |
| GET / PUT | `/me/notification-settings` | Tipos de aviso activados (regla 42) |
| POST | `/me/terms` · `/me/delete` | Acepta las condiciones (regla 37) · elimina la cuenta (regla 34) |
| GET | `/users?q=` · `/users/:id/avatar` | Búsqueda por nombre exacto (regla 35) · foto, con `ETag` |
| GET / POST / DELETE | `/invitations`, `/invitations/:id/accept`, `/invitations/:id` | Recibidas / aceptar / rechazar o cancelar (regla 35) |
| GET / POST / DELETE | `/invite-links?type=&id=` | Enlace para invitar: lo ve, lo crea o lo desactiva quien gestiona (regla 45) |
| POST | `/invite-links/open` | Abre un enlace, también sin sesión; con ella crea la invitación |
| GET / POST / DELETE | `/blocks[/:userId]` | Personas bloqueadas (regla 37) |
| POST | `/reports` | Denuncia (regla 37) |
| GET / POST | `/notifications?before=` · `/notifications/read` | Historial paginado / marca todas como leídas |
| GET | `/push/public-key` | Clave pública VAPID |
| POST / DELETE | `/push/subscriptions` | Alta y baja de un dispositivo (regla 17) |
| GET / POST | `/release` · `/me/release` | Novedades anunciadas · las marca como vistas (regla 44) |
| POST | `/usage` | Eventos que solo ve el navegador (regla 41) |
| GET | `/health` · `/settings/public` | Comprobación de vida · si se admiten cuentas nuevas |

## Subscripciones

| Método | Ruta | Descripción |
|---|---|---|
| GET / POST | `/products` | Lista con saldos / crea |
| GET / PATCH / DELETE | `/products/:id` | Detalle / edita / archiva |
| POST | `/products/:id/unarchive` · `/purge` | Desarchiva · borra definitivamente (regla 24) |
| GET / PUT / DELETE | `/products/:id/image` | Imagen, como el avatar |
| PATCH | `/products/:id/members/:userId` | Nombra o quita administrador (regla 36) |
| GET | `/products/:id/vpn` · `/vpn/config` | VPN propia: metadatos, notas y enlaces · el `.conf` (regla 29) |
| GET / PUT / PATCH / DELETE | `/products/:id/members/:userId/vpn` | VPN de una persona, sin el contenido (regla 29) |
| POST | `/charges/:id/pay` · `/unpay` | Marca y desmarca (regla 8) |
| PATCH | `/charges/:id` | Corrige un cargo no pagado (regla 23) |
| POST | `/shares/:id/pay-all` · `/charges` · `/advance` · `/refund` | Paga todo · meses anteriores (regla 23) · pago por adelantado · saldo devuelto (regla 31) |
| GET | `/me/summary` | Resumen personal (regla 26) |

## Botes

| Método | Ruta | Descripción |
|---|---|---|
| GET / POST | `/pots` | Lista / crea |
| GET / PATCH / DELETE | `/pots/:id` | Detalle / nombre y visibilidad / borra |
| POST / PATCH / DELETE | `/pots/:id/members[/:userId]` | Invita / nombra administrador / quita o sale |
| POST / PATCH / DELETE | `/pots/:id/expenses[/:expenseId]` | Gastos |
| GET / PUT / DELETE | `/pots/:id/expenses/:expenseId/ticket` | Archivo del ticket |
| PUT | `/pots/:id/expenses/:expenseId/claims` | Productos que elige cada uno (regla 43) |
| GET / POST | `/pots/read-ticket` · `/pots/:id/read-ticket` | Lecturas con IA que quedan / lee una foto (regla 43) |
| POST | `/pots/:id/settle` | Marca una deuda como pagada |
| GET / POST | `/pots/:id/importable` · `/import` | Cargos de subscripciones que se pueden traer / los trae |

## Quedadas

| Método | Ruta | Descripción |
|---|---|---|
| GET / POST | `/calendars` | Lista / crea |
| GET / PATCH / DELETE | `/calendars/:id` | Detalle / renombra / borra |
| POST / PATCH / DELETE | `/calendars/:id/members[/:userId]` | Invita / nombra administrador / quita o sale |
| PUT | `/calendars/:id/marks` | Marca días como libres u ocupados |
| POST / DELETE | `/calendars/:id/meetups[/:meetupId]` | Propone / borra una quedada |
| PUT | `/calendars/:id/meetups/:meetupId/vote` | Vota |

## Administración

Solo administradores de la app, con prefijo `/admin`.

| Método | Ruta | Descripción |
|---|---|---|
| GET / POST | `/users` | Lista / crea |
| GET / PATCH | `/users/:id` | Ficha / edita (regla 20) |
| POST | `/users/:id/welcome` | Reenvía el correo de bienvenida |
| GET | `/users/:id/charges` · `/notifications` | Sus cargos · sus avisos |
| GET / PUT | `/users/:id/notification-settings` | Sus tipos de aviso |
| DELETE | `/users/:id/avatar` · `/sessions` | Quita la foto · cierra sus sesiones |
| DELETE | `/users/:id/{sessions,passkeys,push,notifications}/:itemId` | Borra una sesión, passkey, dispositivo o aviso |
| GET | `/usage`, `/users/:id/usage[/events]` | Uso de la app y de una persona (regla 41) |
| POST | `/messages` | Aviso a una lista o a todos (regla 30) |
| GET / POST | `/release` | Última release de GitHub / la anuncia (regla 44) |
| GET / POST | `/reports`, `/reports/:id/resolve` | Denuncias / las resuelve |
| GET / PATCH | `/settings` | Registro abierto y límites (reglas 21, 39 y 43) |
| GET / POST / DELETE | `/backups[/:id]`, `/backups/:id/download` · `/restore`, `/backups/restore-upload` | Copias de seguridad (regla 22) |
