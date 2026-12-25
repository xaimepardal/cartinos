# Colegas

[English](README.md) · [Español](README.es.md) · **Galego**

Gastos recorrentes compartidos (Disney+, Netflix, Prime Video…): quen paga, canto lle debe cada un e que meses faltan. E **quedadas**: calendarios compartidos para atopar un día libre para todos. E **botes**: gastos dun grupo (viaxes, ceas) e quen lle debe a quen co mínimo de pagamentos. PWA en galego, español e inglés, sen contrasinais: éntrase co email ou cunha passkey.

[![Convídame a un café en Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/xaimepardal)

Cloudflare Workers + D1 + KV + R2 e web estática con Astro, sen frameworks de UI. Funciona enteira en local, sen conta de Cloudflare. Documentación técnica en [docs/](docs/README.md); regras de dominio en [docs/reglas.md](docs/reglas.md).

- [Instrucións de uso](#instrucións-de-uso)
- [Despregar en Cloudflare](#despregar-en-cloudflare) · [App Android](#app-android)
- [Copias de seguridade](#copias-de-seguridade) · [Administración por terminal](#administración-por-terminal)
- [Desenvolvemento](#desenvolvemento): [arrancar en local](#arrancar-en-local) · [estrutura](#estrutura) · [tests](#tests) · [cambios habituais](#cambios-habituais) · [contribuír](#contribuír) · [GIFs](#gifs-do-readme)

## Instrucións de uso

A app ten tres seccións no menú ☰ (arriba, en pantallas anchas): **Subscricións** (o inicio), **Quedadas** e **Botes**. Na barra están o tema claro ou escuro, os avisos e o teu perfil.

- **Conta**: [entrar](#entrar-e-crear-a-conta) · [instalar no móbil](#instalar-no-móbil) · [invitacións](#invitacións-e-privacidade) · [avisos e perfil](#avisos-e-perfil) · [almacenamento](#almacenamento) · [idiomas](#idiomas) · [sen conexión](#sen-conexión) · [denunciar e bloquear](#denunciar-e-bloquear)
- **Subscricións**: [crear](#crear-un-produto-e-repartilo) · [editar, prezo e arquivar](#editar-cambiar-o-prezo-e-arquivar) · [pagos](#pagos-propietario) · [participante](#participante-débeda-e-pagos-por-adiantado) · [meses anteriores](#meses-anteriores-e-correccións) · [administradores](#administradores-da-subscrición) · [VPN](#vpn-wireguard) · [resumo](#resumo-persoal)
- **Grupos**: [quedadas](#quedadas) · [botes](#botes)
- **Administrador da app**: [usuarios](#usuarios-admin) · [anunciar unha versión](#anunciar-unha-versión) · [uso](#uso-da-app) · [denuncias, copias e axustes](#administración-denuncias-copias-e-axustes) · [límites](#límites)

### Entrar e crear a conta

[colegasapp.com](https://colegasapp.com) explica que fai a app; **Entrar** ou **Crear unha conta** leva ao formulario (a app instalada ábreo directamente). Escribes o teu email e chega un **código de 6 cifras** e unha **ligazón** (en Android abre a app). Se é a primeira vez, escolles o nome de usuario e aceptas as [condicións de uso](https://colegasapp.com/condicions). Despois podes crear unha **passkey** para entrar coa pegada, a cara ou o PIN. A sesión queda aberta ata que a peches. O código vale 10 minutos. Calquera pode rexistrarse e só xestiona o seu; **o primeiro usuario é o administrador**.

<img src="docs/gifs/primer-acceso.gif" width="300" alt="Rexistro co código recibido por email">

### Instalar no móbil

Colegas instálase dende o navegador e queda como unha app máis:

- **Android** (Chrome): menú ⋮ → *Engadir á pantalla de inicio* → *Instalar*.
- **iPhone** (Safari): Compartir → *Engadir á pantalla de inicio*. Sen isto non chegan os avisos push.

### Invitacións e privacidade

Para engadir a alguén a un produto, calendario ou bote hai que escribir o seu **nome de usuario completo**, e non entra ata que **acepta** a invitación en Avisos (tamén pode rexeitala). Mentres, quen invita veo como *Pendente de aceptar* e pode cancelala; nun produto non se lle cobra nada, e se cambia a súa parte recibe unha invitación nova.

Se aínda non ten conta ou non sabes o seu nome, **invita cunha ligazón ou QR**: en *Engadir persoa* (botes e quedadas) ou en *Invitar* (subscricións, escollendo a parte que pagará). Mándaslla, a persoa rexístrase e acepta. Vale 7 días para calquera que a teña, e pódese desactivar antes.

<img src="docs/gifs/enlace.gif" width="300" alt="ana invita a un bote cunha ligazón e dora rexístrase con ela e acepta">

Perfil → Privacidade → **Non recibir invitacións**: non apareces nas buscas e ninguén pode invitarte. Segues no que xa participas.

Aí mesmo, **Rexistrar o meu uso** permite apagar o [rexistro de uso](#uso-da-app) e borrar o gardado.

<img src="docs/gifs/invitaciones.gif" width="300" alt="bruno acepta a invitación a Netflix e desactiva as invitacións no perfil">

### Avisos e perfil

A campá mostra as invitacións pendentes e o historial: días de pagamento, invitacións e todo o que fan os demais nas túas subscricións, quedadas e botes (pagos, gastos, votos, días marcados, cambios…). Varias accións seguidas da mesma persoa xúntanse nun só aviso aos 10 minutos, e nun bote privado só che chega o que che toca. Con push activado (Perfil → *Avisos neste dispositivo*) chegan tamén ao móbil, incluído o aviso do **día de pagamento**. En iPhone hai que [instalala](#instalar-no-móbil) antes.

En Perfil → *Configurar notificacións* escolles, tipo a tipo, cales che chegan; os que desactives quedan no historial, sen avisarte.

No perfil: foto, nome de usuario, [almacenamento usado](#almacenamento), email, [idioma](#idiomas), passkeys, axuda e soporte (o email ao que escribir), pechar a sesión (aquí ou nos demais dispositivos) e **eliminar a conta**: bórranse os teus datos, arquívanse as túas subscricións e os pagos compartidos quedan para os demais como «Usuario eliminado». Abaixo de todo, o logo de GitHub abre este repositorio e a cunca leva a [Ko-fi](https://ko-fi.com/xaimepardal), por se queres convidar a un café.

<img src="docs/gifs/avisos-perfil.gif" width="300" alt="Historial de avisos, perfil, configurar notificacións e tema escuro">

### Almacenamento

Cada usuario ten **128 MB** ([axustable](#límites)) para a súa foto, as imaxes dos seus produtos e os tickets que sobe aos botes. O perfil mostra canto leva usado; ao chegar ao límite non se pode subir nada máis ata borrar algo (nun ticket: editar o gasto → *Quitar o ticket*).

<img src="docs/gifs/almacenamento.gif" width="300" alt="ana mira o almacenamento usado no perfil e libera espazo quitando un ticket">

### Idiomas

Galego, español e inglés. A app sae no idioma do móbil (en inglés se non é ningún dos tres). En Perfil → *Idioma* podes escoller outro, que manda en todos os teus dispositivos e tamén nos avisos e nos emails.

<img src="docs/gifs/idiomas.gif" width="300" alt="ana cambia o idioma a inglés no perfil">

### Sen conexión

Colegas necesita internet. Se a abres sen conexión, sae unha pantalla cun botón para tentalo de novo, e volve soa cando hai rede. Se se corta mentres a usas, avísate unha barra arriba.

<img src="docs/gifs/sen-conexion.gif" width="300" alt="Córtase a rede, sae o aviso e a pantalla Necesitas internet, e a app volve ao recuperala">

### Denunciar e bloquear

A bandeira <kbd>⚑</kbd> dun produto, calendario, quedada, bote, gasto ou persoa abre a **denuncia**: escolles o motivo e chégalles aos administradores, que a revisan en `/admin` → **Denuncias**. Avísante do resultado e a outra persoa non sabe quen foi.

Dende aí ou en Perfil → Privacidade → **Persoas bloqueadas** podes **bloquear** a alguén: ningún dos dous poderá buscar nin invitar ao outro. O que xa compartides segue igual.

<img src="docs/gifs/denuncias.gif" width="300" alt="carla denuncia un gasto dun bote e bloquea a quen o apuntou">

### Crear un produto e repartilo

Botón **+** na lista. Nome, imaxe (opcional), prezo mensual, día de pagamento (1–31) e participantes, cada un cunha parte **fixa** (€) ou en **porcentaxe**. A túa parte é o que sobra.

Ao engadir xente, a parte proponse **a partes iguais** contigo (ata que a cambies a man). **Repartir a partes iguais** volve igualar a todos, útil ao meter alguén nun produto xa creado.

Exemplo: *Netflix 17,99 €, día 15; bruno e carla* → ao aceptar, cada un debe 5,99 € ao mes (ou 33,33 %) e a túa parte é 6,01 €.

Cada mes, ao chegar o día de pagamento, xérase o cargo de cada participante. Na lista, cada tarxeta di canto debes ou che deben e desde cando.

<img src="docs/gifs/crear-producto.gif" width="300" alt="Crear Netflix e repartilo a partes iguais">

### Editar, cambiar o prezo e arquivar

No detalle dun produto, os seus administradores teñen:

- **Editar**: nome, imaxe, prezo, día de pagamento, participantes e partes. Se cambias o prezo, escolles **desde que mes** rexe; os meses pasados non cambian. Para cancelar un cambio programado, garda o prezo anterior desde ese mesmo mes. O *Historial de prezos* está ao final do detalle.
- **Arquivar**: deixa de xerar cargos; o que xa se debe segue pendente. Sen débedas, desaparece da lista, pero segue en Perfil → *O teu resumo*.
- **Desarquivar**: volve cobrar desde o próximo día de pagamento, sen os meses arquivados.
- **Eliminar definitivamente**: só arquivado, sen débedas nin saldo por devolver; hai que escribir o seu nome.

Exemplo: *Netflix sobe a 19,99 €* → Editar, prezo novo e o mes desde o que se aplica; avísase a quen lle cambia a parte.

<img src="docs/gifs/editar-producto.gif" width="300" alt="Subir o prezo de Netflix, arquivalo e desarquivalo">

### Pagos (propietario)

No detalle do produto vese, por persoa, que meses debe e **desde cando non paga** (*«Non paga dende agosto de 2026 · 4 meses · 18,00 €»*). Marca un mes coa caixa ou todo con **Marcar todo**. Pódese desmarcar (con confirmación); un participante, só os pagos que marcou el.

<img src="docs/gifs/pagos.gif" width="300" alt="Marcar un mes e todo o pendente como pagado">

### Participante: débeda e pagos por adiantado

Cada participante ve só a súa parte, nunca a dos demais. Pode marcar os seus pagos ou **Pagar por adiantado**: por meses (1, 3, 6, 12 ou *ata…*) ou por importe (cobre a débeda máis antiga, despois meses enteiros, e o resto queda **a favor** e cobre os seguintes cargos). Se deixa a subscrición ou se arquiva, o que sobre aparece **a devolver**, e o propietario pulsa *Marcar como devolto* cando llo devolva.

<img src="docs/gifs/participante.gif" width="300" alt="bruno paga 3 meses por adiantado">

### Meses anteriores e correccións

Se alguén xa debía de antes de usar a app: **Engadir meses anteriores** (rango de meses e importe). Calquera mes sen pagar pódese corrixir co lapis; **0 = condonar**.

<img src="docs/gifs/meses-anteriores.gif" width="300" alt="Engadir xullo–setembro e condonar xullo">

### Administradores da subscrición

Quen a crea é o administrador inicial. No detalle, en **Membros** (pregado; tócao para abrilo), pode facer admin a outros participantes: editan a subscrición, xestionan os pagos e poñen as VPN coma el. A débeda segue sendo con quen a creou.

<img src="docs/gifs/administradores.gif" width="300" alt="Facer admin a bruno e subirlle a VPN">

### VPN WireGuard

En cada subscrición, os administradores soben un `.conf` a cada persoa (gárdase cifrado, pero quen aloxa a app ten a clave) con notas e ligazóns opcionais. Cadaquén descarga o seu ou escanea o QR no detalle da subscrición.

<img src="docs/gifs/vpn.gif" width="300" alt="QR da VPN no detalle da subscrición">

### Resumo persoal

Perfil → **O teu resumo**: por servizo, canto pagaches, canto debes, canto che custou como propietario e que peso ten no teu gasto total.

<img src="docs/gifs/resumen.gif" width="300" alt="Resumo persoal">

### Quedadas

Cada calendario é unha **tarxeta** coa súa próxima quedada e quen está: tócaa para cambiar, desliza para ver máis, e a última crea un novo. O lapis da elixida renoméaa. Quen o crea é admin: invita ou quita persoas, nomea outros admins, renomea e borra. Calquera pode saír. Quen forma parte vese en **Membros** (pregado; tócao para abrilo); a icona de persoa cun máis abre o buscador para invitar a alguén.

- **Cambiar de mes**: coas frechas, ou toca o nome do mes para saltar a calquera mes e ano.
- **Marcar os teus días**: *Marcar os meus* para varios seguidos, ou toca un día. Libre, ocupado ou sen marcar (indiferente).
- **Todos**: verde se ninguén está ocupado (máis forte se todos están libres), laranxa se alguén o está.
- **Filtrar**: os días dunha persoa, ou os libres para todas as que escollas.
- **Propoñer unha quedada**: toca un día, ponlle título e avísase a todos; o día queda raiado e cada un vota Si ou Non. Pode borrala quen a propuxo ou un admin.

Exemplo: bruno e carla xa marcaron o mes seguinte; ana marca o 5 e o 18 en *Marcar os meus*, toca o 12, márcao libre, ve que o está para os tres e propón *Cea de Nadal*.

<img src="docs/gifs/quedadas.gif" width="300" alt="Marcar días libres e propoñer unha quedada">

### Botes

Cada bote é unha **tarxeta** co que debes ou che deben e quen está: tócaa para cambiar, e o lapis da elixida renoméaa. A última crea un bote, **privado** (cada un só ve os seus gastos e o que debe ou lle deben) ou **público** (todos ven todo). Quen o crea é admin: xestiona as persoas e os admins, renomea, cambia a visibilidade e borra. Quen forma parte vese en **Membros** (pregado; tócao para abrilo); a icona de persoa cun máis abre o buscador para invitar a alguén.

- **Engadir gasto**: concepto, importe, data, quen pagou e reparto a **partes iguais** (todos ou os que escollas), por **importes** ou **por produtos**. Edítao ou bórrao quen o creou, quen pagou ou un admin. Podes achegar o **ticket** en PDF, JPEG ou PNG (ata 10 MB; conta no teu [almacenamento](#almacenamento)); para quitalo, edita o gasto.
- **Ticket por produtos**: en *Engadir gasto*, sube a foto e preme *Ler os prezos con IA*. Revisa os produtos, os prezos e o total (podes corrixir, quitar ou engadir, e *Separar en 3* unha liña como «3 × Cervexa») e garda. Despois cadaquén preme *Escoller o meu* e marca os seus produtos; o que marcan varios divídese entre eles. **Xa llo paguei** deixa a túa parte saldada con quen pagou; **Apúntamo, pago logo** súmaa ao teu saldo. O que ninguén escolle segue a nome de quen pagou. Nun bote privado, estes tickets venos todos, con quen escolleu cada cousa. Os produtos tamén se poden escribir á man.
- **Seccións**: un bote baleiro só amosa o botón para engadir o primeiro gasto. Despois, **Saldos** (só nos botes públicos), **Gastos** e **Membros** van cada un na súa tarxeta, co teu saldo, o total e o número de persoas na cabeceira.
- **Cadrar contas**: arriba, o teu saldo e os pagamentos mínimos. *Marcar pagado* pódeo facer quen paga, quen cobra ou un admin, e avísase. Para desfacelo, borra o pagamento da lista de gastos.
- **Engadir débedas de subscrición**: trae ao bote os cargos sen pagar dos teus produtos (en Subscricións quedan pagados; se borras o gasto, volven quedar pendentes).
- **Saír do bote**: só co saldo a cero.

Exemplo: bruno sube o ticket da cea, revisa o que leu a IA e garda; ana escolle o seu e márcao como pagado.

<img src="docs/gifs/ticket.gif" width="300" alt="Ler un ticket con IA e escoller o teu">

Exemplo: bruno apuntou a gasolina; ana engade a cea a partes iguais e marca o que lle paga carla.

<img src="docs/gifs/botes.gif" width="300" alt="Engadir un gasto a un bote e marcar un pagamento">

### Usuarios (admin)

`/admin` → **Usuarios** → *Crear usuario*, co seu email: chégalle unha invitación e entra con el. Pódense buscar e filtrar (os que deben, os administradores, os desactivados). O botón do sobre, ao lado de cada usuario, envíalle o **correo de benvida**: serve para avisar a quen xa tiña conta e lle acabas de poñer o email. **Aviso a todos** envía un texto libre a toda a xente.

<img src="docs/gifs/crear-usuarios.gif" width="300" alt="O admin crea os usuarios bruno e carla">

Ao tocar un usuario ábrese a súa ficha, con todo o seu para velo e corrixilo:

- **Conta**: nome, email, foto, administrador, invitacións, desactivar, enviarlle un aviso e pechar as súas sesións, passkeys e dispositivos con avisos.
- **Subscricións** e **Cargos**: canto pagou e debe; marcar, desmarcar, corrixir ou condonar calquera mes.
- **Botes e quedadas**: abre cada un con permisos de administrador; nas quedadas tamén se corrixen os seus días e votos.
- **Avisos**: invitacións sen responder e historial.

O único que non ve é o ficheiro da VPN.

<img src="docs/gifs/ficha-usuario.gif" width="300" alt="O admin corrixe un cargo de carla e abre as súas quedadas">

### Anunciar unha versión

`/admin` → **Usuarios** → *Anunciar versión* ensina a última [release de GitHub](https://github.com/xaimepardal/colegas-app/releases) tal como se verá. Ao confirmar, cada usuario ve as novidades unha vez, ao entrar. Desprega antes de anunciar. Se GitHub limita as consultas, configura [`GITHUB_TOKEN`](docs/cloudflare.md#2-configuración).

O texto escríbese na release, cun apartado por idioma (sen apartados, todos ven o mesmo texto):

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

Admite títulos, listas, negriña, código e ligazóns. Se o corrixes en GitHub despois, volve abrir *Anunciar versión* → *Actualizar o texto*; quen xa o viu non o verá outra vez.

<img src="docs/gifs/novidades.gif" width="300" alt="O admin anuncia unha versión e ve o modal de novidades">

### Uso da app

`/admin` → **Uso** ensina que fai a xente nos últimos 7, 30 ou 90 días:

- Persoas activas, ata onde chegan ao entrar e ao empezar, e cantas volven cada semana.
- De cada acción, cantas veces se empeza, se acaba, se desfai ou falla e con que erro; en vermello, onde se atascan. Tamén o que ninguén usa.
- Ao tocar unha persoa, todo o que fixo, en orde e coa hora.

Gárdanse a acción e o momento, nunca textos, importes nin a quen se busca, e todo queda na túa base de datos. O detalle dura un ano; os totais sen nomes, sempre.

<img src="docs/gifs/uso.gif" width="300" alt="O admin mira o uso da app e o que fixo ana">

### Administración: denuncias, copias e axustes

- **Denuncias**: *Retirar contido* (borra o texto e a imaxe ou o ticket, non os importes), *Tomei medidas* (se xa avisaches ou desactivaches a conta) ou *Sen medidas*. Avísase a quen denunciou.
- **Copias**: crear, descargar (`.json.gz`), restaurar (tamén dende un ficheiro) e borrar. Copia automática diaria ás 03:00.
- **Axustes**: rexistro aberto (se o pechas, só os administradores crean contas) e os [límites](#límites).

<img src="docs/gifs/admin.gif" width="300" alt="Revisar unha denuncia, crear unha copia e pechar o rexistro">

### Correos aos administradores

Cando hai denuncias, contas eliminadas ou rexistros novos, cada administrador recibe un correo no email da súa conta: só cantos hai, sen nomes, e un botón ao panel. O primeiro sae en 5 minutos; os seguintes agrúpanse, como moito un cada 3 horas (6 se hai dous administradores, etc.). Das denuncias chega ademais un aviso na app no momento.

### Límites

`/admin` → **Axustes** mostra cantos usuarios hai e canto espazo ocupan entre todos, e permite cambiar:

- **Máximo de usuarios** (64): ao chegar, ninguén máis pode rexistrarse. As contas que xa existen seguen entrando e os administradores poden crear máis.
- **Espazo total** (9 GB, por debaixo dos 10 GB gratis de Cloudflare): ao encherse, ninguén pode subir ficheiros.
- **Espazo por usuario** (128 MB).
- **Tickets lidos con IA** ao día: en toda a app (100) e por usuario (5). Con 0 queda desactivado. Ao chegar, ou se se esgota a cota diaria gratis de Cloudflare, a app avisa de que a lectura está desactivada temporalmente e o gasto escríbese á man.

Os administradores reciben un aviso cando os usuarios ou o espazo total chegan ao 90 %.

<img src="docs/gifs/limites.gif" width="300" alt="O admin sobe o máximo de usuarios e o espazo por usuario">

## Despregar en Cloudflare

Cabe no plan gratuíto. Fan falta Node 26, unha conta de Cloudflare co teu dominio, [R2 activado](https://dash.cloudflare.com/?to=/:account/r2) (pide tarxeta, non cobra) e unha conta de [Resend](https://resend.com) co dominio verificado ([pasos](docs/cloudflare.md#email-resend-gratis-100-al-día)).

**1. Recursos na UE** (a xurisdición só se escolle ao crealos). Os ids que imprimen os dous primeiros van en `apps/api/wrangler.jsonc`:

```sh
git clone https://github.com/xaimepardal/colegas-app.git && cd colegas-app && npm ci
npx wrangler login
npx wrangler d1 create colegas-app-eu --jurisdiction=eu         # → database_id
npx wrangler kv namespace create BACKUPS_EU --jurisdiction=eu   # → kv_namespaces.id
npx wrangler r2 bucket create colegas-app-files-eu --jurisdiction=eu
```

**2. Configuración propia**, tamén en `apps/api/wrangler.jsonc`: `routes` e `APP_ORIGIN` (o teu dominio, tamén `site` en `apps/web/astro.config.mjs`), `MAIL_FROM` (remitente do dominio verificado en Resend) e `VAPID_PUBLIC_KEY` (a de `npm run vapid`, ou baleira para non ter push).

**3. Segredos, responsable da privacidade, táboas e despregue**:

```sh
openssl rand -hex 32 > ~/colegas-secret.txt     # gárdao fóra do repo
npx wrangler secret put COLEGAS_SECRET --config apps/api/wrangler.jsonc < ~/colegas-secret.txt   # crea o Worker se non existe
npx wrangler secret put RESEND_API_KEY --config apps/api/wrangler.jsonc
npm run vapid      # opcional, push: di como gardar VAPID_PRIVATE_KEY e VAPID_SUBJECT
# saen en /privacidade; sen eles o despregue falla (o ficheiro non vai ao repo)
printf 'PRIVACY_CONTROLLER="Nome Apelidos"\nPRIVACY_EMAIL=privacy@example.com\n' > apps/web/.env
npm run db:migrate:remote
npm run deploy
```

**Entra no teu dominio e rexístrate de seguida**: o primeiro é o admin.

Redespregar:

```sh
git pull && npm ci && npm run check
npm run db:migrate:remote    # sempre antes do deploy (non fai nada se non hai migracións novas)
npm run deploy
```

Volver á versión anterior do código: `npx wrangler rollback --config apps/api/wrangler.jsonc` (non desfai migracións). Máis detalle en [docs/cloudflare.md](docs/cloudflare.md).

## App Android

A app é unha [TWA](https://developer.chrome.com/docs/android/trusted-web-activity): un APK mínimo que abre a web en Chrome a pantalla completa, cos avisos push como de Colegas. Xérase con [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap) (pide JDK 17 e Android SDK e ofrece descargalos). O proxecto vai en `android/`, fóra do repo.

```sh
npm i -g @bubblewrap/cli
mkdir android && cd android
bubblewrap init --manifest https://colegasapp.com/manifest.webmanifest
#   Application ID = ANDROID_PACKAGE de apps/api/wrangler.jsonc; notificacións: si.
#   Crea android.keystore: gárdao (e os contrasinais) fóra do repo; sen el non hai actualizacións.
bubblewrap build                # app-release-bundle.aab (Play) e app-release-signed.apk (probar)
keytool -list -v -keystore android.keystore -alias android | grep SHA256
```

Para que non saia a barra de URL, o Worker serve `/.well-known/assetlinks.json` coas pegadas do certificado: a da túa clave e a de Google Play (*Play Console → Proba e publicación → Integridade da app → Sinatura de apps*), separadas por comas:

```sh
npx wrangler secret put ANDROID_CERT_SHA256 --config apps/api/wrangler.jsonc   # AA:BB:…,CC:DD:…
```

**Sen Google Play**: sube o APK asinado a unha [release](https://github.com/xaimepardal/colegas-app/releases) e quen a queira descárgao e permite instalar apps desa orixe. Abonda coa pegada da túa clave. O APK non se actualiza só (o contido si, que é a web), e para pasar á versión de Play (outra sinatura) hai que desinstalala antes.

```sh
gh release create android-v1 app-release-signed.apk --repo xaimepardal/colegas-app --title "Android v1"
```

**Con Google Play**: na ficha, política de privacidade en `/privacidade` e eliminación da conta en `/eliminar-conta`.

Novas versións: `bubblewrap update && bubblewrap build` (sobe o `versionCode`). Só fai falta se cambian o manifest ou as iconas; o resto actualízase coa web.

## Copias de seguridade

- **Web** (`/admin` → Copias): ver [arriba](#administración-denuncias-copias-e-axustes). Antes de restaurar gárdase unha copia do estado actual; despois todos volven entrar. Non inclúen imaxes (límite de CPU do plan gratuíto); ao restaurar consérvanse as actuais. Ningunha se garda máis de 30 días.
- **Terminal** (copia completa):
  ```sh
  npx wrangler d1 export colegas-app-eu --remote --output colegas-$(date +%F).sql --config apps/api/wrangler.jsonc
  ```
- **Emerxencia** (D1 Time Travel, ata 7 días):
  ```sh
  npx wrangler d1 time-travel restore colegas-app-eu --timestamp=2026-12-09T10:00:00Z --config apps/api/wrangler.jsonc
  ```

Garda `COLEGAS_SECRET` á parte das copias, por exemplo nun xestor de contrasinais: sen el, as VPN dunha copia non se poden ler, e quen teña as dúas cousas pode descifralas.

## Administración por terminal

```sh
npm run admin -- set-email <usuario> <email>   # tamén pecha as súas sesións e borra as súas passkeys
npm run admin -- make-admin <usuario>
npm run admin -- disable|enable <usuario>
```

`--local` actúa sobre a base de datos de desenvolvemento. Todo isto tamén se fai desde `/admin`.

## Desenvolvemento

### Arrancar en local

`wrangler dev` simula Workers, D1, KV e R2 en local (miniflare): non fai falta `wrangler login` nin conta. Require Node 26 (`nvm install` le `.nvmrc`).

```sh
git clone https://github.com/xaimepardal/colegas-app.git && cd colegas-app
npm ci
cp apps/api/.dev.vars.example apps/api/.dev.vars
sed -i "s/^COLEGAS_SECRET=.*/COLEGAS_SECRET=$(openssl rand -hex 32)/" apps/api/.dev.vars   # macOS: sed -i ''
npm run dev          # migracións locais + API :8787 + web :4321 con recarga en quente
```

Abre http://localhost:4321 e rexístrate: es o admin. Para probar como outra persoa, rexístrate con outro email nunha xanela privada. Os emails non se envían: saen na consola de `npm run dev`.

| Para… | Fai… |
|---|---|
| Ter débedas sen esperar meses | No detalle → *Engadir meses anteriores* |
| Executar o cron (cargos, avisos, copia) | `curl http://localhost:8787/cdn-cgi/local/scheduled` |
| Probar os avisos push | `npm run vapid`, pega as claves en `apps/api/.dev.vars` e reinicia; activa os avisos no perfil (push funciona en `localhost`) |
| Probar como en produción (service worker e `_headers`, un só porto) | `npm run build && npx wrangler dev --local --infer-origin-from-routes=false --config apps/api/wrangler.jsonc` → :8787 |
| Empezar de cero | `rm -rf apps/api/.wrangler/state` |
| Non enviar telemetría de wrangler | `export WRANGLER_SEND_METRICS=false` |

Os IDs de `apps/api/wrangler.jsonc` só se usan ao despregar; en local ignóranse.

### Estrutura

- `packages/shared`: tipos da API e regras de dominio puras, comúns á API e á web.
- `apps/api`: o Worker. `core/` (contas, avisos, copias…) e `modules/` (`subs`, `pots`, `meetups`).
- `apps/web`: Astro estático, coa mesma división.
- `scripts/`: desenvolvemento, administración, claves VAPID e GIFs.

Un módulo só importa do núcleo, dos contratos e de si mesmo; compróbao un test. Máis en [docs/arquitectura.md](docs/arquitectura.md).

### Tests

```sh
npm run check                                            # typecheck e todos os tests
node --test apps/api/src/modules/pots/pots.test.ts       # só un ficheiro
npm run build                                            # tamén falla se falta ou sobra unha tradución
```

Os da API chaman a `createApp().fetch()` cun D1 en memoria: non precisan `npm run dev`.

### Cambios habituais

- **Regra de negocio**: actualiza a súa regra numerada en [docs/reglas.md](docs/reglas.md).
- **Texto**: escríbese en galego, con `tr('…')` na web e `msg('…')` na API, e tradúcese no `i18n.ts` do módulo como `'texto': ['español', 'inglés']` ([Idiomas](docs/arquitectura.md#idiomas)).
- **Base de datos**: nova `apps/api/migrations/00NN_*.sql` (nunca edites unha xa aplicada) e sobe `SCHEMA_MIGRATION` en `apps/api/src/schema.ts`. As táboas e columnas novas decláranse tamén no `index.ts` do módulo (ou en `core/backup.ts`), para que entren nas copias, e `upgradeBackup` adapta as copias anteriores ([Migracións](docs/datos.md#migraciones)).
- **Módulo novo**: [pasos](docs/arquitectura.md#módulos).
- **Funcionalidade visible**: actualiza a súa sección nos tres README e o seu GIF.

### Contribuír

Rama dende `main` e pull request. A CI executa `npm run check`, o build e un despregue en seco. O repo é público: nada de datos persoais nin segredos.

### GIFs do README

Grávaos [`scripts/gifs.mjs`](scripts/gifs.mjs) con Playwright contra `npm run dev` coa BD baleira (require `ffmpeg`). Os tres README compártenos:

```sh
rm -rf apps/api/.wrangler/state && npm run dev
npm i --no-save playwright && npx playwright install chromium
node scripts/gifs.mjs              # todos; ou só algúns: node scripts/gifs.mjs pagos vpn
node scripts/landing.mjs           # imaxes da portada (apps/web/public/landing), tamén coa BD baleira
```

## Licenza

Copyright (C) 2026 Xaime Pardal. [AGPL-3.0](LICENSE): quen distribúa a app ou a ofreza como servizo cos seus cambios ten que publicar o código baixo a mesma licenza.

Icona 🤙: [Twemoji](https://github.com/jdecked/twemoji) ([CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
