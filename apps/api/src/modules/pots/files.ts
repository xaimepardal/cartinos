// Tickets dos gastos en R2 (tickets/<expenseId>).
import { MAX_TICKET_BYTES, type TicketType } from '@colegas/shared/pots';
import { HttpError, readBody } from '../../core/http.ts';
import { msg } from './i18n.ts';

export const ticketKey = (expenseId: number) => `tickets/${expenseId}`;
/** SET de pot_expenses ao quitar o ticket. */
export const NO_TICKET = 'ticket_type = NULL, ticket_bytes = 0, ticket_by = NULL';

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);

/** Tipo polos bytes de cabeceira, non pola extensión nin o Content-Type. */
export function sniffTicket(b: Uint8Array): TicketType | null {
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  return null;
}

export async function readTicket(req: Request): Promise<{ data: Uint8Array; type: TicketType }> {
  const data = await readBody(req, MAX_TICKET_BYTES, new HttpError(413, 'ticket_too_large', msg('O ticket supera os 10 MB.')));
  const type = sniffTicket(data);
  if (!type) throw new HttpError(400, 'invalid_ticket', msg('O ticket debe ser PDF, JPEG ou PNG.'));
  return { data, type };
}
