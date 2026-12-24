// Regla 42: avisos de lo que pasa en un bote. En uno privado, cada uno solo se entera de los gastos y pagos que puede ver.
import { listJoin, moneyText, sentences, type Text } from '@colegas/shared';
import type { Split } from '@colegas/shared/pots';
import { groupDigest } from '../../core/groups.ts';
import type { ActivityEvent, ActivityInfo, ActivitySource } from '../../core/module.ts';
import type { NotificationItem } from '../../core/notify.ts';
import { POT, potUrl } from './group.ts';
import { msg } from './i18n.ts';

/** Un gasto tal como quedó tras el cambio (o como era, al borrarlo). */
export type ExpenseData = {
  title: string; cents: number;
  /** Quién paga y quién lo creó. */
  by: number[];
  splits: Split[];
  /** El bote era público: lo veían todos. */
  open: boolean;
  /** Al editar: el título que veía quien ya no participa. */
  was?: string;
  /** Se reparte por productos: lo ven todos. */
  items?: boolean;
  /** Pasado desde Subscricións. */
  charge?: boolean;
};
/** Lo que `actor` eligió en un ticket: su parte antes y ahora, y lo que marcó como pagado a `payer`. */
export type ClaimData = Omit<ExpenseData, 'was'> & { mine: number; was: number; paid: number; payer: number };
export type PaymentData = { from: number; to: number; fromName: string; toName: string; cents: number; open: boolean };

export const expenseData = (open: boolean, e: { title: string; amountCents: number; paidBy: number; createdBy: number; splits: Split[]; byItems?: boolean }): ExpenseData =>
  ({ title: e.title, cents: e.amountCents, by: [e.paidBy, e.createdBy], splits: e.splits, open, ...(e.byItems ? { items: true } : {}) });

type Info = ActivityInfo & { visibility: 'private' | 'public' };
const MAX_ITEMS = 4;

const shareOf = (d: ExpenseData, userId: number) => d.splits.find((s) => s.userId === userId)?.amountCents ?? 0;
const itemText = (d: ExpenseData): Text => (lang) => `«${d.title}» (${moneyText(d.cents)(lang)})`;
const listText = (items: Text[]): Text => (lang) =>
  listJoin([...items.slice(0, MAX_ITEMS), ...(items.length > MAX_ITEMS ? [msg('{n} máis', { n: items.length - MAX_ITEMS })] : [])].map((t) => t(lang)), lang);
const mineText = (cents: number): Text | false => cents > 0 && msg('A túa parte: {amount}.', { amount: moneyText(cents) });

type Change = { verb: 'add' | 'edit' | 'delete' | 'ticket' | 'unticket' | 'out'; d: ExpenseData };

/** Lo que cambió un gasto a ojos de `userId`; null si no lo ve o quedó en nada. */
function changeFor(list: ActivityEvent[], userId: number, isPublic: boolean): Change | null {
  const sees = (d: ExpenseData) => d.items || (d.open && isPublic) || d.by.includes(userId) || d.splits.some((s) => s.userId === userId);
  const last = list.at(-1)!;
  const d = last.data as ExpenseData;
  const added = list[0]!.verb === 'add';
  if (added && last.verb === 'delete') return null;
  const edits = list.filter((e) => e.verb === 'edit');
  if (!sees(d)) {
    // Salió del gasto al editarlo (o se borró después): solo se le dice lo que ya veía.
    const before = edits.find((e) => (e.data.out as number[]).includes(userId));
    return before && !added ? { verb: 'out', d: { ...d, title: before.data.was } } : null;
  }
  if (last.verb === 'delete') return { verb: 'delete', d };
  return { verb: added ? 'add' : edits.length > 0 ? 'edit' : last.verb as 'ticket' | 'unticket', d };
}

function changeText({ verb, d }: Change, user: string, userId: number): Text {
  const what = { user, title: d.title };
  const amount = moneyText(d.cents);
  switch (verb) {
    case 'add': if (d.items) return msg('{user} subiu o ticket «{title}» ({amount}). Escolle o que é teu.', { ...what, amount });
      return sentences(msg('{user} apuntou «{title}» ({amount}).', { ...what, amount }), mineText(shareOf(d, userId)));
    case 'edit': return sentences(msg('{user} cambiou «{title}» ({amount}).', { ...what, amount }), mineText(shareOf(d, userId)));
    case 'delete': return msg('{user} borrou «{title}» ({amount}).', { ...what, amount });
    case 'ticket': return msg('{user} engadiu o ticket de «{title}».', what);
    case 'unticket': return msg('{user} borrou o ticket de «{title}».', what);
    case 'out': return msg('{user} quitoute de «{title}».', what);
  }
}

function expensesNotice(changes: Change[], user: string, name: string, userId: number): { title: Text; body: Text } {
  if (changes.length === 1) {
    const { verb } = changes[0]!;
    return {
      title: verb === 'add' ? msg('Novo gasto en «{name}»', { name }) : verb === 'delete' ? msg('Gasto borrado en «{name}»', { name }) : msg('Gasto cambiado en «{name}»', { name }),
      body: changeText(changes[0]!, user, userId),
    };
  }
  if (changes.every((c) => c.verb === 'add')) {
    return {
      title: msg('{user} apuntou {n} gastos en «{name}»', { user, n: changes.length, name }),
      body: sentences(
        msg('Total {total}: {list}.', { total: moneyText(changes.reduce((n, c) => n + c.d.cents, 0)), list: listText(changes.map((c) => itemText(c.d))) }),
        mineText(changes.reduce((n, c) => n + shareOf(c.d, userId), 0)),
      ),
    };
  }
  const rest = changes.length - MAX_ITEMS;
  return {
    title: msg('{user} fixo {n} cambios nos gastos de «{name}»', { user, n: changes.length, name }),
    body: sentences(...changes.slice(0, MAX_ITEMS).map((c) => changeText(c, user, userId)), rest > 0 && msg('E {n} máis.', { n: rest })),
  };
}

/** Débedas de Subscricións: quien debía sabe que alí xa constan como pagadas. */
function chargesNotice(changes: Change[], user: string, name: string): { title: Text; body: Text } {
  const n = changes.length;
  const amount = moneyText(changes.reduce((t, c) => t + c.d.cents, 0));
  return {
    title: msg('Débedas de subscrición en «{name}»', { name }),
    body: n === 1 ? msg('{user} pasou 1 cargo ({amount}) ao bote. En Subscricións queda pagado.', { user, amount })
      : msg('{user} pasou {n} cargos ({amount}) ao bote. En Subscricións quedan pagados.', { user, n, amount }),
  };
}

function paymentsNotice(list: ActivityEvent[], user: string, name: string): { kind: string; title: Text; body: Text } {
  const texts = list.map(({ verb, data }) => {
    const p = data as PaymentData;
    const what = { user, from: p.fromName, to: p.toName, amount: moneyText(p.cents) };
    if (verb === 'settle' && p.fromName === user) return msg('{user} pagou {amount} a {to}.', what);
    if (verb === 'settle' && p.toName === user) return msg('{user} marcou que {from} lle pagou {amount}.', what);
    return verb === 'settle' ? msg('{user} marcou que {from} lle pagou {amount} a {to}.', what) : msg('{user} desmarcou o pagamento de {amount} de {from} a {to}.', what);
  });
  const rest = texts.length - MAX_ITEMS;
  const settled = list.some((e) => e.verb === 'settle');
  return {
    kind: settled ? 'pot_settled' : 'pot_unsettled',
    title: list.length > 1 ? msg('{n} cambios nos pagamentos de «{name}»', { n: list.length, name }) : settled ? msg('Pagamento en «{name}»', { name }) : msg('Pagamento desmarcado en «{name}»', { name }),
    body: sentences(...texts.slice(0, MAX_ITEMS), rest > 0 && msg('E {n} máis.', { n: rest })),
  };
}

/** Lo elegido en un ticket. Si `userId` puede ver el pago, va en el mismo aviso. */
function claimNotice(list: ActivityEvent[], user: string, name: string, userId: number, isPublic: boolean): { kind: string; title: Text; body: Text } | null {
  const first = list[0]!.data as ClaimData;
  const last = list.at(-1)!.data as ClaimData;
  const paid = last.payer === userId || (last.open && isPublic) ? list.reduce((n, e) => n + (e.data as ClaimData).paid, 0) : 0;
  if (paid === 0 && first.was === last.mine) return null;
  const what = { user, title: last.title };
  return {
    kind: paid > 0 ? 'pot_settled' : 'pot_expense',
    title: msg('Ticket «{title}» en «{name}»', { title: last.title, name }),
    body: sentences(
      last.mine === 0 ? msg('{user} xa non ten nada en «{title}».', what) : msg('{user} escolleu o seu en «{title}»: {amount}.', { ...what, amount: moneyText(last.mine) }),
      paid > 0 && msg('Marcou {amount} como pagado.', { amount: moneyText(paid) }),
    ),
  };
}

const EXPENSE_VERBS = new Set(['add', 'edit', 'delete', 'ticket', 'unticket']);

export const potActivity: ActivitySource<Info> = {
  info: `SELECT json_object('name', name, 'visibility', visibility, 'members',
           json((SELECT json_group_array(user_id) FROM pot_members WHERE pot_id = a.target_id))) FROM pots WHERE id = a.target_id`,
  digest: ({ targetId, actor, info, events }) => {
    const url = potUrl(targetId);
    const user = actor.username;
    const isPublic = info.visibility === 'public';
    const expenses = [...Map.groupBy(events.filter((e) => EXPENSE_VERBS.has(e.verb)), (e) => e.ref).values()];
    const deleted = new Set(events.filter((e) => e.verb === 'delete').map((e) => e.ref));
    const claims = [...Map.groupBy(events.filter((e) => e.verb === 'claim' && !deleted.has(e.ref)), (e) => e.ref).values()];
    // Marcar y desmarcar el mismo pago se anulan.
    const payments = [...Map.groupBy(events.filter((e) => e.verb === 'settle' || e.verb === 'unsettle'), (e) => e.ref).values()]
      .flatMap((list) => (list.length === 1 ? list : []));
    const items: NotificationItem[] = [];
    for (const userId of info.members) {
      const changes = expenses.flatMap((list) => changeFor(list, userId, isPublic) ?? []);
      const charges = changes.filter((c) => c.verb === 'add' && c.d.charge && shareOf(c.d, userId) > 0);
      const others = changes.filter((c) => !charges.includes(c));
      if (charges.length > 0) items.push({ userId, kind: 'pot_expense', url, ...chargesNotice(charges, user, info.name) });
      if (others.length > 0) items.push({ userId, kind: 'pot_expense', url, ...expensesNotice(others, user, info.name, userId) });
      for (const list of claims) {
        const notice = claimNotice(list, user, info.name, userId, isPublic);
        if (notice) items.push({ userId, url, ...notice });
      }
      const paid = payments.filter(({ data: p }) => (p.open && isPublic) || p.from === userId || p.to === userId);
      if (paid.length > 0) items.push({ userId, url, ...paymentsNotice(paid, user, info.name) });
    }
    return [...items, ...groupDigest(POT, targetId, user, info, events)];
  },
};
