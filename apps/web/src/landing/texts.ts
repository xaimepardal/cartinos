import type { Lang } from '@colegas/shared';

interface Feature {
  heading: string;
  text: string;
}

/** Portada pública: textos propios de cada idioma, fuera de los diccionarios de la app (aquí el idioma lo da la URL). */
export interface LandingTexts {
  title: string;
  description: string;
  signIn: string;
  start: string;
  apk: string;
  /** Dos frases, una por línea. */
  heading: [string, string];
  lead: string;
  /** Descripción de la captura. */
  alt: string;
  chips: string[];
  expenses: Feature & { transfers: [from: string, to: string, amount: string][] };
  subs: Feature & { each: string };
  meetups: Feature;
  more: { heading: string; chips: string[] };
  data: Feature;
  note: string;
  terms: string;
  privacy: string;
  source: string;
  languages: string;
}

export const LANDING: Record<Lang, LandingTexts> = {
  es: {
    title: 'Dividir gastos entre amigos y organizar quedadas · Colegas',
    description: 'App gratis y open source para dividir gastos, compartir suscripciones como Netflix o Disney+ y organizar quedadas. Sin anuncios y con tus datos guardados en la UE.',
    signIn: 'Entrar',
    start: 'Crear cuenta',
    apk: 'APK para Android',
    heading: ['Gastos a medias.', 'Planes enteros.'],
    lead: 'Colegas es la app para compartir gastos, organizar quedadas y muchas cosas más. Sin hojas de cálculo y sin el «luego te lo paso» de hace tres meses.',
    alt: 'Un bote de Colegas: el saldo, quién debe a quién y los gastos de un fin de semana',
    chips: ['Gratis', 'Sin anuncios', 'Open source', 'Privacidad ante todo', 'Datos guardados en la UE'],
    expenses: {
      heading: 'Divide gastos sin dividir al grupo',
      text: 'Abre un bote para el viaje, la cena o el piso y apuntad lo que paga cada uno. Colegas calcula quién debe a quién con los mínimos pagos.',
      transfers: [['bruno', 'carla', '62,00 €'], ['ana', 'carla', '11,00 €']],
    },
    subs: {
      heading: 'Comparte suscripciones sin perseguir a nadie',
      text: 'Reparte Netflix, Disney+ o Prime Video como queráis. Lo que debe cada persona se apunta solo, mes a mes.',
      each: '5,99 € cada uno',
    },
    meetups: {
      heading: 'Organiza quedadas que salen del chat',
      text: 'Cada uno marca sus días libres, alguien propone un plan y se vota. El «a ver si quedamos» ya tiene fecha.',
    },
    more: { heading: 'Y muchas cosas más', chips: ['Avisos', 'Tickets en foto o PDF', 'Pagos por adelantado', 'Resumen de lo que gastas', 'Sin contraseñas', 'Android, iPhone y ordenador'] },
    data: {
      heading: 'No queremos tus datos para nada raro',
      text: 'Ni los vendemos ni usamos analítica de otras empresas. Tus gastos, calendarios y fotos se guardan en la Unión Europea. Y el código está abierto, por si te gusta cotillear.',
    },
    note: 'Colegas solo apunta quién debe a quién: no mueve dinero ni da acceso a las plataformas. Pagar, por desgracia, sigue siendo cosa vuestra.',
    terms: 'Condiciones de uso',
    privacy: 'Política de privacidad',
    source: 'Código en GitHub',
    languages: 'Idioma',
  },
  gl: {
    title: 'Dividir gastos entre amigos e organizar quedadas · Colegas',
    description: 'App de balde e open source para dividir gastos, compartir subscricións como Netflix ou Disney+ e organizar quedadas. Sen anuncios e cos teus datos gardados na UE.',
    signIn: 'Entrar',
    start: 'Crear unha conta',
    apk: 'APK para Android',
    heading: ['Gastos a medias.', 'Plans enteiros.'],
    lead: 'Colegas é a app para compartir gastos, organizar quedadas e moitas cousas máis. Sen follas de cálculo e sen o «logo cho paso» de hai tres meses.',
    alt: 'Un bote de Colegas: o saldo, quen lle debe a quen e os gastos dunha fin de semana',
    chips: ['De balde', 'Sen anuncios', 'Open source', 'Privacidade ante todo', 'Datos gardados na UE'],
    expenses: {
      heading: 'Divide gastos sen dividir o grupo',
      text: 'Abre un bote para a viaxe, a cea ou o piso e apuntade o que paga cadaquén. Colegas calcula quen lle debe a quen cos mínimos pagamentos.',
      transfers: [['brais', 'uxia', '62,00 €'], ['antia', 'uxia', '11,00 €']],
    },
    subs: {
      heading: 'Comparte subscricións sen perseguir a ninguén',
      text: 'Reparte Netflix, Disney+ ou Prime Video como queirades. O que debe cada persoa apúntase só, mes a mes.',
      each: '5,99 € cada un',
    },
    meetups: {
      heading: 'Organiza quedadas que saen do chat',
      text: 'Cadaquén marca os seus días libres, alguén propón un plan e vótase. O «a ver se quedamos» xa ten data.',
    },
    more: { heading: 'E moitas cousas máis', chips: ['Avisos', 'Tickets en foto ou PDF', 'Pagamentos por adiantado', 'Resumo do que gastas', 'Sen contrasinais', 'Android, iPhone e ordenador'] },
    data: {
      heading: 'Non queremos os teus datos para nada raro',
      text: 'Nin os vendemos nin usamos analítica doutras empresas. Os teus gastos, calendarios e fotos gárdanse na Unión Europea. E o código está aberto, por se che gusta argallar.',
    },
    note: 'Colegas só apunta quen lle debe a quen: non move cartos nin dá acceso ás plataformas. Pagar, por desgraza, segue sendo cousa vosa.',
    terms: 'Condicións de uso',
    privacy: 'Política de privacidade',
    source: 'Código en GitHub',
    languages: 'Idioma',
  },
  en: {
    title: 'Split expenses with friends and plan meetups · Colegas',
    description: 'Free, open source app to split expenses, share subscriptions like Netflix or Disney+ and plan meetups. No ads, and your data is stored in the EU.',
    signIn: 'Sign in',
    start: 'Create an account',
    apk: 'APK for Android',
    heading: ['Half the bill.', 'All of the fun.'],
    lead: 'Colegas is the app for sharing expenses, planning meetups and much more. No spreadsheets, and no “I’ll pay you back later” from three months ago.',
    alt: 'A pot in Colegas: the balance, who owes whom and the expenses of a weekend away',
    chips: ['Free', 'No ads', 'Open source', 'Privacy first', 'Data stored in the EU'],
    expenses: {
      heading: 'Split expenses, not friendships',
      text: 'Open a pot for the trip, the dinner or the flat and add what each of you pays. Colegas works out who owes whom in the fewest payments.',
      transfers: [['jack', 'lucy', '€62.00'], ['emma', 'lucy', '€11.00']],
    },
    subs: {
      heading: 'Share subscriptions without chasing anyone',
      text: 'Split Netflix, Disney+ or Prime Video any way you like. What each person owes is added by itself, month after month.',
      each: '€5.99 each',
    },
    meetups: {
      heading: 'Plan meetups that make it out of the chat',
      text: 'Everyone marks their free days, someone suggests a plan and you vote. “We should meet up” finally has a date.',
    },
    more: { heading: 'And much more', chips: ['Notifications', 'Receipts as a photo or PDF', 'Advance payments', 'Summary of what you spend', 'No passwords', 'Android, iPhone and computer'] },
    data: {
      heading: 'We don’t want your data for anything weird',
      text: 'We don’t sell it or use other companies’ analytics. Your expenses, calendars and photos are stored in the European Union. And the code is open, in case you’re nosy.',
    },
    note: 'Colegas only records who owes whom: it doesn’t move money or give access to the platforms. Paying, sadly, is still up to you.',
    terms: 'Terms of use',
    privacy: 'Privacy policy',
    source: 'Source on GitHub',
    languages: 'Language',
  },
};

export const LANG_NAMES: Record<Lang, string> = { es: 'Español', gl: 'Galego', en: 'English' };
