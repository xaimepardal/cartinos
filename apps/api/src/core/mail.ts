import type { Lang } from '@colegas/shared';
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

const layout = (lang: Lang, body: string): string =>
  `<!doctype html><html lang="${lang}"><body style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#181d19;max-width:480px;margin:0 auto;padding:24px">${body}</body></html>`;
const button = (url: string, label: string): string =>
  `<p><a href="${url}" style="display:inline-block;background:#006b3f;color:#fff;text-decoration:none;padding:12px 24px;border-radius:24px">${label}</a></p>`;

/** `link` null: solo código (añadir un email a una cuenta ya abierta). */
export function codeMail(lang: Lang, to: string, code: string, link: string | null): Mail {
  const title = msg('O teu código de Colegas:')(lang);
  const ignore = msg('Caduca en 10 minutos. Se non o pediches ti, ignora esta mensaxe e non lle deas o código a ninguén.')(lang);
  return {
    to,
    subject: msg('{code} é o teu código de Colegas', { code })(lang),
    text: `${title} ${code}\n\n${link ? `${msg('Ou entra con esta ligazón:')(lang)}\n${link}\n\n` : ''}${ignore}\n`,
    html: layout(lang, `<p>${title}</p><p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0">${code}</p>${
      link ? button(link, msg('Entrar en Colegas')(lang)) : ''}<p style="color:#5a625c;font-size:14px">${ignore}</p>`),
  };
}

export function inviteMail(lang: Lang, to: string, username: string, origin: string): Mail {
  const created = (name: string) => msg('Creáronche unha conta en Colegas co nome {name}.', { name })(lang);
  const enter = msg('Entra con este email:')(lang);
  return {
    to,
    subject: msg('Xa tes conta en Colegas')(lang),
    text: `${created(username)}\n\n${enter} ${origin}\n`,
    html: layout(lang, `<p>${created(`<strong>${username}</strong>`)}</p><p>${enter}</p>${button(origin, msg('Abrir Colegas')(lang))}`),
  };
}
