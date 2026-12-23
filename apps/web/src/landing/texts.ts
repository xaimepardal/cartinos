import type { Lang } from '@colegas/shared';

/** Portada pública: textos propios de cada idioma, fuera de los diccionarios de la app (aquí el idioma lo da la URL). */
export interface LandingTexts {
  title: string;
  description: string;
  signIn: string;
  start: string;
  apk: string;
  heading: string;
  lead: string;
  /** Descripción de la captura. */
  alt: string;
  facts: { term: string; text: string; link?: { href: string; label: string } }[];
  featuresHeading: string;
  features: { heading: string; text: string }[];
  note: string;
  terms: string;
  privacy: string;
  languages: string;
}

export const REPO = 'https://github.com/xaimepardal/colegas-app';

export const LANDING: Record<Lang, LandingTexts> = {
  es: {
    title: 'Dividir gastos entre amigos y organizar quedadas · Colegas',
    description: 'App gratis y open source para dividir gastos, compartir suscripciones como Netflix o Disney+ y organizar quedadas. Sin anuncios y con tus datos guardados en la UE.',
    signIn: 'Entrar',
    start: 'Crear cuenta',
    apk: 'APK para Android',
    heading: 'Comparte gastos y organiza quedadas con tus colegas',
    lead: 'Divide lo que cuesta un viaje, reparte Netflix o Disney+, encuentra un día que le venga bien a todo el grupo y muchas cosas más.',
    alt: 'Un bote de Colegas: el saldo, quién debe a quién y los gastos de un fin de semana',
    facts: [
      { term: 'Precio', text: 'Gratis.' },
      { term: 'Anuncios', text: 'Ninguno.' },
      { term: 'Código', text: 'Open source.', link: { href: REPO, label: 'Míralo en GitHub' } },
      { term: 'Privacidad', text: 'No vendemos tus datos ni usamos analítica de otras empresas.', link: { href: '/privacidade', label: 'Política de privacidad' } },
      { term: 'Datos', text: 'Tus gastos, calendarios y fotos se guardan en la Unión Europea.' },
    ],
    featuresHeading: 'Qué puedes hacer',
    features: [
      { heading: 'Dividir gastos', text: 'Crea un bote para un viaje, una cena o el piso. Añadid lo que paga cada uno, con la foto del ticket, y Colegas calcula quién debe a quién con los mínimos pagos.' },
      { heading: 'Compartir suscripciones', text: 'Reparte Netflix, Disney+ o Prime Video a partes iguales, por importe o en porcentaje. Cada mes se apunta lo que debe cada persona.' },
      { heading: 'Organizar quedadas', text: 'Marcad los días libres en un calendario compartido, propón un plan y que cada uno vote.' },
      { heading: 'Y muchas cosas más', text: 'Avisos cuando algo cambia, pagos por adelantado, un resumen de lo que gastas y acceso sin contraseña. En Android, iPhone y ordenador.' },
    ],
    note: 'Colegas solo apunta quién debe a quién: no mueve dinero ni da acceso a las plataformas.',
    terms: 'Condiciones de uso',
    privacy: 'Política de privacidad',
    languages: 'Idioma',
  },
  gl: {
    title: 'Dividir gastos entre amigos e organizar quedadas · Colegas',
    description: 'App de balde e open source para dividir gastos, compartir subscricións como Netflix ou Disney+ e organizar quedadas. Sen anuncios e cos teus datos gardados na UE.',
    signIn: 'Entrar',
    start: 'Crear unha conta',
    apk: 'APK para Android',
    heading: 'Comparte gastos e organiza quedadas cos teus colegas',
    lead: 'Divide o que custa unha viaxe, reparte Netflix ou Disney+, atopa un día que lle veña ben a todo o grupo e moitas cousas máis.',
    alt: 'Un bote de Colegas: o saldo, quen lle debe a quen e os gastos dunha fin de semana',
    facts: [
      { term: 'Prezo', text: 'De balde.' },
      { term: 'Anuncios', text: 'Ningún.' },
      { term: 'Código', text: 'Open source.', link: { href: REPO, label: 'Mírao en GitHub' } },
      { term: 'Privacidade', text: 'Non vendemos os teus datos nin usamos analítica doutras empresas.', link: { href: '/privacidade', label: 'Política de privacidade' } },
      { term: 'Datos', text: 'Os teus gastos, calendarios e fotos gárdanse na Unión Europea.' },
    ],
    featuresHeading: 'Que podes facer',
    features: [
      { heading: 'Dividir gastos', text: 'Crea un bote para unha viaxe, unha cea ou o piso. Engadide o que paga cadaquén, coa foto do ticket, e Colegas calcula quen lle debe a quen cos mínimos pagamentos.' },
      { heading: 'Compartir subscricións', text: 'Reparte Netflix, Disney+ ou Prime Video a partes iguais, por importe ou en porcentaxe. Cada mes apúntase o que debe cada persoa.' },
      { heading: 'Organizar quedadas', text: 'Marcade os días libres nun calendario compartido, propón un plan e que cadaquén vote.' },
      { heading: 'E moitas cousas máis', text: 'Avisos cando algo cambia, pagamentos por adiantado, un resumo do que gastas e acceso sen contrasinal. En Android, iPhone e ordenador.' },
    ],
    note: 'Colegas só apunta quen lle debe a quen: non move cartos nin dá acceso ás plataformas.',
    terms: 'Condicións de uso',
    privacy: 'Política de privacidade',
    languages: 'Idioma',
  },
  en: {
    title: 'Split expenses with friends and plan meetups · Colegas',
    description: 'Free, open source app to split expenses, share subscriptions like Netflix or Disney+ and plan meetups. No ads, and your data is stored in the EU.',
    signIn: 'Sign in',
    start: 'Create an account',
    apk: 'APK for Android',
    heading: 'Share expenses and plan meetups with your friends',
    lead: 'Split the cost of a trip, share Netflix or Disney+, find a day that suits the whole group and much more.',
    alt: 'A pot in Colegas: the balance, who owes whom and the expenses of a weekend away',
    facts: [
      { term: 'Price', text: 'Free.' },
      { term: 'Ads', text: 'None.' },
      { term: 'Code', text: 'Open source.', link: { href: REPO, label: 'See it on GitHub' } },
      { term: 'Privacy', text: 'We don’t sell your data or use other companies’ analytics.', link: { href: '/privacidade', label: 'Privacy policy' } },
      { term: 'Data', text: 'Your expenses, calendars and photos are stored in the European Union.' },
    ],
    featuresHeading: 'What you can do',
    features: [
      { heading: 'Split expenses', text: 'Create a pot for a trip, a dinner or your flat. Add what each of you pays, with a photo of the receipt, and Colegas works out who owes whom in the fewest payments.' },
      { heading: 'Share subscriptions', text: 'Split Netflix, Disney+ or Prime Video equally, by amount or by percentage. Every month it records what each person owes.' },
      { heading: 'Plan meetups', text: 'Mark your free days on a shared calendar, suggest a plan and let everyone vote.' },
      { heading: 'And much more', text: 'Notifications when something changes, advance payments, a summary of what you spend and sign-in without a password. On Android, iPhone and computer.' },
    ],
    note: 'Colegas only records who owes whom: it doesn’t move money or give access to the platforms.',
    terms: 'Terms of use',
    privacy: 'Privacy policy',
    languages: 'Language',
  },
};

export const LANG_NAMES: Record<Lang, string> = { es: 'Español', gl: 'Galego', en: 'English' };
