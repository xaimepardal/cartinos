import { parseEuros, type AdminUser, type AdminUserDetail } from '@colegas/shared';
import type { AdminCharge, AdminChargeListResponse, SubsAdminDetail, SubsAdminUser, SummaryItem } from '@colegas/shared/subs';
import { chip, fill, iconButton, line, linkRow, when, type UserPage } from '../../core/lib/admin-user.ts';
import { adminApi, ask } from '../../core/lib/admin.ts';
import type { ModuleAdmin } from '../../core/lib/module.ts';
import { $, api, formatCents, formatPercent, h, handleError, HttpError, hundredthsToInput, monthLabel, setFieldError, toast } from '../../core/lib/ui.ts';
import { productThumb } from './products.ts';
import { tr } from './i18n.ts';

export const subsAdmin: ModuleAdmin = {
  userLine: ({ totals: t }: AdminUser & SubsAdminUser) => line(
    tr('Debe '), h('span', { class: t.owesCents > 0 ? 'amount-owe' : '' }, formatCents(t.owesCents)),
    tr(' · Débenlle '), h('span', { class: t.owedCents > 0 ? 'amount-owed' : '' }, formatCents(t.owedCents)),
  ),
  userFilters: [{ label: tr('Con débeda'), test: (u: AdminUser & SubsAdminUser) => u.totals.owesCents > 0 }],
  userPanel,
};

function renderSummary(data: AdminUserDetail & SubsAdminDetail): void {
  const t = data.summary.totals;
  const cell = (label: string, cents: number, cls: string) => h('div', null, h('dt', null, label), h('dd', { class: cents > 0 ? cls : '' }, formatCents(cents)));
  $('#totals').replaceChildren(
    cell(tr('Pagado'), t.paidCents, ''), cell(tr('Debe'), t.owedCents, 'amount-owe'), cell(tr('Débenlle'), t.receivableCents, 'amount-owed'),
    ...(t.creditCents > 0 ? [cell(tr('A favor'), t.creditCents, 'amount-owed')] : []),
  );
  fill('#product-list', data.summary.items.map(productItem), tr('Ningunha.'));
}

function productItem(it: SummaryItem): HTMLLIElement {
  const owner = it.role === 'owner';
  const amount = owner ? it.receivableCents : it.owedCents;
  return linkRow(`/product?id=${it.product.id}`, productThumb(it.product), it.product.name, [
    ...(owner ? [chip(tr('Propietario'), 'chip--success')] : []),
    ...(it.product.archived ? [chip(tr('Arquivada'))] : !owner && it.shareBasisPoints === 0 ? [chip(tr('Xa non participa'))] : []),
  ], [
    line(owner ? tr('Custoulle ') : tr('Pagou '), formatCents(it.paidCents), ` · ${tr('a súa parte: {part}', { part: formatPercent(it.shareBasisPoints) })}`),
    amount > 0 ? line(owner ? tr('Débenlle ') : tr('Debe '), h('span', { class: owner ? 'amount-owed' : 'amount-owe' }, formatCents(amount))) : line(tr('Ao día')),
    it.creditCents > 0 ? line(owner ? tr('Saldo a favor dos participantes: ') : tr('A favor: '), formatCents(it.creditCents)) : null,
  ]);
}

/** <AdminPanel>: pestañas Subscricións y Cargos. */
function userPanel(page: UserPage): ReturnType<NonNullable<ModuleAdmin['userPanel']>> {
  let username = '';
  const chargesMore = $<HTMLButtonElement>('#charges-more');
  let charges: AdminCharge[] = [];
  let chargeSeq = 0;

  /** Con `more` añade una página; si no, vuelve a pedir lo que ya se veía. */
  async function loadCharges(more = false): Promise<void> {
    const mine = ++chargeSeq;
    const pending = $<HTMLInputElement>('input[name=charges]:checked').value === 'pending' ? 1 : 0;
    const fetchPage = (offset: number) => adminApi<AdminChargeListResponse>('GET', `/users/${page.id}/charges?pending=${pending}&offset=${offset}`);
    chargesMore.disabled = true;
    try {
      const next = more ? [...charges] : [];
      const target = more ? next.length + 1 : Math.max(1, charges.length);
      let hasMore = true;
      while (hasMore && next.length < target) {
        const res = await fetchPage(next.length);
        if (mine !== chargeSeq) return;
        next.push(...res.charges);
        hasMore = res.hasMore;
      }
      charges = next;
      fill('#charge-list', charges.map(chargeItem), pending ? tr('Non debe nada.') : tr('Aínda non ten cargos.'));
      chargesMore.hidden = !hasMore;
    } catch (err) {
      handleError(err);
    } finally {
      if (mine === chargeSeq) chargesMore.disabled = false;
    }
  }

  function chargeItem(c: AdminCharge): HTMLLIElement {
    const due = c.amountCents - c.paidCents;
    const paid = c.paidAt !== null;
    const waived = !paid && c.amountCents === 0;
    const month = monthLabel(c.period);
    const what = `${c.product.name}, ${month}`;
    const status = paid
      ? line(tr('Pagado '), when(c.paidAt!), c.paidBy ? tr(' · marcouno {user}', { user: c.paidBy.username }) : c.fromCreditCents > 0 ? tr(' · con saldo a favor') : null)
      : waived ? line(tr('Condonado'))
        : line(tr('Débelle '), h('span', { class: 'amount-owe' }, formatCents(due)), tr(' a {user}', { user: c.owner.username }), c.paidCents > 0 ? ` ${tr('(pagou {paid} de {total})', { paid: formatCents(c.paidCents), total: formatCents(c.amountCents) })}` : null);
    const change = async (path: string, done: string) => {
      await page.act(() => api('POST', `/charges/${c.id}/${path}`), done);
      await loadCharges();
    };
    return h('li', { class: 'list-item' },
      productThumb(c.product, 'avatar--sm'),
      h('span', { class: 'list-item__content' },
        h('a', { class: 'list-item__headline', href: `/product?id=${c.product.id}` }, c.product.name),
        line(paid ? `${month} · ${formatCents(c.amountCents)}` : month),
        status),
      // Un archivado no se corrige (regla 24).
      !paid && !c.product.archived ? iconButton('edit', tr('Corrixir o importe de {what}', { what }), () => editCharge(c)) : null,
      !paid && !waived ? iconButton('check', tr('Marcar como pagado {what}', { what }), () => change('pay', tr('{month} marcado como pagado', { month }))) : null,
      c.canUnpay ? iconButton('undo', tr('Desmarcar o pagamento de {what}', { what }), async () => {
        if (await ask(tr('Desmarcar o pagamento?'), `${what} (${formatCents(c.paidCents)}). ${tr('Se é dun mes futuro, bórrase o adianto.')}`, tr('Desmarcar'))) {
          await change('unpay', tr('Pagamento desmarcado'));
        }
      }) : null);
  }

  for (const input of document.querySelectorAll('input[name=charges]')) {
    input.addEventListener('change', () => {
      charges = [];
      void loadCharges();
    });
  }
  chargesMore.addEventListener('click', () => void loadCharges(true));

  const chargeDialog = $<HTMLDialogElement>('#charge-dialog');
  const chargeAmount = $<HTMLInputElement>('#charge-amount');
  const chargeOk = $<HTMLButtonElement>('#charge-ok');
  let editing: AdminCharge | null = null;

  function editCharge(c: AdminCharge): void {
    editing = c;
    $('#charge-intro').textContent = `${c.product.name}, ${monthLabel(c.period)}. ${tr('Só cambia este mes e avisarase a {user}.', { user: username })}`;
    chargeAmount.value = hundredthsToInput(c.amountCents);
    setFieldError(chargeAmount, null);
    chargeOk.disabled = false;
    chargeDialog.showModal();
    chargeAmount.select();
  }

  chargeAmount.addEventListener('input', () => {
    const invalid = parseEuros(chargeAmount.value) === null;
    setFieldError(chargeAmount, chargeAmount.value && invalid ? tr('Importe non válido (p. ex. 4,99).') : null);
    chargeOk.disabled = invalid;
  });
  $('#charge-cancel').addEventListener('click', () => chargeDialog.close());
  $('#charge-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amountCents = parseEuros(chargeAmount.value);
    if (!editing || amountCents === null) return;
    const charge = editing;
    chargeOk.disabled = true;
    try {
      await api('PATCH', `/charges/${charge.id}`, { amountCents });
      chargeDialog.close();
      toast(amountCents === 0 ? tr('Mes condonado') : tr('Importe corrixido'));
      await Promise.all([page.reload(), loadCharges()]);
    } catch (err) {
      chargeOk.disabled = false;
      if (err instanceof HttpError && err.status === 400) setFieldError(chargeAmount, err.message);
      else handleError(err);
    }
  });

  return {
    render(data: AdminUserDetail & SubsAdminDetail) {
      username = data.user.username;
      renderSummary(data);
    },
    tabs: { cargos: () => loadCharges() },
  };
}
