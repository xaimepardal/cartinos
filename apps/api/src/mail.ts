import type { AppEnv } from './context.ts';
import { HttpError } from './http.ts';

export type Mail = { to: string; subject: string; text: string; html: string };
export type SendMail = (mail: Mail) => Promise<void>;
type FetchFn = (req: Request) => Promise<Response>;

const TIMEOUT_MS = 10_000;

/** Envío con Resend. RESEND_API_URL solo se usa en local (scripts/dev.ts). */
export function mailer(env: AppEnv, fetchFn: FetchFn): SendMail {
  return async (mail) => {
    if (!env.RESEND_API_KEY || !env.MAIL_FROM) {
      console.error('email: faltan RESEND_API_KEY o MAIL_FROM');
      throw new HttpError(503, 'email_unavailable', 'O envío de emails non está configurado.');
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
    throw new HttpError(502, 'email_failed', 'Non se puido enviar o email. Téntao de novo nuns minutos.');
  };
}

const layout = (body: string): string =>
  `<!doctype html><html lang="gl"><body style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#181d19;max-width:480px;margin:0 auto;padding:24px">${body}</body></html>`;
const button = (url: string, label: string): string =>
  `<p><a href="${url}" style="display:inline-block;background:#006b3f;color:#fff;text-decoration:none;padding:12px 24px;border-radius:24px">${label}</a></p>`;

/** `link` null: solo código (añadir un email a una cuenta ya abierta). */
export function codeMail(to: string, code: string, link: string | null): Mail {
  const ignore = 'Caduca en 10 minutos. Se non o pediches ti, ignora esta mensaxe e non lle deas o código a ninguén.';
  return {
    to,
    subject: `${code} é o teu código de Colegas`,
    text: `O teu código de Colegas: ${code}\n\n${link ? `Ou entra con esta ligazón:\n${link}\n\n` : ''}${ignore}\n`,
    html: layout(`<p>O teu código de Colegas:</p><p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0">${code}</p>${
      link ? button(link, 'Entrar en Colegas') : ''}<p style="color:#5a625c;font-size:14px">${ignore}</p>`),
  };
}

export function inviteMail(to: string, username: string, origin: string): Mail {
  return {
    to,
    subject: 'Xa tes conta en Colegas',
    text: `Creáronche unha conta en Colegas co nome ${username}.\n\nEntra con este email en ${origin}\n`,
    html: layout(`<p>Creáronche unha conta en Colegas co nome <strong>${username}</strong>.</p><p>Entra con este email:</p>${button(origin, 'Abrir Colegas')}`),
  };
}
