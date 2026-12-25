# Reglas de dominio

El código y el resto de documentos las citan como «regla N»: los números no se reutilizan. El cálculo puro está en `packages/shared`; los cargos, permisos y vistas, en `apps/api`.

## 1. Nombre de usuario

`username`: único, sin distinguir mayúsculas, `^[a-z0-9_.-]{3,24}$`. Es el único dato obligatorio.

## 2. Propietario

El propietario paga el producto y **nunca tiene deuda consigo mismo**: no puede tener `share` ni `charge` en su propio producto.

## 3. Suma de partes

La suma de shares **puede ser menor** que el coste. No puede superarlo: validar `Σ importe_mes ≤ monthly_cost_cents`. La parte del propietario (`coste − Σ shares`) se calcula al vuelo y se muestra solo como dato informativo ("tu parte"); no entra en saldos ni totales.

## 4. Importe mensual de una parte

`fixed → value`; `percent → round_half_up(cost * value / 10000)`.

## 5. Cargos perezosos

Antes de leer saldos, `readSync` + `syncWrites(now)` hacen `INSERT OR IGNORE` de un `charge` por share y periodo desde `start_period` hasta el último mes cuyo **día de pago** ya llegó (sin pasar `end_period` ni `archived_at`). Idempotente.

- Día de pago del producto (`billing_day`, 1–31; en meses más cortos, el último día del mes). Fechas en hora de Madrid.
- `start_period` de un producto o share nueva = mes actual si hoy ≤ día de pago; si no, el mes siguiente.

## 6. Importe congelado

El importe se congela en el `charge`. Editar coste o share solo recalcula cargos **no pagados del mes en curso**; los meses anteriores no se tocan.

## 7. Deuda

Σ (importe − pagado) de los `charges` no pagados (regla 31). Se acumula mes a mes (Andrea no paga → debe 2, 4, 6…).

## 8. Marcar pagado

Lo puede hacer el deudor o el propietario (se guarda `paid_marked_by`). Opción "pagar todo lo pendiente" por share. **Desmarcar** (con confirmación en la web): el propietario y el admin siempre; el deudor solo los pagos que marcó él mismo. El detalle muestra los últimos 12 pagos de cada share con quién los marcó.

## 9. Visibilidad

Un producto lo ven su propietario y sus participantes. Cada participante ve solo su share; el propietario ve todas. **Un participante solo ve sus propias deudas; nunca las de otros participantes. El propietario y los administradores de la suscripción (regla 36) ven lo que debe cada uno; el admin, todo.** Lo mismo en avisos y en `/me/summary`.

## 15. Día de pago

El cron (cada 5 min, desde las 08:00 de Madrid) avisa a cada participante con el cargo del mes sin pagar, p. ej. título *"Hoy se paga Netflix"* y cuerpo *"Envíale 4,00 € a xaime. Además debes 8,00 € de meses anteriores (total 12,00 €)."* (la segunda frase solo si hay deuda previa). Marca `charges.notified_at` para no repetir. El cron también genera los cargos (`readSync` + `syncWrites`). Un mes pagado por adelantado no avisa salvo que tenga diferencia por subida de precio (regla 31): entonces avisa de esa diferencia.

## 16. Avisos por cada cambio

Nunca a quien provoca el cambio. Todos quedan además en el historial (`notifications`).

- **Pagos marcados o desmarcados**, también los adelantos (regla 31) → al deudor, al propietario y a los administradores de la suscripción (salvo al que actúa). **Agrupados**: se acumulan y se envían cuando pasan 10 min sin más cambios del mismo actor hacia el mismo destinatario (o, como mucho, 30 min después del primer evento del grupo aunque siga habiendo cambios), en un solo aviso con el nº de pagos y el total (p. ej. *"andrea ha marcado 3 pagos"* — *"Total 12,00 €: Netflix (noviembre y diciembre 2026), Disney+ (diciembre 2026)."*). Marcar y desmarcar el mismo cargo dentro de la ventana se anulan. Cron cada 5 min.
- Te invitan a un producto, calendario o bote (`invitation`); aceptan o rechazan tu invitación (`invitation_accepted`, `invitation_rejected`); en un producto, la aceptación llega también a su propietario y administradores.
- Cambia tu parte o el precio (`price_changed`, solo si cambia tu parte, con el mes y la nueva parte), te quitan, se archiva o se desarchiva, se dan de alta meses atrasados o se corrige un cargo tuyo → al participante afectado.
- Cambia el nombre o el día de pago (`product_changed`), se borra (`product_deleted`) o te nombran o retiran como administrador (`product_admin`) → a los afectados.
- Actividad en botes y calendarios → regla 42.
- Cambia tu VPN (`.conf`, notas o enlaces) → a ti (regla 29). Aviso libre del admin → a quien elija (regla 30).

## 17. Envío de push

Solo se envía a servicios push permitidos (FCM, Mozilla, Apple, Windows; https:443, sin IP literal): en el alta, 400 `invalid_endpoint`. Si el servicio push responde 404/410, se borra esa suscripción; un 3xx (no se siguen redirecciones) o un error local (p. ej. al cifrar) no la borran. Tiempo máximo por envío: 10 s. Un endpoint que ya es de otro usuario solo cambia de dueño si coinciden sus claves (si no, 409 `subscription_conflict`).

- **Diagnóstico**: cada envío deja en el log `push {notifications, sent, gone, failed, retry, fetches}` (y un aviso si faltan las claves VAPID). `/admin` muestra por usuario el chip "Push · N" o "Sen push" (`AdminUser.pushDevices`). Si al abrir Perfil el servidor rechaza (4xx) la suscripción guardada en el navegador, se da de baja, el interruptor se desactiva y se explica por qué.
- **Retención de avisos**: como mucho 500 por usuario (los más recientes); los leídos de más de 180 días se purgan (cron, una vez por hora).
- **Oferta al entrar** (inicio): si el dispositivo admite push, no tiene suscripción y no los bloqueó, un modal ofrece activarlos; «Agora non» no vuelve a preguntar en ese dispositivo en 30 días. En iOS el push solo funciona con la app instalada: ahí solo se ofrece dentro de ella, y el perfil explica cómo instalarla.

## 18. Administradores de la app

Usuarios con `is_admin`. El **primer usuario registrado** es admin; más admins desde el panel o con `npm run admin -- make-admin <username>`. Siempre debe quedar al menos un admin activo, y un admin no puede desactivarse ni quitarse el rol a sí mismo.

## 19. Alcance del admin

El admin **controla todo**: pasa los permisos de productos, cargos, botes y calendarios como si fuera propietario o administrador (salvo la VPN, regla 36). En las quedadas corrige también las marcas y votos de otro miembro (`userId` en la petición). Los avisos de esos cambios llegan a los afectados como siempre (el actor es el admin).

## 20. Gestión de usuarios

Crear (con su email, que recibe un correo de bienvenida), reenviar ese correo (botón en la lista, con confirmación; en el idioma del destinatario si se conoce; no a desactivados ni sin email), corregir el email (cierra sus sesiones y borra sus passkeys), renombrar, quitar foto, dar o quitar admin y **desactivar/reactivar**: desactivar impide entrar, cierra sesiones, **borra sus suscripciones push** y los quita del buscador; su historial de cargos se conserva. **Ficha** (`/usuario?id=`, `GET /admin/users/:id`): reúne lo de una persona y permite además cambiar `hidden` (regla 35), cerrar sesiones, borrar passkeys, dispositivos push y avisos, cancelar invitaciones y pagar, desmarcar o corregir sus cargos. No puede aceptar invitaciones en su nombre.

## 21. Registro y máximo de usuarios

Ajustes **registro abierto** (abierto por defecto) y **máximo de usuarios** (64 por defecto; cuentan las cuentas no eliminadas, también las desactivadas). Cerrado (403 `registration_closed`) o completo (403 `users_full`): solo el admin crea cuentas. Con la BD vacía siempre está abierto y el primero en registrarse es el admin.

## 22. Copias de seguridad

Gestionadas desde `/admin`: crear ahora, listar, descargar (`.json.gz`), restaurar (con confirmación escribiendo RESTAURAR), subir un `.json.gz` y restaurarlo, y borrar. Se guardan en **Workers KV** (binding `BACKUPS`, gratis y sin tarjeta). Automática diaria a las 03:00 de Madrid desde el cron; se conservan 14 automáticas, 5 `pre-restore` y hasta 30 manuales, ninguna de más de 30 días. Restaurar crea antes una copia `pre-restore`, reemplaza todas las tablas en un único `batch` (salvo `sessions` y las colas y códigos efímeros, que se vacían) y cierra todas las sesiones. El **email y las passkeys actuales mandan sobre los de la copia**. Solo se restauran copias de un esquema compatible ([detalle](datos.md#copias-antiguas)) y de como mucho **8 M caracteres** descomprimidas (20 MB comprimidas). Las copias **no incluyen imágenes** (avatar y producto) por el límite de CPU; al restaurar se conservan las imágenes actuales de los usuarios y productos que sigan existiendo. D1 Time Travel (7 días) queda como red de seguridad por CLI.

## 23. Meses anteriores y correcciones

El propietario y el admin pueden dar de alta cargos sin pagar de meses pasados (rango `from`–`to`, ≤ 36 meses, `to` ≤ mes en curso, `from` como mucho 10 años atrás, importe > 0; los meses que ya existen se omiten) y corregir el importe de un cargo no pagado (0 = condonado). Cada acción genera un único aviso al deudor (`charges_added` con nº de meses y total; `charge_changed`). La sincronización perezosa no rellena huecos hacia atrás, así que estos cargos no interfieren con la regla 5. Los cargos dados de alta o corregidos quedan marcados (`adjusted_at`): editar el producto o su precio no los recalcula (regla 6), y los atrasados no generan aviso de día de pago.

- **Condonado** (importe 0, sin pagar): no es deuda, no sale entre los pendientes (`unpaid`) ni cuenta en "desde cuándo no paga" (regla 28); sale entre los liquidados (`paid`) con `paidAt` null y sin poder desmarcarse. Sigue sin pagar, así que se puede revertir con otro importe. "Pagar todo" no lo marca.
- En un archivado no se dan de alta meses ni se corrigen importes (409 `archived`); pagar y desmarcar sí.

## 24. Archivados

Se pueden **desarchivar** (vuelven a cobrar desde `firstPeriod(hoy)`, sin cobrar los meses archivados; aviso `product_unarchived` a los participantes) y **borrar definitivamente** (`POST /products/:id/purge`) solo si no queda deuda pendiente (cargos con importe > pagado) ni saldo a devolver (regla 31), confirmando con el nombre exacto del producto. Propietario y admin. Editar un archivado sigue sin estar permitido.

- Desarchivar no cobra el hueco: el `start_period` de las shares activas pasa a `firstPeriod(hoy)` (la sincronización solo rellena desde ahí) y los meses archivados se guardan en `product_pauses` para que el resumen (regla 26) no los cuente como coste del propietario.
- Borrar elimina el producto con sus shares, cargos, tramos de precio, pausas y eventos de pagos (cascada) y los avisos que apuntan a él.

## 25. Historial de precios

El precio de un producto se guarda por tramos (`product_prices`: producto, mes desde, precio). Cambiar el precio en el formulario pide **desde qué mes** rige (el mes en curso, es decir, el del último día de pago ya llegado, o uno futuro; por defecto el próximo día de pago pendiente: el mes siguiente al último día de pago llegado). El precio nuevo rige desde ese mes y **sustituye** los tramos programados posteriores; los tramos iguales consecutivos se fusionan. Sin `priceFrom` y con el precio vigente no se toca el historial. `products.monthly_cost_cents` queda como caché del último tramo; el "precio vigente" de las vistas es el del mes del último día de pago. Cada cargo usa el precio vigente en **su** mes. Los cargos ya generados no cambian nunca, salvo el no pagado del mes en curso si el cambio rige desde ese mes (regla 6). Las partes en % siguen al precio. Las fijas no cambian, pero se valida que Σ partes ≤ precio en el tramo vigente y en los futuros. Aviso `price_changed` a los participantes con su nueva parte y el mes. El detalle muestra el historial, con el tramo futuro programado si lo hay, y se puede cancelar un cambio futuro volviendo a guardar el precio anterior desde ese mes.

## 26. Resumen personal

`/resumen`, enlace en la top app bar o el perfil. Por cada servicio propio o en el que participo (también archivados y pasados), cuánto he pagado en total, cuánto debo, mi % del precio vigente y el peso de ese servicio en mi gasto total; como propietario, lo que me ha costado a mí (precio de cada mes − partes de los demás, con el historial de precios) y lo que me deben. Totales abajo. Una sola petición `GET /me/summary` con consultas agregadas.

- Meses del propietario: desde el inicio hasta el último día de pago (o el mes anterior al archivado), sin las pausas de un desarchivado, más los meses con cargos. "Partes de los demás" = sus cargos de ese mes, pagados o no (lo no pagado es lo que le deben; un condonado lo paga él).
- Participante: pagado = Σ cargos pagados; meses y "desde" = sus cargos con importe > 0. El % actual es 0 si ya no participa o el producto está archivado.
- Peso = pagado del servicio / Σ pagado del usuario (0 si el total es 0).

## 27. Cuentas

Registro abierto a cualquiera que verifique un email; cada usuario solo gestiona lo suyo. Se entra con un email que lleva **código de 6 cifras y enlace** (10 min, un solo uso, 5 intentos; el enlace abre `/acceso` y siempre pide confirmar) o con **passkey**. Sin contraseñas ni PIN. Envío con Resend (gratis, 100 al día): como mucho 90 códigos al día (60 para emails sin cuenta), 20 por IP y 5 por email y hora. Si alguien pierde su email, se lo cambia un admin o `npm run admin -- set-email`.

## 28. Desde cuándo no paga

Para cada participante con deuda se muestra el mes del cargo pendiente más antiguo y el nº de meses (p. ej. *"No paga desde marzo 2026 · 9 meses · 36,00 €"*), en la home (chips de `owedBy` y "Debes" propio) y en el detalle, donde la deuda se desglosa mes a mes, agrupada por año. Los condonados (importe 0) no cuentan. API: `ProductSummary.myDebtSince`/`myDebtMonths`, `owedBy[].since`/`months` y `ShareDetail.unpaidSince`, en la misma agregación que el saldo (`min(period)` y `count`).

## 29. VPN WireGuard

En cada suscripción, cada persona (el propietario y los participantes activos) puede tener **una** configuración de cliente WireGuard (`.conf`) que solo suben, sustituyen o eliminan los administradores de esa suscripción (regla 36), desde su detalle; en una archivada, 409. Se valida (texto UTF-8 ≤ 8 KB sin bytes nulos, CRLF → LF; una sección `[Interface]` con `PrivateKey` —base64 de 32 bytes— y `Address`, y al menos un `[Peer]`, cada uno con `PublicKey` —base64 de 32 bytes— y `Endpoint` `host:puerto`; nombre de archivo `[A-Za-z0-9._-]`, `*.conf`, ≤ 64, si no `colegas.conf`; 400 `invalid_vpn_config` diciendo qué falta) y se guarda **cifrada** (AES-256-GCM con subclave HKDF propia `colegas/vpn/enc`; migración 0015, tabla `product_vpns`); al subirla y en el detalle se avisa de que el administrador de la app tiene la clave y podría descifrarla. Cada uno ve la suya en el detalle (`/product?id=…#vpn`): nombre y fecha, botón de descarga del `.conf` y un **QR generado en el navegador** a partir del contenido (nivel L, ≥ 3 px por módulo a 360 px), oculto hasta pulsar "Mostrar QR", con aviso de que contiene su clave privada; se borra del DOM al ocultarlo o al salir. Respuestas con `Cache-Control: no-store`. Va en las copias de seguridad, cifrada (solo sirve con el mismo `COLEGAS_SECRET`); las anteriores a 0015 se restauran sin ella. Nadie puede descargar la de otro (no hay ruta). Quien deja de participar la pierde.

- **Notas y enlaces**: los administradores editan además, para cada persona, unas **notas** (texto plano ≤ 2000 caracteres; se muestran como texto, nunca como HTML) y hasta **10 enlaces** `{label 1–60, url}` (solo `https://` válida con `URL`, sin credenciales; se abren con `target="_blank" rel="noopener noreferrer"`). Pueden existir sin `.conf`, van cifrados igual (mismo blob JSON en `product_vpns.extras_enc`) y se editan con `PATCH`, independiente del `.conf`. Eliminar el `.conf` no borra notas ni enlaces.
- **Avisos** (push + historial, url `/product?id=…#vpn`, nunca al actor), uno por guardado y con texto concreto: subir o sustituir el `.conf` → `vpn_updated` "Actualizouse a túa VPN de Netflix"; cambiar notas o enlaces → `vpn_updated` "Cambiaron as notas e ligazóns da túa VPN de Netflix" (o solo "as notas"/"as ligazóns"; un guardado sin cambios no avisa); eliminar el `.conf` → `vpn_removed` "Eliminouse a túa VPN de Netflix".

## 30. Avisos del admin

Un admin puede enviar un aviso de texto libre (título 1–120 y texto 1–400 caracteres, texto plano, con el recorte habitual) a un usuario (botón "Enviar aviso" en su ficha) o a todos ("Aviso a todos" en `/admin` → Usuarios, con confirmación). Kind `admin_message`, url `/notificaciones`; en el historial se ve con icono propio y "De: administración". No se envía a usuarios desactivados. Con `'all'` tampoco al admin que lo envía; en una lista explícita, sí si se elige a sí mismo (sirve para probar cómo llega). Un único `INSERT … SELECT` (lista vía `json_each`); el push sale con el mecanismo normal (presupuesto de 40 envíos por invocación tras responder; el resto lo reparte el cron).

## 31. Pagos por adelantado y saldo a favor

Desde el detalle ("Pagar por adiantado", con vista previa) el deudor, el propietario o el admin registran un pago **por meses** (1, 3, 6, 12 o "ata…": meses futuros completos desde el primero sin pagar) o **por importe** (cubre la deuda más antigua con cargos completos, después meses futuros completos y el resto queda **a favor**). Como mucho 24 meses después del mes en curso; share activa y producto sin archivar (409). Se guarda quién; desmarcar sigue la regla 8. Cada cargo guarda lo debido (`amount_cents`) y lo **pagado** (`paid_cents`, con `from_credit_cents` = parte del saldo); saldo a favor = `shares.credit_cents` − Σ `from_credit_cents`. No hay cargos futuros sin pagar: desmarcar un mes futuro lo borra (lo que puso el saldo vuelve a él) y la sincronización, que no pisa los pagados, rellena el hueco al vencer.

- **Cambio de precio o de parte** con meses adelantados: se recalcula su importe (salvo `adjusted_at`) conservando lo pagado. Si sube, la diferencia se ve en el mes como "pendente de axuste" y no es deuda hasta su día de pago, cuando la sincronización lo deja pendiente (saldo, totales, regla 28, resumen y aviso de día de pago). Si baja, el exceso pasa al saldo. Cancelar un cambio programado deshace las diferencias y el saldo cubre lo que falte: vuelve a cuadrar. `price_changed`/`share_changed` dicen la diferencia o el saldo resultante.
- **Saldo a favor**: la sincronización lo aplica siempre a lo pendiente más antiguo (cargos nuevos y diferencias), aunque sea en parte; un cargo así cubierto queda pagado sin marcador y no se desmarca. Se ve como "A favor" en la home, el detalle y el resumen (el propietario, el de cada participante; regla 9 intacta). Son las únicas cantidades parciales de la app.
- **Archivar o quitar a un participante**: sus meses adelantados se borran y lo pagado pasa a su saldo, que cubre primero su deuda; el resto queda **"a devolver"** (visible al propietario y al deudor, que sigue viendo el producto). El propietario o el admin lo marcan como devuelto (`POST /shares/:id/refund`, aviso `credit_refunded`); purge exige que no quede nada a devolver (409 `has_refund`). Al desarchivar o reactivar, el saldo vuelve a ser "a favor" y paga los cargos nuevos; los meses archivados siguen sin cobrarse.
- Cada operación es un único `db.batch()` (los 24 meses en un `INSERT … SELECT FROM json_each`); el resto a favor se calcula dentro de la transacción y los meses se insertan sin `OR IGNORE` (409 `conflict` si otro los pagó entre medias). Los adelantos entran en los avisos agrupados de la regla 16 con meses, total y resto a favor.

## 32. Quedadas

En `/quedadas`, abre el primero; tarjetas para cambiar, con la próxima quedada y los miembros, y + para crear. Calendarios compartidos entre usuarios existentes, que entran por invitación (regla 35). Quien crea uno es admin; los admins (≥ 1 siempre, 409 `last_admin`) invitan/quitan personas, nombran admins, renombran, borran el calendario y cualquier propuesta. Cada miembro marca sus días como libre u ocupado (sin fila = indiferente), solo desde hoy y hasta 2 años. Vista por defecto: días que nadie marcó ocupado (más fuerte si todos libre); filtro por personas: los de una persona, o los libres para todas las elegidas. Cualquier miembro propone una quedada en un día (vota Sí automáticamente) y los demás votan Sí/No; la borra quien la propuso o un admin. Proponer avisa al momento (`meetup_proposed`); el resto, regla 42. Quitar a alguien borra sus marcas y votos; si sale el último, se borra el calendario. Semana de luns a domingo, grilla propia sin librerías. Navegación Subscricións/Quedadas en la barra superior (≥ 720 px) o en un cajón lateral. El admin de la app abre cualquiera (regla 19), aunque en su lista solo ve los suyos.

## 33. Botes

En `/botes`, misma navegación que Quedadas, con tu saldo en cada tarjeta. Gastos compartidos entre usuarios existentes, que entran por invitación (regla 35). Quien crea uno es admin (≥ 1 siempre); los admins gestionan personas, nombre, visibilidad y borrado. Al crear se elige **privado** (cada uno solo ve los gastos en los que paga, participa o que creó, su saldo y sus transferencias; quien solo participa ve su parte) o **público** (todo); cambiarla avisa a todos (`pot_visibility`). El **admin de la app** es admin de todos los botes y lo ve todo.

- **Gasto**: concepto, importe total, fecha, quién pagó y reparto **a partes iguales** (todos o los elegidos; los céntimos sobrantes, de uno en uno por id) o **cada uno lo suyo** (importes que suman el total). 1:1 = un único beneficiario. Lo editan o borran quien lo creó, quien pagó o un admin. Avisos: regla 42.
- **Por productos**: cada miembro elige lo suyo (regla 43).
- **Ticket** (opcional, en el propio gasto): PDF, JPEG o PNG (por los bytes de cabecera, ≤ 10 MB; las imágenes grandes se reducen a JPEG en el navegador) en R2 (`tickets/<id>`). Lo ve quien ve el gasto; los PDF se descargan.
- **Saldos y liquidación**: neto = pagado − consumido. Transferencias mínimas: exacto (máximo nº de subgrupos que suman 0, DP sobre subconjuntos) hasta 14 saldos no nulos; por encima, voraz. **Marcar pagado** lo hace el que paga, el que cobra o un admin: crea un movimiento `transfer`, que se puede borrar.
- **Deudas de subscripción**: el propietario trae al bote cargos vencidos sin pagar de sus productos cuyo deudor es miembro. Cada uno es un gasto 1:1 ligado al cargo (`charge_id`), que queda pagado en Subscricións y no se puede desmarcar allí (409 `held`); borrar el gasto o el bote lo devuelve a pendiente.
- Nadie sale (ni es quitado) con saldo ≠ 0 (409 `has_balance`). Si sale el último, se borra el bote.

## 34. Eliminar la cuenta

Desde el perfil, confirmando el nombre de usuario: inmediato y sin vuelta atrás. Se borran email, nombre, foto, passkeys, sesiones, avisos, invitaciones, VPN y su sitio en calendarios y botes (los que quedan vacíos desaparecen; si era el único admin, hereda el miembro más antiguo). Sus productos se archivan y sus partes en otros terminan, con aviso a los afectados. La fila queda como «Usuario eliminado N» para conservar los cargos y gastos de los demás, y no sale en `/admin`. El último admin no puede (409 `last_admin`). Restaurar una copia anterior vuelve a aplicar el borrado, también en una base de datos nueva: KV guarda 30 días el id y la fecha de alta de cada cuenta eliminada.

## 35. Invitaciones y privacidad

Nadie entra en un producto, calendario o bote sin aceptar (tampoco si invita el admin). Invitar exige el username exacto: `GET /users?q=` solo devuelve coincidencias completas y las rutas no aceptan ids sin nombre, para que no se pueda recorrer la lista de usuarios. El invitado acepta o rechaza en `/notificaciones`; quien gestiona ve las pendientes y puede cancelarlas. Aceptar, rechazar o cancelar borra la invitación.

- **Producto**: hasta aceptar no lo ve ni genera cargos y su parte la asume el propietario, pero cuenta para Σ partes ≤ precio. Al aceptar paga desde `firstPeriod(hoy)`; si ya había participado, no se cobran los meses de fuera. Si cambia su importe se sustituye por una invitación nueva (se acepta lo que se vio). Archivar las borra.
- **No recibir invitaciones** (`users.hidden`, Perfil → Privacidad): no sale en las búsquedas ni se le puede invitar, tampoco el admin; mismo error que si no existiera (400 `unknown_user`). No afecta a lo que ya participa ni a las invitaciones ya recibidas. El panel de administración lo sigue viendo.

## 36. Administradores de la suscripción

Quien la crea lo es siempre; cualquier administrador nombra o quita a otros entre los participantes activos. Tienen los permisos del propietario (editar, archivar, borrar, cargos, ver lo que debe cada uno; donde otra regla dice "propietario" en permisos, incluye a estos), pero la deuda sigue siendo con el propietario y en su lista ven solo lo suyo. Quien deja de participar deja de serlo. El admin de la app conserva la regla 19 y puede nombrar, pero no pone la VPN.

## 37. Condiciones de uso, denuncias y bloqueos

Condiciones en `/condicions`: se aceptan al registrarse (`TERMS_VERSION`; subirla obliga a todos a aceptarlas otra vez, igual que en las cuentas creadas por el admin). Sin aceptarlas se puede leer, salir y eliminar la cuenta; el resto de escrituras da 403 `terms_required`.

- **Denunciar**: personas y contenido ajeno (productos, calendarios, quedadas, botes y gastos) que uno puede ver; lo que no ve da 404. Una denuncia abierta por persona y contenido, 20 al día. Llega a los admins de la app (`/admin#denuncias`), que la descartan, retiran el contenido (cambia el texto por "Contido retirado" y borra imagen o ticket, sin tocar importes ni votos) o la dan por resuelta con otras medidas. Quien denuncia recibe el resultado; a la otra persona nunca se le dice quién fue. Las revisadas se borran a los 180 días.
- **Bloquear**: ninguno de los dos encuentra ni invita al otro, y se borran las invitaciones pendientes entre ellos. No se avisa. Lo que ya comparten sigue igual, salvo que no llega aviso de lo que haga la persona bloqueada en los calendarios.

## 38. Idiomas

Gallego, español e inglés. Manda el elegido en el perfil (`users.locale`); si es automático, el primero de los tres que tenga el dispositivo, e inglés si no tiene ninguno. Los avisos, el push y los emails van en el idioma de quien los recibe: el elegido o, si no, el último visto en su dispositivo (`users.locale_seen`). Los avisos se guardan ya traducidos: cambiar de idioma no cambia los antiguos. No se traduce lo que escriben las personas, incluidos los avisos del administrador.

## 39. Almacenamiento

Cada usuario puede ocupar **128 MB** entre su foto, las imágenes de los productos que creó y los tickets que subió, aunque el gasto sea de otro o ya no esté en el bote. Lo que no cabe da 413 `storage_full`. Entre todos, como mucho **9 GB** (margen sobre los 10 GB gratis de R2): 413 `app_storage_full`. Al llegar al 90 % del total, o del máximo de usuarios (regla 21), el cron avisa a los administradores (`limit_near`), una vez hasta que baje del 80 % o cambie el límite. El admin cambia ambos (`DEFAULT_LIMITS` en `packages/shared` son los valores por defecto). El uso se ve en `/perfil` y en la ficha del admin.

## 40. Correo a los administradores

El cron envía a cada admin activo con email cuántas denuncias, cuentas eliminadas y registros nuevos hay desde el último correo, sin datos personales y con un enlace al panel. No cuentan las cuentas que crea un admin. Para no gastar el cupo de los códigos (regla 27) se agrupan: como mucho uno cada 3 h × número de admins. Si falla, se reintenta pasado ese tiempo.

## 41. Uso de la app

Se registra qué hace cada usuario y cuándo: pantallas que abre, acciones que empieza, acaba, deshace o le fallan (con el código del error), fallos del navegador, y si entra desde el APK, la web instalada o el navegador. Nunca textos, importes, ids ni a quién busca. Sin terceros y sin guardar nada en el dispositivo.

- Lo ve solo el admin: `/admin#uso` (personas activas, embudos, retención por semana de alta, acciones, lo que nadie usa, fallos) y la ficha de cada usuario (todo, en orden). Las páginas del panel no cuentan.
- El detalle dura **un año** (`USAGE_RETENTION_DAYS`); los totales por día sin usuario, siempre. Ninguno va en las copias; al restaurar una, el detalle se vacía y los totales se quedan.
- Cada uno puede apagarlo en su perfil (`users.usage_off`), y entonces se borra lo suyo, igual que al eliminar la cuenta. Los totales no bajan.

## 42. Avisos de actividad

Cada acción en un grupo avisa a los demás miembros que pueden verla.

- **Agrupados**: cada cambio inserta un evento en `activity_events` en su mismo batch. El cron junta los de una misma persona en un mismo bote o calendario cuando lleva 10 min sin más cambios (o 30 min desde el primero): *"andrea marcou 10 días libres e 2 ocupados no calendario «Festa»"*. Lo que se deshace dentro de la ventana no avisa.
- **Calendarios**: días marcados (`calendar_marks`), votos (`meetup_vote`) y nombre, administradores, altas y bajas y quedadas borradas (`calendar_changed`).
- **Botes**: gastos (`pot_expense`), deudas marcadas o desmarcadas (`pot_settled`, `pot_unsettled`) y nombre, administradores, altas y bajas (`pot_changed`). En uno privado, los gastos y pagos solo llegan a quien participa en ellos (regla 33).
- **Al momento**: quedada propuesta, invitaciones, cambio de visibilidad de un bote, quitar a alguien y borrar un bote o calendario.
- **Configurar notificaciones** (`/perfil/avisos`, y el admin en la ficha): cada uno desactiva los tipos que no quiere (`TOPICS` de cada módulo; `notification_mutes`). Los desactivados quedan en el historial ya leídos y sin push. Los del admin, denuncias y límites no se pueden desactivar.

## 43. Tickets por productos

Un gasto puede llevar una lista de productos que suman el total (`pot_items`), y cada miembro del bote elige los suyos (`pot_item_claims`); uno elegido por varios se divide entre ellos (céntimos sobrantes, por id). Lo que nadie elige cuenta en la parte de quien pagó, así los saldos siempre cuadran. `pot_splits` se recalcula en el mismo batch de cada cambio.

- Lo ven todos los miembros, también en un bote privado (si no, nadie podría elegir), con quién eligió cada cosa; los pagos siguen siendo privados. Cada uno elige solo lo suyo y puede cambiarlo.
- Al elegir: **pago luego** (queda en su saldo) o **ya lo pagué** (crea además un `transfer` a quien pagó por lo que le falte de su parte, ligado con `settles_id`). Si después cambia el reparto, la diferencia queda en el saldo. Borrar el gasto conserva los pagos.
- **Lectura con IA**: el navegador reduce la foto (JPEG, lado ≤ 2000 px) y el Worker la pasa a Gemma 4 en Workers AI. No se guarda nada: el usuario revisa productos, precios y total, y al guardar valen las reglas de siempre. Solo fotos, no PDF.
- **Límites** (ajustables en `/admin`, por día UTC como la cuota de Cloudflare; 0 = desactivado): 5 lecturas por usuario y 100 en total. Al llegar al total, o si Cloudflare dice que no queda cuota (se recuerda hasta el día siguiente), se avisa de que está desactivada temporalmente por los límites de uso; el gasto se puede escribir a mano. Los fallos de Cloudflare no cuentan.

## 44. Novedades de cada versión

El admin anuncia la última release publicada en GitHub (también las «pre-release») desde `/admin` → Usuarios → «Anunciar versión», con vista previa. El texto solo se cambia en GitHub. No es automático: primero se despliega.

- Al anunciar, el Worker vuelve a leer GitHub, comprueba que es lo que se revisó (si no, 409 `release_changed`) y guarda una copia en `settings` (`release`). El navegador de los usuarios nunca se conecta a GitHub.
- La consulta usa `GITHUB_TOKEN` si está configurado ([cloudflare.md](cloudflare.md#2-configuración)).
- Cada usuario la ve **una vez**, en un modal al entrar en el inicio, en cualquiera de sus dispositivos (`users.release_seen`). Solo la última anunciada, y solo si su cuenta es anterior al anuncio. En esa visita no se ofrece además activar el push (regla 17).
- Volver a anunciar la misma etiqueta actualiza el texto sin mostrarlo otra vez.
- **Idiomas**: apartados `## Galego`, `## Español` y `## English`; lo que haya antes del primero lo ven todos. Si falta el de alguien, ve el inglés o el primero que haya; sin apartados, todo el texto.
- Markdown básico (títulos, listas sin anidar, negrita, código y enlaces `https`), nunca HTML. Máximo 20 000 caracteres.

## 45. Invitar con un enlace

Quien gestiona un producto, calendario o bote puede crear un enlace (`/convite#TOKEN`, con QR) para quien no tiene cuenta o no sabe su nombre. Uno por destino, para cualquiera que lo tenga, durante **7 días**; crear otro o desactivarlo lo anula.

- Sin sesión se ve quién invita y a qué. Con sesión, abrirlo crea una invitación normal: nadie entra sin aceptar (regla 35). El navegador la recuerda 24 h mientras la persona se registra.
- **Producto**: el enlace lleva la parte (fija o en %) que pagará cada persona que entre, mientras Σ partes ≤ precio.
- 409 `link_full` si no cabe nadie más; las invitaciones sin responder ocupan sitio.
- 404 `link_invalid` si caducó, si quien lo creó ya no gestiona el destino o tiene la cuenta desactivada, o si hay un bloqueo entre ambos (regla 37). «No recibir invitaciones» no impide abrirlo: es la persona quien quiere entrar.

## Fuera de alcance

- Descartado: pagos parciales manuales (las únicas cantidades parciales salen de las diferencias por cambio de precio y del saldo a favor, regla 31), multimoneda (siempre EUR), pagos reales (Bizum, transferencias), reparto no mensual.
- Más adelante: marcar pagos automáticamente leyendo los Bizum recibidos del banco (PSD2 vía agregador, p. ej. Enable Banking). Antes, comprobar qué llega en la descripción de un Bizum de Santander.
