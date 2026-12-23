import type { Lang } from '@colegas/shared';
import type { AdminNews } from './admin-mail.ts';
import type { AppEnv } from './context.ts';
import { HttpError } from './http.ts';
import { msg } from './i18n.ts';

export type Mail = { to: string; subject: string; text: string; html: string };
export type SendMail = (mail: Mail) => Promise<void>;
type FetchFn = (req: Request) => Promise<Response>;

const TIMEOUT_MS = 10_000;

/** Envío con Resend. RESEND_API_URL solo se usa en local (scripts/dev.ts). */
export function mailer(env: AppEnv, fetchFn: FetchFn): SendMail {
  return async (mail) => {
    if (!env.RESEND_API_KEY || !env.MAIL_FROM) {
      console.error('email: faltan RESEND_API_KEY o MAIL_FROM');
      throw new HttpError(503, 'email_unavailable', msg('O envío de emails non está configurado.'));
    }
    let status: number | string;
    try {
      const res = await fetchFn(new Request(env.RESEND_API_URL || 'https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.MAIL_FROM, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }));
      if (res.ok) return;
      status = res.status;
    } catch (err) {
      status = String(err);
    }
    console.error('email: Resend', status);
    throw new HttpError(502, 'email_failed', msg('Non se puido enviar o email. Téntao de novo nuns minutos.'));
  };
}

const FONT = "system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
// Los estilos en línea son el modo claro; las clases solo sirven para el oscuro, en los clientes que lo admiten.
const DARK = '.bg{background:#0a100d!important}.card{background:#161a17!important}.text{color:#dfe7e2!important}.muted{color:#b3c2b9!important}'
  + '.code{color:#85d9ad!important}.btn{background:#85d9ad!important;color:#002a11!important}';

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Tablas y `bgcolor` por Outlook; logo en PNG porque Gmail no muestra SVG. */
const layout = (lang: Lang, origin: string, body: string): string =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<style>:root{color-scheme:light dark}@media (prefers-color-scheme:dark){${DARK}}</style></head>
<body class="bg" style="margin:0;background:#ebefed">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="bg" bgcolor="#ebefed" style="font-family:${FONT}"><tr><td align="center" style="padding:28px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;border-collapse:separate">
<tr><td align="center" bgcolor="#006738" style="padding:28px 24px 24px;border-radius:24px 24px 0 0;background:#006738"><img src="${origin}/icons/mail-hand.png" width="72" height="72" alt="" style="display:block;margin:0 auto"><div style="padding-top:8px;font-size:24px;line-height:32px;font-weight:600;color:#ffffff">Colegas</div></td></tr>
<tr><td class="card" align="center" bgcolor="#ffffff" style="padding:28px 24px;border-radius:0 0 24px 24px;background:#ffffff">${body}</td></tr>
</table></td></tr></table></body></html>`;
const text = (html: string): string => `<div class="text" style="font-size:16px;line-height:24px;color:#141a17">${html}</div>`;
const button = (url: string, label: string): string =>
  `<table role="presentation" align="center" cellpadding="0" cellspacing="0" style="margin:0 auto"><tr><td class="btn" bgcolor="#006738" style="border-radius:28px"><a href="${url}" class="btn" style="display:inline-block;padding:14px 28px;border-radius:28px;background:#006738;color:#ffffff;font-size:16px;line-height:24px;font-weight:600;text-decoration:none">${label}</a></td></tr></table>`;

/** `link` null: solo código (añadir un email a una cuenta ya abierta). */
export function codeMail(lang: Lang, to: string, code: string, origin: string, link: string | null): Mail {
  const title = msg('O teu código de Colegas:')(lang);
  const ignore = msg('Caduca en 10 minutos. Se non o pediches ti, ignora esta mensaxe e non lle deas o código a ninguén.')(lang);
  return {
    to,
    subject: msg('{code} é o teu código de Colegas', { code })(lang),
    text: `${title} ${code}\n\n${link ? `${msg('Ou entra con esta ligazón:')(lang)}\n${link}\n\n` : ''}${ignore}\n`,
    html: layout(lang, origin, `${text(title)}<div class="code" style="padding:8px 0 20px 8px;font-size:44px;line-height:56px;font-weight:700;letter-spacing:8px;color:#006738">${code}</div>${
      link ? button(link, msg('Entrar en Colegas')(lang)) : ''}<div class="muted" style="padding-top:${link ? 24 : 0}px;font-size:14px;line-height:21px;color:#3f4b44">${ignore}</div>`),
  };
}

export function inviteMail(lang: Lang, to: string, username: string, origin: string): Mail {
  const title = msg('Xa tes conta en Colegas')(lang);
  const created = (name: string) => msg('Creáronche unha conta en Colegas co nome {name}.', { name })(lang);
  const enter = msg('Entra con este email:')(lang);
  // Enlace propio: si no, Gmail convierte la dirección en uno azul.
  const address = `<a href="mailto:${esc(to)}" class="text" style="color:#141a17;font-weight:700;text-decoration:none;word-break:break-word">${esc(to)}</a>`;
  return {
    to,
    subject: title,
    text: `${created(username)}\n\n${enter} ${to}\n${origin}\n`,
    html: layout(lang, origin, `<div class="text" style="font-size:22px;line-height:30px;font-weight:600;color:#141a17">${title}</div><div style="padding:12px 0 24px">${
      text(`${created(`<strong>${esc(username)}</strong>`)}<br><br>${enter}<br>${address}`)}</div>${button(origin, msg('Abrir Colegas')(lang))}`),
  };
}

/** Regla 40. Solo cifras: ni nombres ni contenido. */
export function adminMail(lang: Lang, to: string, news: AdminNews, origin: string): Mail {
  const title = msg('Novidades en Colegas')(lang);
  const lines = [
    news.reports > 0 && msg('Denuncias novas: {n}', { n: news.reports })(lang),
    news.deleted > 0 && msg('Contas eliminadas: {n}', { n: news.deleted })(lang),
    news.registered > 0 && msg('Rexistros novos: {n}', { n: news.registered })(lang),
  ].filter((l) => l !== false);
  const url = `${origin}/admin#${news.reports > 0 ? 'denuncias' : 'usuarios'}`;
  return {
    to,
    subject: `Colegas · ${lines.join(' · ')}`,
    text: `${title}\n\n${lines.join('\n')}\n\n${url}\n`,
    html: layout(lang, origin, `<div class="text" style="font-size:22px;line-height:30px;font-weight:600;color:#141a17">${title}</div><div style="padding:12px 0 24px">${
      text(lines.join('<br>'))}</div>${button(url, msg('Abrir o panel')(lang))}`),
  };
}
