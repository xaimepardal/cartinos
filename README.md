# Colegas

**English** · [Español](README.es.md) · [Galego](README.gl.md)

Shared recurring expenses (Disney+, Netflix, Prime Video…): who pays, how much each person owes and which months are missing. Plus **meetups**: shared calendars to find a day when everyone is free. Plus **pots**: a group's expenses (trips, dinners) and who owes whom, with as few payments as possible. A PWA in Galician, Spanish and English, with no passwords: you sign in with your email or a passkey.

[![Buy me a coffee on Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/xaimepardal)

Cloudflare Workers + D1 + KV + R2 and a static Astro site, with no UI frameworks. It runs entirely locally, without a Cloudflare account. Technical documentation in [docs/](docs/README.md) and domain rules in [docs/reglas.md](docs/reglas.md), both in Spanish.

- [User guide](#user-guide)
- [Deploy to Cloudflare](#deploy-to-cloudflare) · [Android app](#android-app)
- [Backups](#backups) · [Command-line administration](#command-line-administration)
- [Development](#development): [run locally](#run-locally) · [structure](#structure) · [tests](#tests) · [common changes](#common-changes) · [contributing](#contributing) · [GIFs](#readme-gifs)

## User guide

The app has three sections in the ☰ menu (at the top on wide screens): **Subscriptions** (the home page), **Meetups** and **Pots**. The bar holds the light or dark theme, notifications and your profile. The GIFs show the app in Galician.

- **Account**: [sign in](#sign-in-and-create-an-account) · [install on your phone](#install-on-your-phone) · [invitations](#invitations-and-privacy) · [notifications and profile](#notifications-and-profile) · [storage](#storage) · [languages](#languages) · [offline](#offline) · [report and block](#report-and-block)
- **Subscriptions**: [create](#create-a-subscription-and-split-it) · [edit, price and archive](#edit-change-the-price-and-archive) · [payments](#payments-owner) · [participant](#participant-debt-and-advance-payments) · [previous months](#previous-months-and-corrections) · [admins](#subscription-admins) · [VPN](#wireguard-vpn) · [summary](#personal-summary)
- **Groups**: [meetups](#meetups) · [pots](#pots)
- **App admin**: [users](#users-admin) · [announce a version](#announce-a-version) · [usage](#app-usage) · [reports, backups and settings](#administration-reports-backups-and-settings) · [limits](#limits)

### Sign in and create an account

[colegasapp.com](https://colegasapp.com) explains what the app does; **Sign in** or **Create an account** takes you to the form (the installed app opens it directly). Enter your email and you get a **6-digit code** and a **link** (on Android it opens the app). The first time, you choose a username and accept the [terms of use](https://colegasapp.com/condicions). You can then create a **passkey** to sign in with your fingerprint, face or PIN. You stay signed in until you sign out. The code lasts 10 minutes. Anyone can sign up and only manages their own things; **the first user is the admin**.

<img src="docs/gifs/primer-acceso.gif" width="300" alt="Signing up with the code received by email">

### Install on your phone

Colegas installs from the browser and behaves like any other app:

- **Android** (Chrome): ⋮ menu → *Add to Home screen* → *Install*.
- **iPhone** (Safari): Share → *Add to Home Screen*. Push notifications don't arrive without this.

### Invitations and privacy

To add someone to a subscription, calendar or pot you have to type their **full username**, and they aren't in until they **accept** the invitation in Notifications (they can also decline it). Meanwhile, whoever invited them sees *Not accepted yet* and can cancel it; in a subscription they aren't charged anything, and if their share changes they get a new invitation.

If they don't have an account yet or you don't know their username, **invite them with a link or QR code**: under *Add person* (pots and meetups) or *Invite* (subscriptions, choosing the share they'll pay). Send it to them; they sign up and accept. It works for 7 days for anyone who has it, and you can disable it earlier.

<img src="docs/gifs/enlace.gif" width="300" alt="ana invites to a pot with a link; dora signs up with it and accepts">

Profile → Privacy → **Don't receive invitations**: you don't show up in searches and no one can invite you. You stay in whatever you already take part in.

In the same place, **Record my usage** lets you turn off [usage recording](#app-usage) and delete what was stored.

<img src="docs/gifs/invitaciones.gif" width="300" alt="bruno accepts the invitation to Netflix and turns off invitations in the profile">

### Notifications and profile

The bell shows pending invitations and the history: payment days, invitations and everything the others do in your subscriptions, meetups and pots (payments, expenses, votes, marked days, changes…). Several actions in a row by the same person are grouped into one notification after 10 minutes, and in a private pot you only hear about what involves you. With push on (Profile → *Notifications on this device*) they also reach your phone, including the **payment day** reminder. On iPhone you have to [install it](#install-on-your-phone) first.

In Profile → *Notification settings* you choose, type by type, which ones you get; the ones you turn off still go to the history, without alerting you.

In your profile: photo, username, [storage used](#storage), email, [language](#languages), passkeys, help and support (the email to write to), signing out (here or on your other devices) and **deleting your account**: your data is deleted, your subscriptions are archived and shared payments remain for the others as a deleted user. At the very bottom, the GitHub logo opens this repository and the cup leads to [Ko-fi](https://ko-fi.com/xaimepardal), in case you'd like to buy me a coffee.

<img src="docs/gifs/avisos-perfil.gif" width="300" alt="Notification history, profile, notification settings and dark theme">

### Storage

Each user has **128 MB** ([adjustable](#limits)) for their photo, the images of their subscriptions and the receipts they upload to pots. The profile shows how much is used; at the limit you can't upload anything else until you delete something (for a receipt: edit the expense → *Remove receipt*).

<img src="docs/gifs/almacenamento.gif" width="300" alt="ana checks the storage used in the profile and frees space by removing a receipt">

### Languages

Galician, Spanish and English. The app uses your phone's language (English if it's none of the three). In Profile → *Language* you can choose another, which applies to all your devices as well as to notifications and emails.

<img src="docs/gifs/idiomas.gif" width="300" alt="ana switches the language to English in the profile">

### Offline

Colegas needs the internet. If you open it offline, you see a screen with a retry button, and it comes back by itself when the network does. If the connection drops while you're using it, a bar at the top tells you.

<img src="docs/gifs/sen-conexion.gif" width="300" alt="The network drops, the warning and the offline screen appear, and the app comes back when it recovers">

### Report and block

The <kbd>⚑</kbd> flag on a subscription, calendar, meetup, pot, expense or person opens the **report** form: you choose a reason and it goes to the admins, who review it in `/admin` → **Reports**. You're told the outcome, and the other person isn't told who reported them.

From there or in Profile → Privacy → **Blocked people** you can **block** someone: neither of you will be able to search for or invite the other. Whatever you already share stays the same.

<img src="docs/gifs/denuncias.gif" width="300" alt="carla reports an expense in a pot and blocks the person who added it">

### Create a subscription and split it

The **+** button in the list. Name, image (optional), monthly price, payment day (1–31) and participants, each with a **fixed** (€) or **percentage** share. Your share is whatever is left.

When you add people, the suggested share is **equal** between them and you (until you change it by hand). **Split equally** evens everyone out again, which helps when adding someone to an existing subscription.

Example: *Netflix €17.99, day 15; bruno and carla* → once they accept, each owes €5.99 a month (or 33.33%) and your share is €6.01.

Every month, on the payment day, each participant's charge is created. In the list, each card says how much you owe or are owed and since when.

<img src="docs/gifs/crear-producto.gif" width="300" alt="Creating Netflix and splitting it equally">

### Edit, change the price and archive

On a subscription's page, its admins have:

- **Edit**: name, image, price, payment day, participants and shares. If you change the price, you choose **the month it applies from**; past months don't change. To cancel a scheduled change, save the previous price from that same month. The *Price history* is at the bottom of the page.
- **Archive**: no more charges are created; whatever is already owed stays unpaid. With no debts it disappears from the list, but remains in Profile → *Your summary*.
- **Unarchive**: charges again from the next payment day, skipping the archived months.
- **Delete permanently**: only when archived, with no debts or credit to refund; you have to type its name.

Example: *Netflix goes up to €19.99* → Edit, the new price and the month it applies from; anyone whose share changes is notified.

<img src="docs/gifs/editar-producto.gif" width="300" alt="Raising the price of Netflix, archiving it and unarchiving it">

### Payments (owner)

The subscription's page shows, for each person, which months they owe and **since when they haven't paid** (for example, since August 2026: 4 months, €18.00). Mark a month with its checkbox or everything with **Mark all**. Payments can be unmarked (with confirmation); a participant can only unmark the ones they marked.

<img src="docs/gifs/pagos.gif" width="300" alt="Marking one month and then everything unpaid as paid">

### Participant: debt and advance payments

Each participant only sees their own share, never the others'. They can mark their own payments or **Pay in advance**: by months (1, 3, 6, 12 or *up to…*) or by amount (it covers the oldest debt, then whole months, and the rest stays as **credit** and covers the next charges). If they leave the subscription or it's archived, whatever is left shows as **to refund**, and the owner taps *Mark as refunded* once it has been returned.

<img src="docs/gifs/participante.gif" width="300" alt="bruno pays 3 months in advance">

### Previous months and corrections

If someone already owed money from before using the app: **Add previous months** (range of months and amount). Any unpaid month can be corrected with the pencil; **0 = waived**.

<img src="docs/gifs/meses-anteriores.gif" width="300" alt="Adding July–September and waiving July">

### Subscription admins

Whoever creates it is the initial admin. On its page, under **Members** (collapsed; tap to open it), they can make other participants admins: they edit the subscription, manage payments and set up the VPNs just like the creator. The debt is still owed to whoever created it.

<img src="docs/gifs/administradores.gif" width="300" alt="Making bruno an admin and uploading their VPN">

### WireGuard VPN

In each subscription, the admins upload a `.conf` for each person (stored encrypted, but whoever hosts the app has the key) with optional notes and links. Everyone downloads their own or scans the QR code on the subscription's page.

<img src="docs/gifs/vpn.gif" width="300" alt="VPN QR code on the subscription's page">

### Personal summary

Profile → **Your summary**: for each service, how much you've paid, how much you owe, how much it has cost you as the owner and its weight in your total spending.

<img src="docs/gifs/resumen.gif" width="300" alt="Personal summary">

### Meetups

Each calendar is a **card** showing its next meetup and who's in it: tap one to switch, swipe to see more, and the last one creates a new calendar. The pencil on the selected card renames it. Whoever creates it is an admin: they invite or remove people, appoint other admins, rename it and delete it. Anyone can leave. The people in it are under **Members** (collapsed; tap to open it); the person icon with a plus opens the search to invite someone.

- **Change month**: the arrows, or tap the month name to jump to any month and year.
- **Mark your days**: *Mark mine* for several in a row, or tap a day. Free, busy or unmarked (no preference).
- **Everyone**: green if no one is busy (stronger if everyone is free), orange if someone is.
- **Filter**: one person's days, or the days when everyone you choose is free.
- **Suggest a meetup**: tap a day, give it a title and everyone is notified; the day appears striped and each person votes Yes or No. It can be deleted by whoever suggested it or an admin.

Example: bruno and carla have already marked next month; ana marks the 5th and the 18th in *Mark mine*, taps the 12th, marks it as free, sees that all three are free and suggests a Christmas dinner.

<img src="docs/gifs/quedadas.gif" width="300" alt="Marking free days and suggesting a meetup">

### Pots

Each pot is a **card** showing what you owe or are owed and who's in it: tap one to switch, and the pencil on the selected card renames it. The last one creates a pot, **private** (each person only sees their own expenses and what they owe or are owed) or **public** (everyone sees everything). Whoever creates it is an admin: they manage people and admins, rename it, change its visibility and delete it. The people in it are under **Members** (collapsed; tap to open it); the person icon with a plus opens the search to invite someone.

- **Add expense**: description, amount, date, who paid and a split in **equal shares** (everyone or the people you choose), by **amounts** or **by item**. It can be edited or deleted by whoever created it, whoever paid or an admin. You can attach a **receipt** as a PDF, JPEG or PNG (up to 10 MB; it counts towards your [storage](#storage)); to remove it, edit the expense.
- **Receipt by item**: in *Add expense*, upload the photo and tap *Read the prices with AI*. Check the items, prices and total (you can fix, remove or add items, and *Split into 3* a line such as “3 × Beer”) and save. Then everyone taps *Choose mine* and ticks their items; anything ticked by several people is split between them. **I already paid** settles your share with whoever paid; **Put it on my tab, I'll pay later** adds it to your balance. Anything no one chooses stays under the payer's name. In a private pot, everyone sees these receipts and who chose what. You can also type the items by hand.
- **Sections**: an empty pot only shows the button to add the first expense. After that, **Balances** (public pots only), **Expenses** and **Members** each get a card, with your balance, the total and the number of people in the header.
- **Settle up**: at the top, your balance and the minimum payments. *Mark as paid* is available to the payer, the recipient or an admin, and sends a notification. To undo it, delete the payment from the expense list.
- **Add subscription debts**: brings the unpaid charges from your subscriptions into the pot (they become paid in Subscriptions; if you delete the expense, they become unpaid again).
- **Leave pot**: only with a zero balance.

Example: bruno uploads the dinner receipt, checks what the AI read and saves; ana chooses hers and marks it as paid.

<img src="docs/gifs/ticket.gif" width="300" alt="Reading a receipt with AI and choosing your own items">

Example: bruno added the petrol; ana adds the dinner in equal shares and marks what carla pays them.

<img src="docs/gifs/botes.gif" width="300" alt="Adding an expense to a pot and marking a payment">

### Users (admin)

`/admin` → **Users** → *Create user*, with their email: they get an invitation and sign in with it. You can search and filter users (those in debt, admins, disabled). The envelope button next to each user sends them the **welcome email**: useful for people who already had an account and whose email you've just added. **Notify everyone** sends free text to all users.

<img src="docs/gifs/crear-usuarios.gif" width="300" alt="The admin creates the users bruno and carla">

Tapping a user opens their page, with everything of theirs to view and correct:

- **Account**: name, email, photo, admin role, invitations, disabling, sending them a notification and closing their sessions, passkeys and devices with notifications.
- **Subscriptions** and **Charges**: how much they've paid and owe; mark, unmark, correct or waive any month.
- **Pots and meetups**: opens each one with admin permissions; in meetups their days and votes can also be corrected.
- **Notifications**: unanswered invitations and history.

The only thing the admin can't see is the VPN file.

<img src="docs/gifs/ficha-usuario.gif" width="300" alt="The admin corrects one of carla's charges and opens their meetups">

### Announce a version

`/admin` → **Users** → *Announce version* shows the latest [GitHub release](https://github.com/xaimepardal/colegas-app/releases) exactly as people will see it. Once you confirm, each user sees what’s new once, when they open the app. Deploy before announcing. If GitHub limits the requests, set [`GITHUB_TOKEN`](docs/cloudflare.md#2-configuración).

The text is written in the release, with one section per language (without sections, everyone sees the same text):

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

Headings, lists, bold, code and links are supported. If you fix it on GitHub later, open *Announce version* again → *Update text*; people who already saw it won’t see it again.

<img src="docs/gifs/novidades.gif" width="300" alt="The admin announces a version and sees the what’s new dialog">

### App usage

`/admin` → **Usage** shows what people have done in the last 7, 30 or 90 days:

- Active people, how far they get when signing in and getting started, and how many come back each week.
- For each action, how often it's started, finished, undone or fails, and with which error; places where people get stuck are in red. Also what nobody uses.
- Tap a person to see everything they did, in order and with the time.

Only the action and the moment are stored, never text, amounts or who was searched for, and it all stays in your database. The detail is kept for one year; totals without names, forever.

<img src="docs/gifs/uso.gif" width="300" alt="The admin looks at the app's usage and what ana did">

### Administration: reports, backups and settings

- **Reports**: *Remove content* (deletes the text and the image or receipt, not the amounts), *I've taken action* (if you've already warned the person or disabled the account) or *No action*. Whoever reported it is notified.
- **Backups**: create, download (`.json.gz`), restore (also from a file) and delete. Automatic daily backup at 03:00.
- **Settings**: open sign-up (if you close it, only admins create accounts) and the [limits](#limits).

<img src="docs/gifs/admin.gif" width="300" alt="Reviewing a report, creating a backup and closing sign-up">

### Emails to admins

When there are new reports, deleted accounts or sign-ups, each admin gets an email at their account's address: only how many there are, without names, and a button to the panel. The first one goes out within 5 minutes; later ones are grouped, at most one every 3 hours (6 if there are two admins, and so on). Reports also trigger an immediate notification in the app.

### Limits

`/admin` → **Settings** shows how many users there are and how much space they take up in total, and lets you change:

- **Maximum number of users** (64): once reached, no one else can sign up. Existing accounts can still sign in and admins can create more.
- **Total space** (9 GB, below Cloudflare's free 10 GB): once full, no one can upload files.
- **Space per user** (128 MB).
- **Receipts read with AI** per day: in the whole app (100) and per user (5). 0 turns it off. Once reached, or if Cloudflare's free daily quota runs out, the app says reading is temporarily turned off and the expense can be entered by hand.

Admins are notified when users or total space reach 90%.

<img src="docs/gifs/limites.gif" width="300" alt="The admin raises the maximum number of users and the space per user">

## Deploy to Cloudflare

It fits in the free plan. You need Node 26, a Cloudflare account with your domain, [R2 enabled](https://dash.cloudflare.com/?to=/:account/r2) (it asks for a card but doesn't charge) and a [Resend](https://resend.com) account with the domain verified ([steps](docs/cloudflare.md#email-resend-gratis-100-al-día), in Spanish).

**1. Resources in the EU** (the jurisdiction can only be chosen on creation). The ids printed by the first two go in `apps/api/wrangler.jsonc`:

```sh
git clone https://github.com/xaimepardal/colegas-app.git && cd colegas-app && npm ci
npx wrangler login
npx wrangler d1 create colegas-app-eu --jurisdiction=eu         # → database_id
npx wrangler kv namespace create BACKUPS_EU --jurisdiction=eu   # → kv_namespaces.id
npx wrangler r2 bucket create colegas-app-files-eu --jurisdiction=eu
```

**2. Your own configuration**, also in `apps/api/wrangler.jsonc`: `routes` and `APP_ORIGIN` (your domain, also `site` in `apps/web/astro.config.mjs`), `MAIL_FROM` (a sender on the domain verified in Resend) and `VAPID_PUBLIC_KEY` (the one from `npm run vapid`, or empty for no push).

**3. Secrets, privacy controller, tables and deployment**:

```sh
openssl rand -hex 32 > ~/colegas-secret.txt     # keep it outside the repo
npx wrangler secret put COLEGAS_SECRET --config apps/api/wrangler.jsonc < ~/colegas-secret.txt   # creates the Worker if it doesn't exist
npx wrangler secret put RESEND_API_KEY --config apps/api/wrangler.jsonc
npm run vapid      # optional, push: tells you how to store VAPID_PRIVATE_KEY and VAPID_SUBJECT
# shown in /privacidade; the deployment fails without them (the file isn't committed)
printf 'PRIVACY_CONTROLLER="Full Name"\nPRIVACY_EMAIL=privacy@example.com\n' > apps/web/.env
npm run db:migrate:remote
npm run deploy
```

**Open your domain and sign up straight away**: the first user is the admin.

Redeploy:

```sh
git pull && npm ci && npm run check
npm run db:migrate:remote    # always before deploying (does nothing if there are no new migrations)
npm run deploy
```

Go back to the previous version of the code: `npx wrangler rollback --config apps/api/wrangler.jsonc` (it doesn't undo migrations). More detail in [docs/cloudflare.md](docs/cloudflare.md).

## Android app

The app is a [TWA](https://developer.chrome.com/docs/android/trusted-web-activity): a minimal APK that opens the site full screen in Chrome, with push notifications shown as coming from Colegas. It's built with [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap) (it needs JDK 17 and the Android SDK and offers to download them). The project goes in `android/`, outside the repo.

```sh
npm i -g @bubblewrap/cli
mkdir android && cd android
bubblewrap init --manifest https://colegasapp.com/manifest.webmanifest
#   Application ID = ANDROID_PACKAGE in apps/api/wrangler.jsonc; notifications: yes.
#   Creates android.keystore: keep it (and its passwords) outside the repo; without it there are no updates.
bubblewrap build                # app-release-bundle.aab (Play) and app-release-signed.apk (testing)
keytool -list -v -keystore android.keystore -alias android | grep SHA256
```

To hide the URL bar, the Worker serves `/.well-known/assetlinks.json` with the certificate fingerprints: your key's and Google Play's (*Play Console → Test and release → App integrity → App signing*), separated by commas:

```sh
npx wrangler secret put ANDROID_CERT_SHA256 --config apps/api/wrangler.jsonc   # AA:BB:…,CC:DD:…
```

**Without Google Play**: upload the signed APK to a [release](https://github.com/xaimepardal/colegas-app/releases); anyone who wants it downloads it and allows installing apps from that source. Your key's fingerprint is enough. The APK doesn't update itself (the content does, since it's the website), and moving to the Play version (a different signature) requires uninstalling it first.

```sh
gh release create android-v1 app-release-signed.apk --repo xaimepardal/colegas-app --title "Android v1"
```

**With Google Play**: in the store listing, the privacy policy is at `/privacidade` and account deletion at `/eliminar-conta`.

New versions: `bubblewrap update && bubblewrap build` (bumps the `versionCode`). Only needed if the manifest or the icons change; everything else updates with the website.

## Backups

- **Web** (`/admin` → Backups): see [above](#administration-reports-backups-and-settings). A backup of the current state is saved before restoring; afterwards everyone has to sign in again. They don't include images (CPU limit of the free plan); restoring keeps the current ones. No backup is kept for more than 30 days.
- **Terminal** (full backup):
  ```sh
  npx wrangler d1 export colegas-app-eu --remote --output colegas-$(date +%F).sql --config apps/api/wrangler.jsonc
  ```
- **Emergency** (D1 Time Travel, up to 7 days):
  ```sh
  npx wrangler d1 time-travel restore colegas-app-eu --timestamp=2026-12-09T10:00:00Z --config apps/api/wrangler.jsonc
  ```

Keep `COLEGAS_SECRET` separate from the backups, for example in a password manager: without it the VPNs in a backup can't be read, and anyone who has both can decrypt them.

## Command-line administration

```sh
npm run admin -- set-email <user> <email>   # also closes their sessions and deletes their passkeys
npm run admin -- make-admin <user>
npm run admin -- disable|enable <user>
```

`--local` acts on the development database. All of this can also be done from `/admin`.

## Development

### Run locally

`wrangler dev` simulates Workers, D1, KV and R2 locally (miniflare): no `wrangler login` or account needed. Requires Node 26 (`nvm install` reads `.nvmrc`).

```sh
git clone https://github.com/xaimepardal/colegas-app.git && cd colegas-app
npm ci
cp apps/api/.dev.vars.example apps/api/.dev.vars
sed -i "s/^COLEGAS_SECRET=.*/COLEGAS_SECRET=$(openssl rand -hex 32)/" apps/api/.dev.vars   # macOS: sed -i ''
npm run dev          # local migrations + API :8787 + web :4321 with hot reload
```

Open http://localhost:4321 and sign up: you're the admin. To try it as someone else, sign up with another email in a private window. Emails aren't sent: they're printed in the `npm run dev` console.

| To… | Do… |
|---|---|
| Have debts without waiting months | Subscription page → *Add previous months* |
| Run the cron (charges, notifications, backup) | `curl http://localhost:8787/cdn-cgi/local/scheduled` |
| Try push notifications | `npm run vapid`, paste the keys into `apps/api/.dev.vars` and restart; turn on notifications in the profile (push works on `localhost`) |
| Test as in production (service worker and `_headers`, a single port) | `npm run build && npx wrangler dev --local --infer-origin-from-routes=false --config apps/api/wrangler.jsonc` → :8787 |
| Start from scratch | `rm -rf apps/api/.wrangler/state` |
| Not send wrangler telemetry | `export WRANGLER_SEND_METRICS=false` |

The IDs in `apps/api/wrangler.jsonc` are only used when deploying; they're ignored locally.

### Structure

- `packages/shared`: API types and pure domain rules, shared by the API and the web.
- `apps/api`: the Worker. `core/` (accounts, notifications, backups…) and `modules/` (`subs`, `pots`, `meetups`).
- `apps/web`: static Astro, divided the same way.
- `scripts/`: development, administration, VAPID keys and GIFs.

A module only imports from the core, the contracts and itself; a test checks this. More in [docs/arquitectura.md](docs/arquitectura.md).

### Tests

```sh
npm run check                                            # typecheck and all tests
node --test apps/api/src/modules/pots/pots.test.ts       # a single file
npm run build                                            # also fails if a translation is missing or unused
```

The API tests call `createApp().fetch()` with an in-memory D1: they don't need `npm run dev`.

### Common changes

- **Business rule**: update its numbered rule in [docs/reglas.md](docs/reglas.md).
- **Text**: written in Galician, with `tr('…')` on the web and `msg('…')` in the API, and translated in the module's `i18n.ts` as `'text': ['Spanish', 'English']` ([Languages](docs/arquitectura.md#idiomas)).
- **Database**: a new `apps/api/migrations/00NN_*.sql` (never edit one that's already applied) and bump `SCHEMA_MIGRATION` in `apps/api/src/schema.ts`. New tables and columns are also declared in the module's `index.ts` (or in `core/backup.ts`) so that backups include them, and `upgradeBackup` adapts earlier backups ([Migrations](docs/datos.md#migraciones)).
- **New module**: [steps](docs/arquitectura.md#módulos).
- **Visible feature**: update its section in all three READMEs and its GIF.

### Contributing

Branch from `main` and open a pull request. CI runs `npm run check`, the build and a dry-run deployment. The repo is public: no personal data or secrets.

### README GIFs

[`scripts/gifs.mjs`](scripts/gifs.mjs) records them with Playwright against `npm run dev` with an empty database (requires `ffmpeg`). All three READMEs share them:

```sh
rm -rf apps/api/.wrangler/state && npm run dev
npm i --no-save playwright && npx playwright install chromium
node scripts/gifs.mjs              # all of them; or just some: node scripts/gifs.mjs pagos vpn
node scripts/landing.mjs           # landing page images (apps/web/public/landing), also with an empty database
```

## License

Copyright (C) 2026 Xaime Pardal. [AGPL-3.0](LICENSE): anyone who distributes the app or offers it as a service with their own changes must publish the code under the same license.

🤙 icon: [Twemoji](https://github.com/jdecked/twemoji) ([CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
