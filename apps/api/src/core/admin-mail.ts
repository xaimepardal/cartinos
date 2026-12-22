// Regla 40: correo a los administradores con las denuncias, altas y bajas nuevas, solo en número. Sale del cron y no de cada
// petición: así se agrupa, no gasta el cupo de los códigos de acceso y un fallo del envío no afecta a quien denuncia o se va.
import type { Lang } from '@colegas/shared';
import { all, first, run, type Db } from './d1.ts';
import { adminMail, type SendMail } from './mail.ts';
import { LANG_SQL } from './notify.ts';

export const ADMIN_MAIL_KEY = 'admin_mail';
/** Por administrador: entre todos, unos 8 correos al día de los 10 que dejan libres los códigos (DAILY_MAILS). */
export const ADMIN_MAIL_INTERVAL_MS = 3 * 3600_000;

export type AdminNews = { reports: number; deleted: number; registered: number };
/** `since`: lo anterior ya se envió. `at`: último intento; si falla, `since` no avanza y se reintenta al cumplirse el intervalo. */
type State = { since: string; at: string | null };

export async function mailAdmins(db: Db, now: Date, origin: string, sendMail: SendMail): Promise<number> {
  const until = now.toISOString();
  const saved = await first<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', ADMIN_MAIL_KEY);
  if (!saved) {
    // Primera vez: solo cuenta lo que pase a partir de ahora.
    await run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING', ADMIN_MAIL_KEY, JSON.stringify({ since: until, at: null } satisfies State));
    return 0;
  }
  const { since, at } = JSON.parse(saved.value) as State;
  if (at !== null && now.getTime() - Date.parse(at) < ADMIN_MAIL_INTERVAL_MS) return 0;

  // Altas: las que hace un admin no tienen condiciones aceptadas al crearse.
  const news = (await first<AdminNews>(db,
    `SELECT (SELECT count(*) FROM reports WHERE created_at > ?1 AND created_at <= ?2) AS reports,
            (SELECT count(*) FROM users WHERE deleted_at > ?1 AND deleted_at <= ?2) AS deleted,
            (SELECT count(*) FROM users WHERE created_at > ?1 AND created_at <= ?2 AND terms_accepted_at = created_at AND is_admin = 0) AS registered`,
    since, until))!;
  if (news.reports + news.deleted + news.registered === 0) return 0;
  const admins = await all<{ email: string; lang: Lang }>(db,
    `SELECT u.email, ${LANG_SQL} AS lang FROM users u WHERE u.is_admin = 1 AND u.disabled_at IS NULL AND u.email IS NOT NULL`);
  if (admins.length === 0 || (at !== null && now.getTime() - Date.parse(at) < ADMIN_MAIL_INTERVAL_MS * admins.length)) return 0;

  const claimed = JSON.stringify({ since, at: until } satisfies State);
  // Dos crons a la vez: solo envía el que cambia el valor.
  const { changes } = await run(db, 'UPDATE settings SET value = ? WHERE key = ? AND value = ?', claimed, ADMIN_MAIL_KEY, saved.value);
  if (changes === 0) return 0;
  let sent = 0;
  let error: unknown;
  for (const { email, lang } of admins) {
    try {
      await sendMail(adminMail(lang, email, news, origin));
      sent++;
    } catch (err) {
      error = err;
    }
  }
  // Con que le llegue a uno, se da por enviado: repetirlo duplicaría el de los demás.
  if (sent === 0) throw error;
  await run(db, 'UPDATE settings SET value = ? WHERE key = ? AND value = ?', JSON.stringify({ since: until, at: until } satisfies State), ADMIN_MAIL_KEY, claimed);
  return sent;
}
