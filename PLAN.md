# Colegas — Plan de implementación

Gastos recurrentes compartidos. Un usuario crea un producto (p. ej. Disney+ 10 €/mes), asigna a otros usuarios una parte (importe fijo o %) y la app acumula cada mes lo que cada uno debe hasta que se marca como pagado.

Repo: `xaimepardal/colegas-app`.

## Restricciones

- HTML + CSS + TypeScript puro. Sin frameworks de UI ni de servidor. Astro solo como generador estático (sin islas React/Vue/Svelte).
- Backend en **Cloudflare Workers** (handler `fetch` propio, sin Hono/ORM) + **D1**; la web se sirve con Workers Static Assets. Despliegue gratis en el dominio propio (`colegasapp.com`): ver [docs/cloudflare.md](docs/cloudflare.md).
- Diseño Material You minimalista hecho **solo con CSS** (custom properties). Sin `@material/web` ni librerías de componentes.
- Últimas versiones LTS/estables de todo. Al hacer scaffold, resolver con `npm view <pkg> version` y fijar versión exacta (sin `^`).
  - Node **26 LTS** (`.nvmrc`, `engines`) para tooling y tests.
  - TypeScript **7.0.2**, Astro **7.4.14**, `@types/node` **26.6.11**, `uqr` **0.1.3**, `wrangler` **4.172.1**, `@cloudflare/workers-types` **5.20261207.1**.
  - TS 7 no expone API de compilador, así que `@astrojs/check` no se usa: la lógica de cliente vive en `.ts` (no inline en `.astro`) y se comprueba con `tsc`.
- Dependencias mínimas. Cualquier dependencia de runtime nueva requiere justificación en el PR.

## Estructura

```
colegas-app/
├─ package.json            # npm workspaces, scripts raíz
├─ tsconfig.base.json      # strict, erasableSyntaxOnly, verbatimModuleSyntax
├─ packages/shared/        # tipos de la API + lógica de dominio pura (dinero, reparto, periodos)
├─ apps/api/               # Worker: /api/*; el resto lo sirve Static Assets desde apps/web/dist
│  ├─ wrangler.jsonc
│  ├─ migrations/          # migraciones D1 (0001_init.sql, ...)
│  └─ src/                 # core/, contracts/ y modules/{subs,pots,meetups} (docs/arquitectura.md)
└─ apps/web/               # Astro (output: static) + <script> TS + CSS
```

- Dev: `wrangler dev` (:8787, D1 local) + `astro dev` (:4321) con proxy `/api`. `tsc --noEmit` solo para type-check.
- Tests: `node --test` llamando a `createApp().fetch()` con un adaptador D1 sobre `node:sqlite` en memoria. Nada de Jest/Vitest.
- Todo el acceso a D1 es asíncrono; lo que deba ser atómico va en un `db.batch()` (D1 no tiene transacciones interactivas). Máx. 50 consultas por invocación en el plan gratuito.

## Modelo de datos (SQLite, tablas `STRICT`)

Dinero siempre en **céntimos (INTEGER)**. Porcentajes en **puntos básicos** (100 % = 10000). Periodo = `'YYYY-MM'`.

El esquema vigente está en `apps/api/migrations/*.sql` (0001–0022) y se describe, con diagramas, en [docs/datos.md](docs/datos.md).

23. **Meses anteriores y correcciones** (propietario y admin): dar de alta cargos sin pagar de meses pasados (rango `from`–`to`, ≤ 36 meses, `to` ≤ mes en curso, `from` como mucho 10 años atrás, importe > 0; los meses que ya existen se omiten) y corregir el importe de un cargo no pagado (0 = condonado). Cada acción genera un único aviso al deudor (`charges_added` con nº de meses y total; `charge_changed`). La sincronización perezosa no rellena huecos hacia atrás, así que estos cargos no interfieren con la regla 5. Los cargos dados de alta o corregidos quedan marcados (`adjusted_at`): editar el producto o su precio no los recalcula (regla 6), y los atrasados no generan aviso de día de pago.
    - **Condonado** (importe 0, sin pagar): no es deuda, no sale entre los pendientes (`unpaid`) ni cuenta en "desde cuándo no paga" (regla 28); sale entre los liquidados (`paid`) con `paidAt` null y sin poder desmarcarse. Sigue sin pagar, así que se puede revertir con otro importe. "Pagar todo" no lo marca.
    - En un archivado no se dan de alta meses ni se corrigen importes (409 `archived`); pagar y desmarcar sí.
24. **Archivados**: se pueden **desarchivar** (vuelven a cobrar desde `firstPeriod(hoy)`, sin cobrar los meses archivados; aviso `product_unarchived` a los participantes) y **borrar definitivamente** (`POST /products/:id/purge`) solo si no queda deuda pendiente (cargos con importe > pagado) ni saldo a devolver (regla 31), confirmando con el nombre exacto del producto. Propietario y admin. Editar un archivado sigue sin estar permitido.
    - Desarchivar no cobra el hueco: el `start_period` de las shares activas pasa a `firstPeriod(hoy)` (la sincronización solo rellena desde ahí) y los meses archivados se guardan en `product_pauses` para que el resumen (regla 26) no los cuente como coste del propietario.
    - Borrar elimina el producto con sus shares, cargos, tramos de precio, pausas y eventos de pagos (cascada) y los avisos que apuntan a él.

25. **Historial de precios**: el precio de un producto se guarda por tramos (`product_prices`: producto, mes desde, precio). Cambiar el precio en el formulario pide **desde qué mes** rige (el mes en curso, es decir, el del último día de pago ya llegado, o uno futuro; por defecto el próximo día de pago pendiente: el mes siguiente al último día de pago llegado). El precio nuevo rige desde ese mes y **sustituye** los tramos programados posteriores; los tramos iguales consecutivos se fusionan. Sin `priceFrom` y con el precio vigente no se toca el historial. `products.monthly_cost_cents` queda como caché del último tramo; el "precio vigente" de las vistas es el del mes del último día de pago. Cada cargo usa el precio vigente en **su** mes. Los cargos ya generados no cambian nunca, salvo el no pagado del mes en curso si el cambio rige desde ese mes (regla 6). Las partes en % siguen al precio. Las fijas no cambian, pero se valida que Σ partes ≤ precio en el tramo vigente y en los futuros. Aviso `price_changed` a los participantes con su nueva parte y el mes. El detalle muestra el historial, con el tramo futuro programado si lo hay, y se puede cancelar un cambio futuro volviendo a guardar el precio anterior desde ese mes.

26. **Resumen personal** (`/resumen`, enlace en la top app bar o el perfil): por cada servicio propio o en el que participo (también archivados y pasados), cuánto he pagado en total, cuánto debo, mi % del precio vigente y el peso de ese servicio en mi gasto total; como propietario, lo que me ha costado a mí (precio de cada mes − partes de los demás, con el historial de precios) y lo que me deben. Totales abajo. Una sola petición `GET /me/summary` con consultas agregadas.
    - Meses del propietario: desde el inicio hasta el último día de pago (o el mes anterior al archivado), sin las pausas de un desarchivado, más los meses con cargos. "Partes de los demás" = sus cargos de ese mes, pagados o no (lo no pagado es lo que le deben; un condonado lo paga él).
    - Participante: pagado = Σ cargos pagados; meses y "desde" = sus cargos con importe > 0. El % actual es 0 si ya no participa o el producto está archivado.
    - Peso = pagado del servicio / Σ pagado del usuario (0 si el total es 0).

27. **Cuentas** (migración 0013): registro abierto a cualquiera que verifique un email; cada usuario solo gestiona lo suyo. Se entra con un email que lleva **código de 6 cifras y enlace** (10 min, un solo uso, 5 intentos; el enlace abre `/acceso` y siempre pide confirmar) o con **passkey**. Sin contraseñas ni PIN. Envío con Resend (gratis, 100 al día): como mucho 90 códigos al día (60 para emails sin cuenta), 20 por IP y 5 por email y hora. Si alguien pierde su email, se lo cambia un admin o `npm run admin -- set-email`.

28. **Desde cuándo no paga**: para cada participante con deuda se muestra el mes del cargo pendiente más antiguo y el nº de meses (p. ej. *"No paga desde marzo 2026 · 9 meses · 36,00 €"*), en la home (chips de `owedBy` y "Debes" propio) y en el detalle, donde la deuda se desglosa mes a mes, agrupada por año. Los condonados (importe 0) no cuentan. API: `ProductSummary.myDebtSince`/`myDebtMonths`, `owedBy[].since`/`months` y `ShareDetail.unpaidSince`, en la misma agregación que el saldo (`min(period)` y `count`).

29. **VPN WireGuard**: en cada suscripción, cada persona (el propietario y los participantes activos) puede tener **una** configuración de cliente WireGuard (`.conf`) que solo suben, sustituyen o eliminan los administradores de esa suscripción (regla 36), desde su detalle; en una archivada, 409. Se valida (texto UTF-8 ≤ 8 KB sin bytes nulos, CRLF → LF; una sección `[Interface]` con `PrivateKey` —base64 de 32 bytes— y `Address`, y al menos un `[Peer]`, cada uno con `PublicKey` —base64 de 32 bytes— y `Endpoint` `host:puerto`; nombre de archivo `[A-Za-z0-9._-]`, `*.conf`, ≤ 64, si no `colegas.conf`; 400 `invalid_vpn_config` diciendo qué falta) y se guarda **cifrada** (AES-256-GCM con subclave HKDF propia `colegas/vpn/enc`; migración 0015, tabla `product_vpns`); al subirla y en el detalle se avisa de que el administrador de la app tiene la clave y podría descifrarla. Cada uno ve la suya en el detalle (`/product?id=…#vpn`): nombre y fecha, botón de descarga del `.conf` y un **QR generado en el navegador** a partir del contenido (nivel L, ≥ 3 px por módulo a 360 px), oculto hasta pulsar "Mostrar QR", con aviso de que contiene su clave privada; se borra del DOM al ocultarlo o al salir. Respuestas con `Cache-Control: no-store`. Va en las copias de seguridad, cifrada (solo sirve con el mismo `COLEGAS_SECRET`); las anteriores a 0015 se restauran sin ella. Nadie puede descargar la de otro (no hay ruta). Quien deja de participar la pierde.
    - **Notas y enlaces**: los administradores editan además, para cada persona, unas **notas** (texto plano ≤ 2000 caracteres; se muestran como texto, nunca como HTML) y hasta **10 enlaces** `{label 1–60, url}` (solo `https://` válida con `URL`, sin credenciales; se abren con `target="_blank" rel="noopener noreferrer"`). Pueden existir sin `.conf`, van cifrados igual (mismo blob JSON en `product_vpns.extras_enc`) y se editan con `PATCH`, independiente del `.conf`. Eliminar el `.conf` no borra notas ni enlaces.
    - **Avisos** (push + historial, url `/product?id=…#vpn`, nunca al actor), uno por guardado y con texto concreto: subir o sustituir el `.conf` → `vpn_updated` "Actualizouse a túa VPN de Netflix"; cambiar notas o enlaces → `vpn_updated` "Cambiaron as notas e ligazóns da túa VPN de Netflix" (o solo "as notas"/"as ligazóns"; un guardado sin cambios no avisa); eliminar el `.conf` → `vpn_removed` "Eliminouse a túa VPN de Netflix".

30. **Avisos del admin**: un admin puede enviar un aviso de texto libre (título 1–120 y texto 1–400 caracteres, texto plano, con el recorte habitual) a un usuario (botón "Enviar aviso" en su ficha) o a todos ("Aviso a todos" en `/admin` → Usuarios, con confirmación). Kind `admin_message`, url `/notificaciones`; en el historial se ve con icono propio y "De: administración". No se envía a usuarios desactivados. Con `'all'` tampoco al admin que lo envía; en una lista explícita, sí si se elige a sí mismo (sirve para probar cómo llega). Un único `INSERT … SELECT` (lista vía `json_each`); el push sale con el mecanismo normal (presupuesto de 40 envíos por invocación tras responder; el resto lo reparte el cron).

31. **Pagos por adelantado y saldo a favor** (migración 0010): desde el detalle ("Pagar por adiantado", con vista previa) el deudor, el propietario o el admin registran un pago **por meses** (1, 3, 6, 12 o "ata…": meses futuros completos desde el primero sin pagar) o **por importe** (cubre la deuda más antigua con cargos completos, después meses futuros completos y el resto queda **a favor**). Como mucho 24 meses después del mes en curso; share activa y producto sin archivar (409). Se guarda quién; desmarcar sigue la regla 8. Cada cargo guarda lo debido (`amount_cents`) y lo **pagado** (`paid_cents`, con `from_credit_cents` = parte del saldo); saldo a favor = `shares.credit_cents` − Σ `from_credit_cents`. No hay cargos futuros sin pagar: desmarcar un mes futuro lo borra (lo que puso el saldo vuelve a él) y la sincronización, que no pisa los pagados, rellena el hueco al vencer.
    - **Cambio de precio o de parte** con meses adelantados: se recalcula su importe (salvo `adjusted_at`) conservando lo pagado. Si sube, la diferencia se ve en el mes como "pendente de axuste" y no es deuda hasta su día de pago, cuando la sincronización lo deja pendiente (saldo, totales, regla 28, resumen y aviso de día de pago). Si baja, el exceso pasa al saldo. Cancelar un cambio programado deshace las diferencias y el saldo cubre lo que falte: vuelve a cuadrar. `price_changed`/`share_changed` dicen la diferencia o el saldo resultante.
    - **Saldo a favor**: la sincronización lo aplica siempre a lo pendiente más antiguo (cargos nuevos y diferencias), aunque sea en parte; un cargo así cubierto queda pagado sin marcador y no se desmarca. Se ve como "A favor" en la home, el detalle y el resumen (el propietario, el de cada participante; regla 9 intacta). Son las únicas cantidades parciales de la app.
    - **Archivar o quitar a un participante**: sus meses adelantados se borran y lo pagado pasa a su saldo, que cubre primero su deuda; el resto queda **"a devolver"** (visible al propietario y al deudor, que sigue viendo el producto). El propietario o el admin lo marcan como devuelto (`POST /shares/:id/refund`, aviso `credit_refunded`); purge exige que no quede nada a devolver (409 `has_refund`). Al desarchivar o reactivar, el saldo vuelve a ser "a favor" y paga los cargos nuevos; los meses archivados siguen sin cobrarse.
    - Cada operación es un único `db.batch()` (los 24 meses en un `INSERT … SELECT FROM json_each`); el resto a favor se calcula dentro de la transacción y los meses se insertan sin `OR IGNORE` (409 `conflict` si otro los pagó entre medias). Los adelantos entran en los avisos agrupados de la regla 16 con meses, total y resto a favor.

36. **Administradores de la suscripción** (migración 0015): quien la crea lo es siempre; cualquier administrador nombra o quita a otros entre los participantes activos. Tienen los permisos del propietario (editar, archivar, borrar, cargos, ver lo que debe cada uno; donde otra regla dice "propietario" en permisos, incluye a estos), pero la deuda sigue siendo con el propietario y en su lista ven solo lo suyo. Quien deja de participar deja de serlo. El admin de la app conserva la regla 19 y puede nombrar, pero no pone la VPN.

37. **Condiciones de uso, denuncias y bloqueos** (migración 0016). Condiciones en `/condicions`: se aceptan al registrarse (`TERMS_VERSION`; subirla obliga a todos a aceptarlas otra vez, igual que en las cuentas creadas por el admin). Sin aceptarlas se puede leer, salir y eliminar la cuenta; el resto de escrituras da 403 `terms_required`.
    - **Denunciar**: personas y contenido ajeno (productos, calendarios, quedadas, botes y gastos) que uno puede ver; lo que no ve da 404. Una denuncia abierta por persona y contenido, 20 al día. Llega a los admins de la app (`/admin#denuncias`), que la descartan, retiran el contenido (cambia el texto por "Contido retirado" y borra imagen o ticket, sin tocar importes ni votos) o la dan por resuelta con otras medidas. Quien denuncia recibe el resultado; a la otra persona nunca se le dice quién fue. Las revisadas se borran a los 180 días.
    - **Bloquear**: ninguno de los dos encuentra ni invita al otro, y se borran las invitaciones pendientes entre ellos. No se avisa. Lo que ya comparten sigue igual, salvo que no llega aviso de lo que haga la persona bloqueada en los calendarios.

38. **Idiomas** (migración 0018): gallego, español e inglés. Manda el elegido en el perfil (`users.locale`); si es automático, el primero de los tres que tenga el dispositivo, e inglés si no tiene ninguno. Los avisos, el push y los emails van en el idioma de quien los recibe: el elegido o, si no, el último visto en su dispositivo (`users.locale_seen`). Los avisos se guardan ya traducidos: cambiar de idioma no cambia los antiguos. No se traduce lo que escriben las personas, incluidos los avisos del administrador.

39. **Almacenamiento** (migración 0019): cada usuario puede ocupar **128 MB** entre su foto, las imágenes de los productos que creó y los tickets que subió, aunque el gasto sea de otro o ya no esté en el bote. Lo que no cabe da 413 `storage_full`. Entre todos, como mucho **9 GB** (margen sobre los 10 GB gratis de R2): 413 `app_storage_full`. Al llegar al 90 % del total, o del máximo de usuarios (regla 21), el cron avisa a los administradores (`limit_near`), una vez hasta que baje del 80 % o cambie el límite. El admin cambia ambos (`DEFAULT_LIMITS` en `packages/shared` son los valores por defecto). El uso se ve en `/perfil` y en la ficha del admin.

40. **Correo a los administradores**: el cron envía a cada admin activo con email cuántas denuncias, cuentas eliminadas y registros nuevos hay desde el último correo, sin datos personales y con un enlace al panel. No cuentan las cuentas que crea un admin. Para no gastar el cupo de los códigos (regla 27) se agrupan: como mucho uno cada 3 h × número de admins. Si falla, se reintenta pasado ese tiempo.

41. **Uso de la app** (migración 0020): se registra qué hace cada usuario y cuándo: pantallas que abre, acciones que empieza, acaba, deshace o le fallan (con el código del error), fallos del navegador, y si entra desde el APK, la web instalada o el navegador. Nunca textos, importes, ids ni a quién busca. Sin terceros y sin guardar nada en el dispositivo.
    - Lo ve solo el admin: `/admin#uso` (personas activas, embudos, retención por semana de alta, acciones, lo que nadie usa, fallos) y la ficha de cada usuario (todo, en orden). Las páginas del panel no cuentan.
    - El detalle dura **un año** (`USAGE_RETENTION_DAYS`); los totales por día sin usuario, siempre. Ninguno va en las copias; al restaurar una, el detalle se vacía y los totales se quedan.
    - Cada uno puede apagarlo en su perfil (`users.usage_off`), y entonces se borra lo suyo, igual que al eliminar la cuenta. Los totales no bajan.

42. **Avisos de actividad** (migración 0021): cada acción en un grupo avisa a los demás miembros que pueden verla.
    - **Agrupados**: cada cambio inserta un evento en `activity_events` en su mismo batch. El cron junta los de una misma persona en un mismo bote o calendario cuando lleva 10 min sin más cambios (o 30 min desde el primero): *"andrea marcou 10 días libres e 2 ocupados no calendario «Festa»"*. Lo que se deshace dentro de la ventana no avisa.
    - **Calendarios**: días marcados (`calendar_marks`), votos (`meetup_vote`) y nombre, administradores, altas y bajas y quedadas borradas (`calendar_changed`).
    - **Botes**: gastos (`pot_expense`), deudas marcadas o desmarcadas (`pot_settled`, `pot_unsettled`) y nombre, administradores, altas y bajas (`pot_changed`). En uno privado, los gastos y pagos solo llegan a quien participa en ellos (regla 33).
    - **Al momento**: quedada propuesta, invitaciones, cambio de visibilidad de un bote, quitar a alguien y borrar un bote o calendario.
    - **Configurar notificaciones** (`/perfil/avisos`, y el admin en la ficha): cada uno desactiva los tipos que no quiere (`TOPICS` de cada módulo; `notification_mutes`). Los desactivados quedan en el historial ya leídos y sin push. Los del admin, denuncias y límites no se pueden desactivar.

43. **Tickets por productos** (migración 0022): un gasto puede llevar una lista de productos que suman el total (`pot_items`), y cada miembro del bote elige los suyos (`pot_item_claims`); uno elegido por varios se divide entre ellos (céntimos sobrantes, por id). Lo que nadie elige cuenta en la parte de quien pagó, así los saldos siempre cuadran. `pot_splits` se recalcula en el mismo batch de cada cambio.
    - Lo ven todos los miembros, también en un bote privado (si no, nadie podría elegir), con quién eligió cada cosa; los pagos siguen siendo privados. Cada uno elige solo lo suyo y puede cambiarlo.
    - Al elegir: **pago luego** (queda en su saldo) o **ya lo pagué** (crea además un `transfer` a quien pagó por lo que le falte de su parte, ligado con `settles_id`). Si después cambia el reparto, la diferencia queda en el saldo. Borrar el gasto conserva los pagos.
    - **Lectura con IA**: el navegador reduce la foto (JPEG, lado ≤ 2000 px) y el Worker la pasa a Gemma 4 en Workers AI. No se guarda nada: el usuario revisa productos, precios y total, y al guardar valen las reglas de siempre. Solo fotos, no PDF.
    - **Límites** (ajustables en `/admin`, por día UTC como la cuota de Cloudflare; 0 = desactivado): 5 lecturas por usuario y 100 en total. Al llegar al total, o si Cloudflare dice que no queda cuota (se recuerda hasta el día siguiente), se avisa de que está desactivada temporalmente por los límites de uso; el gasto se puede escribir a mano. Los fallos de Cloudflare no cuentan.

## Reglas de dominio (cálculo puro en `packages/shared`; cargos, permisos y vistas en `apps/api`)

1. `username`: único, sin distinguir mayúsculas, `^[a-z0-9_.-]{3,24}$`. Es el único dato obligatorio.
2. El propietario paga el producto y **nunca tiene deuda consigo mismo**: no puede tener `share` ni `charge` en su propio producto.
3. La suma de shares **puede ser menor** que el coste. No puede superarlo: validar `Σ importe_mes ≤ monthly_cost_cents`. La parte del propietario (`coste − Σ shares`) se calcula al vuelo y se muestra solo como dato informativo ("tu parte"); no entra en saldos ni totales.
4. Importe mensual de una share: `fixed → value`; `percent → round_half_up(cost * value / 10000)`.
5. **Cargos perezosos**: antes de leer saldos, `readSync` + `syncWrites(now)` hacen `INSERT OR IGNORE` de un `charge` por share y periodo desde `start_period` hasta el último mes cuyo **día de pago** ya llegó (sin pasar `end_period` ni `archived_at`). Idempotente.
   - Día de pago del producto (`billing_day`, 1–31; en meses más cortos, el último día del mes). Fechas en hora de Madrid.
   - `start_period` de un producto o share nueva = mes actual si hoy ≤ día de pago; si no, el mes siguiente.
6. El importe se congela en el `charge`. Editar coste o share solo recalcula cargos **no pagados del mes en curso**; los meses anteriores no se tocan.
7. Deuda = Σ (importe − pagado) de los `charges` no pagados (regla 31). Se acumula mes a mes (Andrea no paga → debe 2, 4, 6…).
8. Marcar pagado: lo puede hacer el deudor o el propietario (se guarda `paid_marked_by`). Opción "pagar todo lo pendiente" por share. **Desmarcar** (con confirmación en la web): el propietario y el admin siempre; el deudor solo los pagos que marcó él mismo. El detalle muestra los últimos 12 pagos de cada share con quién los marcó.
9. Visibilidad: un producto lo ven su propietario y sus participantes. Cada participante ve solo su share; el propietario ve todas. **Un participante solo ve sus propias deudas; nunca las de otros participantes. El propietario y los administradores de la suscripción (regla 36) ven lo que debe cada uno; el admin, todo.** Lo mismo en avisos y en `/me/summary`.

10–14. (Eliminadas: grupos, retirados el 2026-12-10)

## Administración

18. Usuarios con `is_admin`. El **primer usuario registrado** es admin; más admins desde el panel o con `npm run admin -- make-admin <username>`. Siempre debe quedar al menos un admin activo, y un admin no puede desactivarse ni quitarse el rol a sí mismo.
19. El admin **controla todo**: pasa los permisos de productos, cargos, botes y calendarios como si fuera propietario o administrador (salvo la VPN, regla 36). En las quedadas corrige también las marcas y votos de otro miembro (`userId` en la petición). Los avisos de esos cambios llegan a los afectados como siempre (el actor es el admin).
20. Usuarios: crear (con su email, que recibe un correo de bienvenida), reenviar ese correo (botón en la lista, con confirmación; en el idioma del destinatario si se conoce; no a desactivados ni sin email), corregir el email (cierra sus sesiones y borra sus passkeys), renombrar, quitar foto, dar o quitar admin y **desactivar/reactivar**: desactivar impide entrar, cierra sesiones, **borra sus suscripciones push** y los quita del buscador; su historial de cargos se conserva. **Ficha** (`/usuario?id=`, `GET /admin/users/:id`): reúne lo de una persona y permite además cambiar `hidden` (regla 35), cerrar sesiones, borrar passkeys, dispositivos push y avisos, cancelar invitaciones y pagar, desmarcar o corregir sus cargos. No puede aceptar invitaciones en su nombre.
21. Ajustes **registro abierto** (abierto por defecto) y **máximo de usuarios** (64 por defecto; cuentan las cuentas no eliminadas, también las desactivadas). Cerrado (403 `registration_closed`) o completo (403 `users_full`): solo el admin crea cuentas. Con la BD vacía siempre está abierto y el primero en registrarse es el admin.

22. **Copias de seguridad** gestionadas desde `/admin`: crear ahora, listar, descargar (`.json.gz`), restaurar (con confirmación escribiendo RESTAURAR), subir un `.json.gz` y restaurarlo, y borrar. Se guardan en **Workers KV** (binding `BACKUPS`, gratis y sin tarjeta). Automática diaria a las 03:00 de Madrid desde el cron; se conservan 14 automáticas, 5 `pre-restore` y hasta 30 manuales, ninguna de más de 30 días. Restaurar crea antes una copia `pre-restore`, reemplaza todas las tablas en un único `batch` (salvo `sessions` y las colas y códigos efímeros, que se vacían) y cierra todas las sesiones. El **email y las passkeys actuales mandan sobre los de la copia**. Solo se restauran copias de migraciones compatibles sin pérdida (`COMPATIBLE_MIGRATIONS` en `backup.ts`: hoy 0003–0013; a las anteriores a 0006 se les crea el tramo de precio inicial de cada producto, las anteriores a 0008 se restauran sin VPN, en las anteriores a 0009 se ignoran las tablas, la columna y los avisos de los grupos retirados y en las anteriores a 0010 los pagados quedan con pagado = importe y saldo 0) y de como mucho **8 M caracteres** descomprimidas (20 MB comprimidas). Las copias **no incluyen imágenes** (avatar y producto) por el límite de CPU; al restaurar se conservan las imágenes actuales de los usuarios y productos que sigan existiendo. D1 Time Travel (7 días) queda como red de seguridad por CLI.

Frontend: `/admin` (enlace solo visible para admins en el menú del perfil) con pestañas **Usuarios** (buscador, crear, "Aviso a todos", filtros y enlace a la ficha de cada uno, regla 20), **Uso** (regla 41), **Denuncias** (regla 37), **Copias** (regla 22) y **Ajustes** (registro abierto, uso y límites, reglas 21, 39 y 43).

## Notificaciones

Web Push estándar (VAPID + cifrado `aes128gcm`, RFC 8291/8292) implementado con WebCrypto, sin librerías. Cada aviso se guarda además en `notifications` (historial en la web) y se envía a todas las suscripciones del usuario. Nunca se notifica a quien provoca el cambio.

15. **Día de pago** (cron cada 5 min, desde las 08:00 de Madrid): a cada participante con el cargo del mes sin pagar, p. ej. título *"Hoy se paga Netflix"* y cuerpo *"Envíale 4,00 € a xaime. Además debes 8,00 € de meses anteriores (total 12,00 €)."* (la segunda frase solo si hay deuda previa). Marca `charges.notified_at` para no repetir. El cron también genera los cargos (`readSync` + `syncWrites`). Un mes pagado por adelantado no avisa salvo que tenga diferencia por subida de precio (regla 31): entonces avisa de esa diferencia.
16. **Por cada cambio**:
    - **Pagos marcados o desmarcados**, también los adelantos (regla 31) → al deudor, al propietario y a los administradores de la suscripción (salvo al que actúa). **Agrupados**: se acumulan y se envían cuando pasan 10 min sin más cambios del mismo actor hacia el mismo destinatario (o, como mucho, 30 min después del primer evento del grupo aunque siga habiendo cambios), en un solo aviso con el nº de pagos y el total (p. ej. *"andrea ha marcado 3 pagos"* — *"Total 12,00 €: Netflix (noviembre y diciembre 2026), Disney+ (diciembre 2026)."*). Marcar y desmarcar el mismo cargo dentro de la ventana se anulan. Cron cada 5 min.
    - Te invitan a un producto, calendario o bote (`invitation`); aceptan o rechazan tu invitación (`invitation_accepted`, `invitation_rejected`); en un producto, la aceptación llega también a su propietario y administradores.
    - Cambia tu parte o el precio (`price_changed`, solo si cambia tu parte, con el mes y la nueva parte), te quitan, se archiva o se desarchiva, se dan de alta meses atrasados o se corrige un cargo tuyo → al participante afectado.
    - Cambia el nombre o el día de pago (`product_changed`), se borra (`product_deleted`) o te nombran o retiran como administrador (`product_admin`) → a los afectados.
    - Actividad en botes y calendarios → regla 42.
    - Cambia tu VPN (`.conf`, notas o enlaces) → a ti (regla 29). Aviso libre del admin → a quien elija (regla 30).
17. Solo se envía a servicios push permitidos (FCM, Mozilla, Apple, Windows; https:443, sin IP literal): en el alta, 400 `invalid_endpoint`. Si el servicio push responde 404/410, se borra esa suscripción; un 3xx (no se siguen redirecciones) o un error local (p. ej. al cifrar) no la borran. Tiempo máximo por envío: 10 s. Un endpoint que ya es de otro usuario solo cambia de dueño si coinciden sus claves (si no, 409 `subscription_conflict`).
    - **Diagnóstico**: cada envío deja en el log `push {notifications, sent, gone, failed, retry, fetches}` (y un aviso si faltan las claves VAPID). `/admin` muestra por usuario el chip "Push · N" o "Sen push" (`AdminUser.pushDevices`). Si al abrir Perfil el servidor rechaza (4xx) la suscripción guardada en el navegador, se da de baja, el interruptor se desactiva y se explica por qué.
    - **Retención de avisos**: como mucho 500 por usuario (los más recientes); los leídos de más de 180 días se purgan (cron, una vez por hora).

Frontend:
- **PWA**: `manifest.webmanifest` (`display: standalone`, iconos 192/512 y maskable, `theme_color`), `apple-touch-icon` y metas de iOS. En iOS, push solo funciona con la app añadida a la pantalla de inicio: `/perfil` lo detecta (`navigator.standalone`) y muestra cómo hacerlo.
- **Service Worker** (`/sw.js`, compilado desde TS): recibe `push`, muestra la notificación y al pulsarla abre su `url`. Sin caché offline: al abrir una página sin conexión muestra «Necesitas internet» con un botón de reintentar.
- `/perfil`: interruptor "Avisos en este dispositivo" (pide permiso, suscribe/desuscribe).
- **Oferta de avisos al entrar** (home): si el dispositivo admite push, no tiene suscripción y no los bloqueó, un modal explica qué se avisa (pagos pendentes e actividade dos demais). «Activar avisos» pide el permiso en ese mismo clic y suscribe; «Agora non» no vuelve a preguntar en ese dispositivo en 30 días (`localStorage`). En iOS solo en la app instalada.
- Campana en la top app bar con contador de no leídas → `/notificaciones`: historial, de más reciente a más antiguo; al abrirlo se marcan como leídas.
- Formulario de producto: campo **día de pago** (1–31).

## Autenticación

Regla 27. Detalle en [docs/seguridad.md](docs/seguridad.md).

- Sesión: cookie `HttpOnly; Secure; SameSite=Lax`; en la tabla `sessions`, solo el hash del token. **No caduca**: la cookie dura 400 días (el máximo de los navegadores) y se renueva con el uso. Se cierra desde el perfil, en ese dispositivo o en todos los demás.
- Rate limit por IP en las rutas de `/auth` (en memoria, 10/min cada una).
- Límites: como mucho **50 participantes** por producto.
- CSRF: `SameSite=Lax` + exigir `Content-Type: application/json` + comprobar `Origin` en peticiones mutantes.

## API (JSON, prefijo `/api`)

Los tipos de request/response viven en `packages/shared/src/{core,subs,pots,meetups}` y son el contrato entre agentes.

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/auth/email/start` · `/check` · `/verify` | envía código y enlace · de quién es el enlace, sin gastarlo · abre sesión o, sin cuenta, da un `ticket` |
| POST | `/auth/register` | `{username, ticket, terms}` → crea usuario + sesión (201) |
| POST | `/auth/passkey/options` · `/login` | reto · abre sesión |
| POST | `/auth/logout` · `/auth/logout-others` | cierra esta sesión · las demás |
| GET / POST / DELETE | `/me/account`, `/me/email/start` · `/verify`, `/me/passkeys[/options\|/:id]` | email y passkeys propios |
| POST | `/me/delete` | `{username}`: elimina la cuenta (regla 34) |
| GET | `/me` | usuario actual + resumen: total que debo / me deben |
| GET | `/me/summary` | resumen personal (regla 26) |
| PATCH | `/me` | `{username}` (regla 1, 409 si existe), `{hidden}` (regla 35), `{usage}` (regla 41) o `{locale}` (regla 38; `null` = automático) |
| GET | `/products/:id/vpn` | metadatos del `.conf` propio, notas y enlaces (regla 29; `no-store`) |
| GET | `/products/:id/vpn/config` | el `.conf` propio: `text/plain; charset=utf-8`, `Content-Disposition: attachment`, `no-store`; 404 si no hay |
| GET / PUT / PATCH / DELETE | `/products/:id/members/:userId/vpn` | solo administradores de la suscripción: metadatos, notas y enlaces (nunca el contenido) / sube o sustituye `{fileName, config}` / notas y enlaces `{notes?, links?}` / elimina el `.conf` (regla 29) |
| PATCH | `/products/:id/members/:userId` | `{isAdmin}`: nombra o quita administrador (regla 36) |
| POST | `/me/terms` | `{version}`: acepta las condiciones (regla 37) |
| GET / POST / DELETE | `/blocks[/:userId]` | personas bloqueadas; se bloquea por `{username}` (regla 37) |
| POST | `/reports` | `{type, id, reason, details}` (regla 37) |
| POST | `/usage` | eventos que solo ve el navegador (regla 41) |
| GET | `/admin/usage`, `/admin/users/:id/usage[/events]` | informe de uso de todos y de una persona (regla 41) |
| GET / POST | `/admin/reports[/:id/resolve]` | denuncias / `{outcome}` (regla 37) |
| POST | `/admin/messages` | `{userIds \| 'all', title, body}` → `{sent}`: aviso del admin (regla 30) |
| PUT / DELETE | `/me/avatar` | sube (cuerpo binario `image/webp`, máx. 100 KB) / elimina |
| GET | `/users/:id/avatar` | imagen con `ETag` = `avatar_updated_at`; 404 si no tiene |
| GET | `/users?q=` | búsqueda por prefijo de username (para añadir participantes) |
| GET/POST | `/products` | listar con saldos ya calculados para la home (`myDebtCents` o `owedBy: [{user, cents}]`) / crear |
| GET/PATCH/DELETE | `/products/:id` | detalle con shares y saldos / editar (nombre, coste y shares en un `ProductInput`) / archivar |
| POST | `/products/:id/unarchive` · `/products/:id/purge` | desarchivar / borrar definitivamente `{name}` (regla 24) |
| PUT / DELETE / GET | `/products/:id/image` | igual que el avatar (WebP, 256 px, máx. 100 KB, `ETag`); escriben el propietario y el admin |
| POST | `/charges/:id/pay` · `/charges/:id/unpay` | reglas 8 |
| PATCH | `/charges/:id` | `{amountCents}` corrige un cargo no pagado; 0 = condonado (regla 23) |
| POST | `/shares/:id/pay-all` | paga todo lo pendiente |
| POST | `/shares/:id/charges` | `{from, to, amountCents}` meses anteriores sin pagar (regla 23) |
| POST | `/shares/:id/advance` | `{months}`, `{to}` o `{amountCents}`: pago por adelantado (regla 31) |
| POST | `/shares/:id/refund` | marca como devuelto el saldo a favor (propietario y admin; regla 31) |
| GET | `/push/public-key` | clave pública VAPID |
| POST / DELETE | `/push/subscriptions` | alta `{endpoint, keys:{p256dh, auth}}` (400 `invalid_endpoint` si el servicio no está permitido, 409 `subscription_conflict` si el endpoint es de otro usuario con otras claves) / baja `{endpoint}` |
| GET | `/notifications?before=` | historial paginado (30) + `unread` |
| POST | `/notifications/read` | marca todas como leídas |
| GET / PUT | `/me/notification-settings` | tipos de aviso activados / `{topic, enabled}` (regla 42; el admin, en `/admin/users/:id/notification-settings`) |
| GET | `/health` · `/settings/public` | comprobación de vida · si se admiten cuentas nuevas (sin sesión) |
| — | `/admin/*` | administración y copias de seguridad: ver `packages/shared/src/core/api.ts` (secciones Administración y Copias) |

`ProductInput` y los productos devueltos incluyen `billingDay` (un `groupId` de clientes antiguos se ignora); `ProductInput.priceFrom` y `ProductDetail.prices` (regla 25). `MeResponse` incluye `unreadNotifications`.

Errores: `{error: {code, message}}` con el status HTTP correcto. Validación manual en el `validate.ts` de cada carpeta de `packages/shared/src`.

## Frontend

Páginas Astro estáticas, y los datos se piden por `fetch` desde `<script>` TS:

Interfaz deliberadamente simple: tres pantallas principales y el perfil.

- `/`: sin sesión, entrar o registrarse. Con sesión:
  - Productos (propios y en los que participo) en tarjetas (1 columna en móvil, 2 en escritorio y 3 desde 1200 px; contenedor de hasta 960 px, o 1360 px desde 1200), cada una con imagen grande, nombre, precio y día de pago, y la deuda pendiente destacada:
    - Si participo: lo que **debo** yo.
    - Si soy propietario: lo que **me deben**, desglosado por persona (chip con avatar, nombre, importe y meses).
    - Sin deuda: "Ao día".
  - FAB "+" para crear un producto.
- `/product?id=`: detalle del producto.
  - Cabecera con imagen, nombre y precio mensual (y "tu parte" si eres propietario).
  - Lista de **meses no pagados** agrupada por persona (o solo los míos si participo). Cada mes con un botón o checkbox para **marcarlo como pagado**, y "marcar todo".
  - El propietario ve además un acceso a editar.
- `/product/new` y `/product/edit?id=`: formulario.
  - Nombre, imagen/icono del producto (mismo procesado en cliente que el avatar; si no hay imagen, la inicial) y precio mensual.
  - Participantes: buscar usuario por username exacto, invitarlo (regla 35) y fijar su parte en **€ o %** (selector por fila). Muestra en vivo la suma asignada y lo que queda para el propietario; bloquea si supera el precio.
  - Cualquier usuario puede crear productos; quien lo crea es el propietario.
- **Menú de perfil** (avatar en la top app bar → `/perfil`):
  - Foto: elegir imagen, recortarla a un cuadrado de 256 px y convertirla a WebP **en el cliente** con `<canvas>`, sin procesado de imágenes en el servidor. Botón quitar. Sin foto: círculo con la inicial (CSS).
  - Username: campo editable con validación en vivo.
  - Idioma: automático o uno de los tres (regla 38).
  - Email, passkeys, cerrar sesión (aquí o en los demás dispositivos) y eliminar la cuenta.
- `/acceso#t=`: enlace del email. `/privacidade` y `/eliminar-conta`: públicas, para Google Play.
Diseño (paleta y pautas en DESIGN.md):
- `styles/tokens.css`: tokens Material You (`--md-sys-color-*`, `--md-sys-shape-corner-*`, `--md-sys-typescale-*`). Paleta derivada de un color semilla con `oklch()` + `color-mix()`; claro/oscuro con `light-dark()` y `color-scheme`.
- Componentes en CSS puro: botón filled/tonal/text, card, list item, text field outlined, chip, FAB, snackbar, top app bar. Clases semánticas, sin utilidades tipo Tailwind.
- Mobile-first, sin JS para layout. Accesible (focus visible, contraste AA, `prefers-reduced-motion`).
- Dinero, porcentajes y fechas con el formato del idioma (regla 38): `12,50 €` en gallego y español, `€12.50` en inglés.

## Fases para agentes

Cada fase termina con `npm run check` (type-check + tests) en verde y un PR pequeño.

**F0. Scaffold (1 agente, bloqueante)**
- Workspaces, tsconfig, versiones fijadas, `.nvmrc`, scripts `dev`/`build`/`check`.
- `packages/shared/src/api.ts` con todos los tipos del contrato.
- CI GitHub Actions: `npm ci && npm run check && npm run build` y `wrangler deploy --dry-run`.
- ✅ `npm run dev` levanta web + api; `GET /api/health` → 200.

**F1. En paralelo**
- **A, dominio + BD**: migraciones, reglas 1–7 en `shared` con tests (redondeo, periodos, sync idempotente, cambio de coste).
- **B, sistema de diseño**: `tokens.css` + componentes en claro/oscuro (la página `/styleguide` prevista no se mantuvo).

**F2. En paralelo (depende de F1-A)**
- **A, auth y perfil**: register, sesiones, logout, rate limit, CLI admin, `PATCH /me`, avatar. Tests de integración contra BD `:memory:`.
- **C, productos/cargos**: rutas de productos, shares y charges + reglas 8–9. Tests de permisos (un tercero recibe 404).
- **B, páginas**: todas las vistas consumiendo el contrato (con mocks si la API aún no está lista).

**F3. Integración (1 agente)**
- Flujo completo: Xaime crea Disney+ 10 €, Andrea 2 €, Juan 3 €; avanzar el reloj (inyectar `now`) 3 meses; Andrea debe 6 €; paga; queda 0. Test de ese flujo en `node --test`.

**F4. Despliegue** ✅ Cloudflare Workers + D1 (ver docs/cloudflare.md).

**F5. Grupos y notificaciones** ✅ (reglas 10–17; los grupos se retiraron el 2026-12-10, migración 0009).

**F6. Administración, copias, desmarcar pagos y avisos de pagos agrupados** ✅ (reglas 8, 16 y 18–22).

**F7. Correcciones, archivados, precios y resumen** ✅ (reglas 23–28; migración 0006).

**F8. VPN WireGuard y avisos del admin** ✅ (reglas 29–30; migración 0008).

**F9. Pagos por adelantado y saldo a favor** ✅ (regla 31; migración 0010).

**F10. Cuentas con email y passkeys** ✅ (reglas 27 y 34; migración 0013).

## Convenciones para agentes

- No añadir dependencias de runtime sin justificarlo en el PR. Dev deps permitidas: `typescript`, `astro`, `@types/node`, `wrangler`, `@cloudflare/workers-types`. Única excepción en el frontend: un generador de QR a SVG sin dependencias (p. ej. `uqr`).
- `now` siempre inyectado (nunca `new Date()` dentro del dominio) para poder testear meses.
- SQL siempre con statements preparados. `db.batch()` en toda escritura que toque más de una tabla. Nuevas tablas o columnas: nueva migración `migrations/000N_*.sql`, nunca editar las aplicadas.
- La interfaz, los avisos y los mensajes de la API se escriben en gallego, con su traducción al español y al inglés en el `i18n.ts` del módulo (regla 38).
- Comentarios solo donde la intención no sea obvia. Sin documentación extra salvo este plan, el README y `docs/`.
- Commits pequeños, Conventional Commits.

32. **Quedadas** (migración 0011, `/quedadas`, abre el primero; tarjetas para cambiar, con la próxima quedada y los miembros, y + para crear): calendarios compartidos entre usuarios existentes, que entran por invitación (regla 35). Quien crea uno es admin; los admins (≥ 1 siempre, 409 `last_admin`) invitan/quitan personas, nombran admins, renombran, borran el calendario y cualquier propuesta. Cada miembro marca sus días como libre u ocupado (sin fila = indiferente), solo desde hoy y hasta 2 años. Vista por defecto: días que nadie marcó ocupado (más fuerte si todos libre); filtro por personas: los de una persona, o los libres para todas las elegidas. Cualquier miembro propone una quedada en un día (vota Sí automáticamente) y los demás votan Sí/No; la borra quien la propuso o un admin. Proponer avisa al momento (`meetup_proposed`); el resto, regla 42. Quitar a alguien borra sus marcas y votos; si sale el último, se borra el calendario. Semana de luns a domingo, grilla propia sin librerías. Navegación Subscricións/Quedadas en la barra superior (≥ 720 px) o en un cajón lateral. El admin de la app abre cualquiera (regla 19), aunque en su lista solo ve los suyos.

33. **Botes** (migración 0012, `/botes`, misma navegación que Quedadas, con tu saldo en cada tarjeta): gastos compartidos entre usuarios existentes, que entran por invitación (regla 35). Quien crea uno es admin (≥ 1 siempre); los admins gestionan personas, nombre, visibilidad y borrado. Al crear se elige **privado** (cada uno solo ve los gastos en los que paga, participa o que creó, su saldo y sus transferencias; quien solo participa ve su parte) o **público** (todo); cambiarla avisa a todos (`pot_visibility`). El **admin de la app** es admin de todos los botes y lo ve todo.
    - **Gasto**: concepto, importe total, fecha, quién pagó y reparto **a partes iguales** (todos o los elegidos; los céntimos sobrantes, de uno en uno por id) o **cada uno lo suyo** (importes que suman el total). 1:1 = un único beneficiario. Lo editan o borran quien lo creó, quien pagó o un admin. Avisos: regla 42.
    - **Por productos**: cada miembro elige lo suyo (regla 43).
    - **Ticket** (opcional, en el propio gasto): PDF, JPEG o PNG (por los bytes de cabecera, ≤ 10 MB; las imágenes grandes se reducen a JPEG en el navegador) en R2 (`tickets/<id>`). Lo ve quien ve el gasto; los PDF se descargan.
    - **Saldos y liquidación**: neto = pagado − consumido. Transferencias mínimas: exacto (máximo nº de subgrupos que suman 0, DP sobre subconjuntos) hasta 14 saldos no nulos; por encima, voraz. **Marcar pagado** lo hace el que paga, el que cobra o un admin: crea un movimiento `transfer`, que se puede borrar.
    - **Deudas de subscripción**: el propietario trae al bote cargos vencidos sin pagar de sus productos cuyo deudor es miembro. Cada uno es un gasto 1:1 ligado al cargo (`charge_id`), que queda pagado en Subscricións y no se puede desmarcar allí (409 `held`); borrar el gasto o el bote lo devuelve a pendiente.
    - Nadie sale (ni es quitado) con saldo ≠ 0 (409 `has_balance`). Si sale el último, se borra el bote.

35. **Invitaciones y privacidad** (migración 0014): nadie entra en un producto, calendario o bote sin aceptar (tampoco si invita el admin). Invitar exige el username exacto: `GET /users?q=` solo devuelve coincidencias completas y las rutas no aceptan ids sin nombre, para que no se pueda recorrer la lista de usuarios. El invitado acepta o rechaza en `/notificaciones`; quien gestiona ve las pendientes y puede cancelarlas. Aceptar, rechazar o cancelar borra la invitación.
    - **Producto**: hasta aceptar no lo ve ni genera cargos y su parte la asume el propietario, pero cuenta para Σ partes ≤ precio. Al aceptar paga desde `firstPeriod(hoy)`; si ya había participado, no se cobran los meses de fuera. Si cambia su importe se sustituye por una invitación nueva (se acepta lo que se vio). Archivar las borra.
    - **No recibir invitaciones** (`users.hidden`, Perfil → Privacidad): no sale en las búsquedas ni se le puede invitar, tampoco el admin; mismo error que si no existiera (400 `unknown_user`). No afecta a lo que ya participa ni a las invitaciones ya recibidas. El panel de administración lo sigue viendo.

## Fuera de alcance

- Descartado: pagos parciales manuales (las únicas cantidades parciales salen de las diferencias por cambio de precio y del saldo a favor, regla 31), multimoneda (siempre EUR), pagos reales (Bizum, transferencias), reparto no mensual.
- Más adelante: marcar pagos automáticamente leyendo los Bizum recibidos del banco (PSD2 vía agregador, p. ej. Enable Banking). Antes, comprobar qué llega en la descripción de un Bizum de Santander.

34. **Eliminar la cuenta** (perfil, confirmando el nombre de usuario): inmediato y sin vuelta atrás. Se borran email, nombre, foto, passkeys, sesiones, avisos, invitaciones, VPN y su sitio en calendarios y botes (los que quedan vacíos desaparecen; si era el único admin, hereda el miembro más antiguo). Sus productos se archivan y sus partes en otros terminan, con aviso a los afectados. La fila queda como «Usuario eliminado N» para conservar los cargos y gastos de los demás, y no sale en `/admin`. El último admin no puede (409 `last_admin`). Restaurar una copia anterior vuelve a aplicar el borrado, también en una base de datos nueva: KV guarda 30 días el id y la fecha de alta de cada cuenta eliminada.
