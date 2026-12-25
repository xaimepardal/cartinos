# Colegas

[English](README.md) · **Español** · [Galego](README.gl.md)

Gastos recurrentes compartidos (Disney+, Netflix, Prime Video…): quién paga, cuánto le debe cada uno y qué meses faltan. Y **quedadas**: calendarios compartidos para encontrar un día libre para todos. Y **botes**: gastos de un grupo (viajes, cenas) y quién le debe a quién con el mínimo de pagos. PWA en gallego, español e inglés, sin contraseñas: se entra con el email o con una passkey.

[![Invítame a un café en Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/xaimepardal)

Cloudflare Workers + D1 + KV + R2 y web estática con Astro, sin frameworks de UI. Funciona entera en local, sin cuenta de Cloudflare. Documentación técnica en [docs/](docs/README.md); reglas de dominio en [docs/reglas.md](docs/reglas.md).

- [Instrucciones de uso](#instrucciones-de-uso)
- [Desplegar en Cloudflare](#desplegar-en-cloudflare) · [App Android](#app-android)
- [Copias de seguridad](#copias-de-seguridad) · [Administración por terminal](#administración-por-terminal)
- [Desarrollo](#desarrollo): [arrancar en local](#arrancar-en-local) · [estructura](#estructura) · [tests](#tests) · [cambios habituales](#cambios-habituales) · [contribuir](#contribuir) · [GIFs](#gifs-del-readme)

## Instrucciones de uso

La app tiene tres secciones en el menú ☰ (arriba, en pantallas anchas): **Suscripciones** (el inicio), **Quedadas** y **Botes**. En la barra están el tema claro u oscuro, los avisos y tu perfil. Los GIFs muestran la app en gallego.

- **Cuenta**: [entrar](#entrar-y-crear-la-cuenta) · [instalar en el móvil](#instalar-en-el-móvil) · [invitaciones](#invitaciones-y-privacidad) · [avisos y perfil](#avisos-y-perfil) · [almacenamiento](#almacenamiento) · [idiomas](#idiomas) · [sin conexión](#sin-conexión) · [denunciar y bloquear](#denunciar-y-bloquear)
- **Suscripciones**: [crear](#crear-un-producto-y-repartirlo) · [editar, precio y archivar](#editar-cambiar-el-precio-y-archivar) · [pagos](#pagos-propietario) · [participante](#participante-deuda-y-pagos-por-adelantado) · [meses anteriores](#meses-anteriores-y-correcciones) · [administradores](#administradores-de-la-suscripción) · [VPN](#vpn-wireguard) · [resumen](#resumen-personal)
- **Grupos**: [quedadas](#quedadas) · [botes](#botes)
- **Administrador de la app**: [usuarios](#usuarios-admin) · [anunciar una versión](#anunciar-una-versión) · [uso](#uso-de-la-app) · [denuncias, copias y ajustes](#administración-denuncias-copias-y-ajustes) · [límites](#límites)

### Entrar y crear la cuenta

[colegasapp.com](https://colegasapp.com) explica qué hace la app; **Entrar** o **Crear cuenta** lleva al formulario (la app instalada lo abre directamente). Escribes tu email y te llega un **código de 6 cifras** y un **enlace** (en Android abre la app). Si es la primera vez, eliges el nombre de usuario y aceptas las [condiciones de uso](https://colegasapp.com/condicions). Después puedes crear una **passkey** para entrar con la huella, la cara o el PIN. La sesión queda abierta hasta que la cierres. El código vale 10 minutos. Cualquiera puede registrarse y solo gestiona lo suyo; **el primer usuario es el administrador**.

<img src="docs/gifs/primer-acceso.gif" width="300" alt="Registro con el código recibido por email">

### Instalar en el móvil

Colegas se instala desde el navegador y queda como una app más:

- **Android** (Chrome): menú ⋮ → *Añadir a pantalla de inicio* → *Instalar*.
- **iPhone** (Safari): Compartir → *Añadir a pantalla de inicio*. Sin esto no llegan los avisos push.

### Invitaciones y privacidad

Para añadir a alguien a un producto, calendario o bote hay que escribir su **nombre de usuario completo**, y no entra hasta que **acepta** la invitación en Avisos (también puede rechazarla). Mientras, quien invita lo ve como *Pendiente de aceptar* y puede cancelarla; en un producto no se le cobra nada, y si cambia su parte recibe una invitación nueva.

Si aún no tiene cuenta o no sabes su nombre, **invita con un enlace o QR**: en *Añadir persona* (botes y quedadas) o en *Invitar* (suscripciones, eligiendo la parte que pagará). Se lo mandas, la persona se registra y acepta. Vale 7 días para cualquiera que lo tenga, y se puede desactivar antes.

<img src="docs/gifs/enlace.gif" width="300" alt="ana invita a un bote con un enlace y dora se registra con él y acepta">

Perfil → Privacidad → **No recibir invitaciones**: no apareces en las búsquedas y nadie puede invitarte. Sigues en lo que ya participas.

Ahí mismo, **Registrar mi uso** permite apagar el [registro de uso](#uso-de-la-app) y borrar lo guardado.

<img src="docs/gifs/invitaciones.gif" width="300" alt="bruno acepta la invitación a Netflix y desactiva las invitaciones en el perfil">

### Avisos y perfil

La campana muestra las invitaciones pendientes y el historial: días de pago, invitaciones y todo lo que hacen los demás en tus suscripciones, quedadas y botes (pagos, gastos, votos, días marcados, cambios…). Varias acciones seguidas de la misma persona se juntan en un solo aviso a los 10 minutos, y en un bote privado solo te llega lo que te toca. Con push activado (Perfil → *Avisos en este dispositivo*) llegan también al móvil, incluido el aviso del **día de pago**. En iPhone hay que [instalarla](#instalar-en-el-móvil) antes.

En Perfil → *Configurar notificaciones* eliges, tipo a tipo, cuáles te llegan; los que desactives quedan en el historial, sin avisarte.

En el perfil: foto, nombre de usuario, [almacenamiento usado](#almacenamiento), email, [idioma](#idiomas), passkeys, ayuda y soporte (el email al que escribir), cerrar la sesión (aquí o en los demás dispositivos) y **eliminar la cuenta**: se borran tus datos, se archivan tus suscripciones y los pagos compartidos quedan para los demás como «Usuario eliminado». Abajo del todo, el logo de GitHub abre este repositorio y la taza lleva a [Ko-fi](https://ko-fi.com/xaimepardal), por si quieres invitar a un café.

<img src="docs/gifs/avisos-perfil.gif" width="300" alt="Historial de avisos, perfil, configurar notificaciones y tema oscuro">

### Almacenamiento

Cada usuario tiene **128 MB** ([ajustable](#límites)) para su foto, las imágenes de sus productos y los tickets que sube a los botes. El perfil muestra cuánto lleva usado; al llegar al límite no se puede subir nada más hasta borrar algo (en un ticket: editar el gasto → *Quitar el ticket*).

<img src="docs/gifs/almacenamento.gif" width="300" alt="ana mira el almacenamiento usado en el perfil y libera espacio quitando un ticket">

### Idiomas

Gallego, español e inglés. La app sale en el idioma del móvil (en inglés si no es ninguno de los tres). En Perfil → *Idioma* puedes elegir otro, que manda en todos tus dispositivos y también en los avisos y en los emails.

<img src="docs/gifs/idiomas.gif" width="300" alt="ana cambia el idioma a inglés en el perfil">

### Sin conexión

Colegas necesita internet. Si la abres sin conexión, sale una pantalla con un botón para intentarlo de nuevo, y vuelve sola cuando hay red. Si se corta mientras la usas, te avisa una barra arriba.

<img src="docs/gifs/sen-conexion.gif" width="300" alt="Se corta la red, salen el aviso y la pantalla sin conexión, y la app vuelve al recuperarla">

### Denunciar y bloquear

La bandera <kbd>⚑</kbd> de un producto, calendario, quedada, bote, gasto o persona abre la **denuncia**: eliges el motivo y les llega a los administradores, que la revisan en `/admin` → **Denuncias**. Te avisan del resultado y la otra persona no sabe quién fue.

Desde ahí o en Perfil → Privacidad → **Personas bloqueadas** puedes **bloquear** a alguien: ninguno de los dos podrá buscar ni invitar al otro. Lo que ya compartís sigue igual.

<img src="docs/gifs/denuncias.gif" width="300" alt="carla denuncia un gasto de un bote y bloquea a quien lo apuntó">

### Crear un producto y repartirlo

Botón **+** en la lista. Nombre, imagen (opcional), precio mensual, día de pago (1–31) y participantes, cada uno con una parte **fija** (€) o en **porcentaje**. Tu parte es lo que sobra.

Al añadir gente, la parte se propone **a partes iguales** contigo (hasta que la cambies a mano). **Repartir a partes iguales** vuelve a igualar a todos, útil al meter a alguien en un producto ya creado.

Ejemplo: *Netflix 17,99 €, día 15; bruno y carla* → al aceptar, cada uno debe 5,99 € al mes (o 33,33 %) y tu parte es 6,01 €.

Cada mes, al llegar el día de pago, se genera el cargo de cada participante. En la lista, cada tarjeta dice cuánto debes o te deben y desde cuándo.

<img src="docs/gifs/crear-producto.gif" width="300" alt="Crear Netflix y repartirlo a partes iguales">

### Editar, cambiar el precio y archivar

En el detalle de un producto, sus administradores tienen:

- **Editar**: nombre, imagen, precio, día de pago, participantes y partes. Si cambias el precio, eliges **desde qué mes** rige; los meses pasados no cambian. Para cancelar un cambio programado, guarda el precio anterior desde ese mismo mes. El *Historial de precios* está al final del detalle.
- **Archivar**: deja de generar cargos; lo que ya se debe sigue pendiente. Sin deudas, desaparece de la lista, pero sigue en Perfil → *Tu resumen*.
- **Desarchivar**: vuelve a cobrar desde el próximo día de pago, sin los meses archivados.
- **Eliminar definitivamente**: solo archivado, sin deudas ni saldo por devolver; hay que escribir su nombre.

Ejemplo: *Netflix sube a 19,99 €* → Editar, precio nuevo y el mes desde el que se aplica; se avisa a quien le cambia la parte.

<img src="docs/gifs/editar-producto.gif" width="300" alt="Subir el precio de Netflix, archivarlo y desarchivarlo">

### Pagos (propietario)

En el detalle del producto se ve, por persona, qué meses debe y **desde cuándo no paga** (*«No paga desde agosto de 2026 · 4 meses · 18,00 €»*). Marca un mes con la casilla o todo con **Marcar todo**. Se puede desmarcar (con confirmación); un participante, solo los pagos que marcó él.

<img src="docs/gifs/pagos.gif" width="300" alt="Marcar un mes y todo lo pendiente como pagado">

### Participante: deuda y pagos por adelantado

Cada participante ve solo su parte, nunca la de los demás. Puede marcar sus pagos o **Pagar por adelantado**: por meses (1, 3, 6, 12 o *hasta…*) o por importe (cubre la deuda más antigua, después meses enteros, y el resto queda **a favor** y cubre los siguientes cargos). Si deja la suscripción o se archiva, lo que sobre aparece **a devolver**, y el propietario pulsa *Marcar como devuelto* cuando se lo devuelva.

<img src="docs/gifs/participante.gif" width="300" alt="bruno paga 3 meses por adelantado">

### Meses anteriores y correcciones

Si alguien ya debía de antes de usar la app: **Añadir meses anteriores** (rango de meses e importe). Cualquier mes sin pagar se puede corregir con el lápiz; **0 = condonar**.

<img src="docs/gifs/meses-anteriores.gif" width="300" alt="Añadir julio–septiembre y condonar julio">

### Administradores de la suscripción

Quien la crea es el administrador inicial. En el detalle, en **Miembros** (plegado; tócalo para abrirlo), puede hacer admin a otros participantes: editan la suscripción, gestionan los pagos y ponen las VPN como él. La deuda sigue siendo con quien la creó.

<img src="docs/gifs/administradores.gif" width="300" alt="Hacer admin a bruno y subirle la VPN">

### VPN WireGuard

En cada suscripción, los administradores suben un `.conf` a cada persona (se guarda cifrado, pero quien aloja la app tiene la clave) con notas y enlaces opcionales. Cada uno descarga el suyo o escanea el QR en el detalle de la suscripción.

<img src="docs/gifs/vpn.gif" width="300" alt="QR de la VPN en el detalle de la suscripción">

### Resumen personal

Perfil → **Tu resumen**: por servicio, cuánto has pagado, cuánto debes, cuánto te ha costado como propietario y qué peso tiene en tu gasto total.

<img src="docs/gifs/resumen.gif" width="300" alt="Resumen personal">

### Quedadas

Cada calendario es una **tarjeta** con su próxima quedada y quién está: tócala para cambiar, desliza para ver más, y la última crea uno nuevo. El lápiz de la elegida la renombra. Quien lo crea es admin: invita o quita personas, nombra otros admins, renombra y borra. Cualquiera puede salir. Quién forma parte se ve en **Miembros** (plegado; tócalo para abrirlo); el icono de persona con un más abre el buscador para invitar a alguien.

- **Cambiar de mes**: con las flechas, o toca el nombre del mes para saltar a cualquier mes y año.
- **Marcar tus días**: *Marcar los míos* para varios seguidos, o toca un día. Libre, ocupado o sin marcar (indiferente).
- **Todos**: verde si nadie está ocupado (más fuerte si todos están libres), naranja si alguien lo está.
- **Filtrar**: los días de una persona, o los libres para todas las que elijas.
- **Proponer una quedada**: toca un día, ponle título y se avisa a todos; el día queda rayado y cada uno vota Sí o No. Puede borrarla quien la propuso o un admin.

Ejemplo: bruno y carla ya han marcado el mes siguiente; ana marca el 5 y el 18 en *Marcar los míos*, toca el 12, lo marca libre, ve que lo está para los tres y propone una cena de Navidad.

<img src="docs/gifs/quedadas.gif" width="300" alt="Marcar días libres y proponer una quedada">

### Botes

Cada bote es una **tarjeta** con lo que debes o te deben y quién está: tócala para cambiar, y el lápiz de la elegida la renombra. La última crea un bote, **privado** (cada uno solo ve sus gastos y lo que debe o le deben) o **público** (todos ven todo). Quien lo crea es admin: gestiona las personas y los admins, renombra, cambia la visibilidad y borra. Quién forma parte se ve en **Miembros** (plegado; tócalo para abrirlo); el icono de persona con un más abre el buscador para invitar a alguien.

- **Añadir gasto**: concepto, importe, fecha, quién pagó y reparto a **partes iguales** (todos o los que elijas), por **importes** o **por productos**. Lo edita o lo borra quien lo creó, quien pagó o un admin. Puedes adjuntar el **ticket** en PDF, JPEG o PNG (hasta 10 MB; cuenta en tu [almacenamiento](#almacenamiento)); para quitarlo, edita el gasto.
- **Ticket por productos**: en *Añadir gasto*, sube la foto y pulsa *Leer los precios con IA*. Revisa los productos, los precios y el total (puedes corregir, quitar o añadir, y *Separar en 3* una línea como «3 × Cerveza») y guarda. Después cada uno pulsa *Elegir lo mío* y marca sus productos; lo que marcan varios se divide entre ellos. **Ya se lo he pagado** deja tu parte saldada con quien pagó; **Apúntamelo, pago luego** la suma a tu saldo. Lo que nadie elige sigue a nombre de quien pagó. En un bote privado, estos tickets los ven todos, con quién eligió cada cosa. Los productos también se pueden escribir a mano.
- **Secciones**: un bote vacío solo muestra el botón para añadir el primer gasto. Después, **Saldos** (solo en botes públicos), **Gastos** y **Miembros** van cada uno en su tarjeta, con tu saldo, el total y el número de personas en la cabecera.
- **Cuadrar cuentas**: arriba, tu saldo y los pagos mínimos. *Marcar pagado* lo puede hacer quien paga, quien cobra o un admin, y se avisa. Para deshacerlo, borra el pago de la lista de gastos.
- **Añadir deudas de suscripción**: trae al bote los cargos sin pagar de tus productos (en Suscripciones quedan pagados; si borras el gasto, vuelven a quedar pendientes).
- **Salir del bote**: solo con el saldo a cero.

Ejemplo: bruno sube el ticket de la cena, revisa lo que leyó la IA y guarda; ana elige lo suyo y lo marca como pagado.

<img src="docs/gifs/ticket.gif" width="300" alt="Leer un ticket con IA y elegir lo tuyo">

Ejemplo: bruno apuntó la gasolina; ana añade la cena a partes iguales y marca lo que le paga carla.

<img src="docs/gifs/botes.gif" width="300" alt="Añadir un gasto a un bote y marcar un pago">

### Usuarios (admin)

`/admin` → **Usuarios** → *Crear usuario*, con su email: le llega una invitación y entra con él. Se pueden buscar y filtrar (los que deben, los administradores, los desactivados). El botón del sobre, al lado de cada usuario, le envía el **correo de bienvenida**: sirve para avisar a quien ya tenía cuenta y le acabas de poner el email. **Aviso a todos** envía un texto libre a toda la gente.

<img src="docs/gifs/crear-usuarios.gif" width="300" alt="El admin crea los usuarios bruno y carla">

Al tocar un usuario se abre su ficha, con todo lo suyo para verlo y corregirlo:

- **Cuenta**: nombre, email, foto, administrador, invitaciones, desactivar, enviarle un aviso y cerrar sus sesiones, passkeys y dispositivos con avisos.
- **Suscripciones** y **Cargos**: cuánto ha pagado y debe; marcar, desmarcar, corregir o condonar cualquier mes.
- **Botes y quedadas**: abre cada uno con permisos de administrador; en las quedadas también se corrigen sus días y votos.
- **Avisos**: invitaciones sin responder e historial.

Lo único que no ve es el archivo de la VPN.

<img src="docs/gifs/ficha-usuario.gif" width="300" alt="El admin corrige un cargo de carla y abre sus quedadas">

### Anunciar una versión

`/admin` → **Usuarios** → *Anunciar versión* enseña la última [release de GitHub](https://github.com/xaimepardal/colegas-app/releases) tal como se verá. Al confirmar, cada usuario ve las novedades una vez, al entrar. Despliega antes de anunciar. Si GitHub limita las consultas, configura [`GITHUB_TOKEN`](docs/cloudflare.md#2-configuración).

El texto se escribe en la release, con un apartado por idioma (sin apartados, todos ven el mismo texto):

```markdown
## Galego
### Botes
- **Tickets con IA:** fai unha foto e énchense os produtos e os prezos.

## Español
### Botes
- **Tickets con IA:** haz una foto y se rellenan los productos y los precios.

## English
### Pots
- **AI receipts:** take a photo and the items and prices fill in.
```

Admite títulos, listas, negrita, código y enlaces. Si lo corriges en GitHub después, vuelve a abrir *Anunciar versión* → *Actualizar el texto*; quien ya lo vio no lo verá otra vez.

<img src="docs/gifs/novidades.gif" width="300" alt="El admin anuncia una versión y ve el modal de novedades">

### Uso de la app

`/admin` → **Uso** enseña qué hace la gente en los últimos 7, 30 o 90 días:

- Personas activas, hasta dónde llegan al entrar y al empezar, y cuántas vuelven cada semana.
- De cada acción, cuántas veces se empieza, se acaba, se deshace o falla y con qué error; en rojo, donde se atascan. También lo que nadie usa.
- Al tocar una persona, todo lo que hizo, en orden y con la hora.

Se guardan la acción y el momento, nunca textos, importes ni a quién se busca, y todo queda en tu base de datos. El detalle dura un año; los totales sin nombres, siempre.

<img src="docs/gifs/uso.gif" width="300" alt="El admin mira el uso de la app y lo que hizo ana">

### Administración: denuncias, copias y ajustes

- **Denuncias**: *Retirar contenido* (borra el texto y la imagen o el ticket, no los importes), *He tomado medidas* (si ya has avisado o desactivado la cuenta) o *Sin medidas*. Se avisa a quien denunció.
- **Copias**: crear, descargar (`.json.gz`), restaurar (también desde un archivo) y borrar. Copia automática diaria a las 03:00.
- **Ajustes**: registro abierto (si lo cierras, solo los administradores crean cuentas) y los [límites](#límites).

<img src="docs/gifs/admin.gif" width="300" alt="Revisar una denuncia, crear una copia y cerrar el registro">

### Correos a los administradores

Cuando hay denuncias, cuentas eliminadas o registros nuevos, cada administrador recibe un correo en el email de su cuenta: solo cuántos hay, sin nombres, y un botón al panel. El primero sale en 5 minutos; los siguientes se agrupan, como mucho uno cada 3 horas (6 si hay dos administradores, etc.). De las denuncias llega además un aviso en la app en el momento.

### Límites

`/admin` → **Ajustes** muestra cuántos usuarios hay y cuánto espacio ocupan entre todos, y permite cambiar:

- **Máximo de usuarios** (64): al llegar, nadie más puede registrarse. Las cuentas que ya existen siguen entrando y los administradores pueden crear más.
- **Espacio total** (9 GB, por debajo de los 10 GB gratis de Cloudflare): al llenarse, nadie puede subir archivos.
- **Espacio por usuario** (128 MB).
- **Tickets leídos con IA** al día: en toda la app (100) y por usuario (5). Con 0 queda desactivado. Al llegar, o si se agota la cuota diaria gratis de Cloudflare, la app avisa de que la lectura está desactivada temporalmente y el gasto se escribe a mano.

Los administradores reciben un aviso cuando los usuarios o el espacio total llegan al 90 %.

<img src="docs/gifs/limites.gif" width="300" alt="El admin sube el máximo de usuarios y el espacio por usuario">

## Desplegar en Cloudflare

Cabe en el plan gratuito. Hacen falta Node 26, una cuenta de Cloudflare con tu dominio, [R2 activado](https://dash.cloudflare.com/?to=/:account/r2) (pide tarjeta, no cobra) y una cuenta de [Resend](https://resend.com) con el dominio verificado ([pasos](docs/cloudflare.md#email-resend-gratis-100-al-día)).

**1. Recursos en la UE** (la jurisdicción solo se elige al crearlos). Los ids que imprimen los dos primeros van en `apps/api/wrangler.jsonc`:

```sh
git clone https://github.com/xaimepardal/colegas-app.git && cd colegas-app && npm ci
npx wrangler login
npx wrangler d1 create colegas-app-eu --jurisdiction=eu         # → database_id
npx wrangler kv namespace create BACKUPS_EU --jurisdiction=eu   # → kv_namespaces.id
npx wrangler r2 bucket create colegas-app-files-eu --jurisdiction=eu
```

**2. Configuración propia**, también en `apps/api/wrangler.jsonc`: `routes` y `APP_ORIGIN` (tu dominio, también `site` en `apps/web/astro.config.mjs`), `MAIL_FROM` (remitente del dominio verificado en Resend) y `VAPID_PUBLIC_KEY` (la de `npm run vapid`, o vacía para no tener push).

**3. Secretos, responsable de la privacidad, tablas y despliegue**:

```sh
openssl rand -hex 32 > ~/colegas-secret.txt     # guárdalo fuera del repo
npx wrangler secret put COLEGAS_SECRET --config apps/api/wrangler.jsonc < ~/colegas-secret.txt   # crea el Worker si no existe
npx wrangler secret put RESEND_API_KEY --config apps/api/wrangler.jsonc
npm run vapid      # opcional, push: dice cómo guardar VAPID_PRIVATE_KEY y VAPID_SUBJECT
# salen en /privacidade; sin ellos el despliegue falla (el archivo no va al repo)
printf 'PRIVACY_CONTROLLER="Nombre Apellidos"\nPRIVACY_EMAIL=privacy@example.com\n' > apps/web/.env
npm run db:migrate:remote
npm run deploy
```

**Entra en tu dominio y regístrate enseguida**: el primero es el admin.

Redesplegar:

```sh
git pull && npm ci && npm run check
npm run db:migrate:remote    # siempre antes del deploy (no hace nada si no hay migraciones nuevas)
npm run deploy
```

Volver a la versión anterior del código: `npx wrangler rollback --config apps/api/wrangler.jsonc` (no deshace migraciones). Más detalle en [docs/cloudflare.md](docs/cloudflare.md).

## App Android

La app es una [TWA](https://developer.chrome.com/docs/android/trusted-web-activity): un APK mínimo que abre la web en Chrome a pantalla completa, con los avisos push como de Colegas. Se genera con [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap) (pide JDK 17 y Android SDK y ofrece descargarlos). El proyecto va en `android/`, fuera del repo.

```sh
npm i -g @bubblewrap/cli
mkdir android && cd android
bubblewrap init --manifest https://colegasapp.com/manifest.webmanifest
#   Application ID = ANDROID_PACKAGE de apps/api/wrangler.jsonc; notificaciones: sí.
#   Crea android.keystore: guárdalo (y las contraseñas) fuera del repo; sin él no hay actualizaciones.
bubblewrap build                # app-release-bundle.aab (Play) y app-release-signed.apk (probar)
keytool -list -v -keystore android.keystore -alias android | grep SHA256
```

Para que no salga la barra de URL, el Worker sirve `/.well-known/assetlinks.json` con las huellas del certificado: la de tu clave y la de Google Play (*Play Console → Prueba y publicación → Integridad de la app → Firma de apps*), separadas por comas:

```sh
npx wrangler secret put ANDROID_CERT_SHA256 --config apps/api/wrangler.jsonc   # AA:BB:…,CC:DD:…
```

**Sin Google Play**: sube el APK firmado a una [release](https://github.com/xaimepardal/colegas-app/releases) y quien la quiera lo descarga y permite instalar apps de ese origen. Basta con la huella de tu clave. El APK no se actualiza solo (el contenido sí, que es la web), y para pasar a la versión de Play (otra firma) hay que desinstalarla antes.

```sh
gh release create android-v1 app-release-signed.apk --repo xaimepardal/colegas-app --title "Android v1"
```

**Con Google Play**: en la ficha, política de privacidad en `/privacidade` y eliminación de la cuenta en `/eliminar-conta`.

Nuevas versiones: `bubblewrap update && bubblewrap build` (sube el `versionCode`). Solo hace falta si cambian el manifest o los iconos; el resto se actualiza con la web.

## Copias de seguridad

- **Web** (`/admin` → Copias): ver [arriba](#administración-denuncias-copias-y-ajustes). Antes de restaurar se guarda una copia del estado actual; después todos vuelven a entrar. No incluyen imágenes (límite de CPU del plan gratuito); al restaurar se conservan las actuales. Ninguna se guarda más de 30 días.
- **Terminal** (copia completa):
  ```sh
  npx wrangler d1 export colegas-app-eu --remote --output colegas-$(date +%F).sql --config apps/api/wrangler.jsonc
  ```
- **Emergencia** (D1 Time Travel, hasta 7 días):
  ```sh
  npx wrangler d1 time-travel restore colegas-app-eu --timestamp=2026-12-09T10:00:00Z --config apps/api/wrangler.jsonc
  ```

Guarda `COLEGAS_SECRET` aparte de las copias, por ejemplo en un gestor de contraseñas: sin él, las VPN de una copia no se pueden leer, y quien tenga las dos cosas puede descifrarlas.

## Administración por terminal

```sh
npm run admin -- set-email <usuario> <email>   # también cierra sus sesiones y borra sus passkeys
npm run admin -- make-admin <usuario>
npm run admin -- disable|enable <usuario>
```

`--local` actúa sobre la base de datos de desarrollo. Todo esto también se hace desde `/admin`.

## Desarrollo

### Arrancar en local

`wrangler dev` simula Workers, D1, KV y R2 en local (miniflare): no hace falta `wrangler login` ni cuenta. Requiere Node 26 (`nvm install` lee `.nvmrc`).

```sh
git clone https://github.com/xaimepardal/colegas-app.git && cd colegas-app
npm ci
cp apps/api/.dev.vars.example apps/api/.dev.vars
sed -i "s/^COLEGAS_SECRET=.*/COLEGAS_SECRET=$(openssl rand -hex 32)/" apps/api/.dev.vars   # macOS: sed -i ''
npm run dev          # migraciones locales + API :8787 + web :4321 con recarga en caliente
```

Abre http://localhost:4321 y regístrate: eres el admin. Para probar como otra persona, regístrate con otro email en una ventana privada. Los emails no se envían: salen en la consola de `npm run dev`.

| Para… | Haz… |
|---|---|
| Tener deudas sin esperar meses | En el detalle → *Añadir meses anteriores* |
| Ejecutar el cron (cargos, avisos, copia) | `curl http://localhost:8787/cdn-cgi/local/scheduled` |
| Probar los avisos push | `npm run vapid`, pega las claves en `apps/api/.dev.vars` y reinicia; activa los avisos en el perfil (push funciona en `localhost`) |
| Probar como en producción (service worker y `_headers`, un solo puerto) | `npm run build && npx wrangler dev --local --infer-origin-from-routes=false --config apps/api/wrangler.jsonc` → :8787 |
| Empezar de cero | `rm -rf apps/api/.wrangler/state` |
| No enviar telemetría de wrangler | `export WRANGLER_SEND_METRICS=false` |

Los IDs de `apps/api/wrangler.jsonc` solo se usan al desplegar; en local se ignoran.

### Estructura

- `packages/shared`: tipos de la API y reglas de dominio puras, comunes a la API y a la web.
- `apps/api`: el Worker. `core/` (cuentas, avisos, copias…) y `modules/` (`subs`, `pots`, `meetups`).
- `apps/web`: Astro estático, con la misma división.
- `scripts/`: desarrollo, administración, claves VAPID y GIFs.

Un módulo solo importa del núcleo, de los contratos y de sí mismo; lo comprueba un test. Más en [docs/arquitectura.md](docs/arquitectura.md).

### Tests

```sh
npm run check                                            # typecheck y todos los tests
node --test apps/api/src/modules/pots/pots.test.ts       # solo un archivo
npm run build                                            # también falla si falta o sobra una traducción
```

Los de la API llaman a `createApp().fetch()` con un D1 en memoria: no necesitan `npm run dev`.

### Cambios habituales

- **Regla de negocio**: actualiza su regla numerada en [docs/reglas.md](docs/reglas.md).
- **Texto**: se escribe en gallego, con `tr('…')` en la web y `msg('…')` en la API, y se traduce en el `i18n.ts` del módulo como `'texto': ['español', 'inglés']` ([Idiomas](docs/arquitectura.md#idiomas)).
- **Base de datos**: nueva `apps/api/migrations/00NN_*.sql` (nunca edites una ya aplicada) y sube `SCHEMA_MIGRATION` en `apps/api/src/schema.ts`. Las tablas y columnas nuevas se declaran también en el `index.ts` del módulo (o en `core/backup.ts`), para que entren en las copias, y `upgradeBackup` adapta las copias anteriores ([Migraciones](docs/datos.md#migraciones)).
- **Módulo nuevo**: [pasos](docs/arquitectura.md#módulos).
- **Funcionalidad visible**: actualiza su sección en los tres README y su GIF.

### Contribuir

Rama desde `main` y pull request. La CI ejecuta `npm run check`, el build y un despliegue en seco. El repo es público: nada de datos personales ni secretos.

### GIFs del README

Los graba [`scripts/gifs.mjs`](scripts/gifs.mjs) con Playwright contra `npm run dev` con la BD vacía (requiere `ffmpeg`). Los tres README los comparten:

```sh
rm -rf apps/api/.wrangler/state && npm run dev
npm i --no-save playwright && npx playwright install chromium
node scripts/gifs.mjs              # todos; o solo algunos: node scripts/gifs.mjs pagos vpn
node scripts/landing.mjs           # imágenes de la portada (apps/web/public/landing), también con la BD vacía
```

## Licencia

Copyright (C) 2026 Xaime Pardal. [AGPL-3.0](LICENSE): quien distribuya la app o la ofrezca como servicio con sus cambios tiene que publicar el código bajo la misma licencia.

Icono 🤙: [Twemoji](https://github.com/jdecked/twemoji) ([CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
