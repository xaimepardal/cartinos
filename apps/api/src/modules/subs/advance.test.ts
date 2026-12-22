// Regla 31: pagos por adelantado, diferencias por cambio de precio y saldo a favor.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCents as eur, type AppNotification } from '@colegas/shared';
import { type ProductDetail, type ProductListResponse, type ShareDetail, type SummaryResponse } from '@colegas/shared/subs';
import { startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';

let env: TestEnv;
let root: Client, xaime: Client, andrea: Client, juan: Client, nadie: Client;
let ids: { root: number; xaime: number; andrea: number; juan: number };
let p: ProductDetail;
let aShare: number, jShare: number;

// Spotify 10 €, día 1: andrea 40 % (4 €), juan 3 € fijos. Mes en curso: decembro 2026 (ya hay cargo).
beforeEach(async () => {
  env = startTestApp('2026-12-01T12:00:00Z');
  [root, xaime, andrea, juan, nadie] = [env.client(), env.client(), env.client(), env.client(), env.client()];
  ids = {
    root: (await root.register('root')).id, // primer usuario: admin
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
  };
  await nadie.register('nadie');
  p = (await xaime.saveProduct('POST', '/api/products', {
    name: 'Spotify', monthlyCostCents: 1000, billingDay: 1,
    shares: [{ userId: ids.andrea, kind: 'percent', value: 4000 }, { userId: ids.juan, kind: 'fixed', value: 300 }],
  })).json;
  aShare = shareOf(p, ids.andrea).id;
  jShare = shareOf(p, ids.juan).id;
});
afterEach(() => env.close());

const at = (iso: string) => (env.clock.now = new Date(iso));
const shareOf = (d: ProductDetail, userId: number): ShareDetail => d.shares.find((s) => s.user.id === userId)!;
const detail = async (c: Client = xaime): Promise<ProductDetail> => (await c.get(`/api/products/${p.id}`)).json;
const mine = async (c: Client) => (await c.get('/api/products')).json as ProductListResponse;
const notices = async (c: Client): Promise<AppNotification[]> => (await c.get('/api/notifications')).json.notifications;
const summary = async (c: Client): Promise<SummaryResponse> => (await c.get('/api/me/summary')).json;
const advance = (c: Client, share: number, body: unknown) => c.post(`/api/shares/${share}/advance`, body);
const ahead = (s: ShareDetail) => s.ahead.map((c) => [c.period, c.amountCents, c.paidCents]);
const unpaid = (s: ShareDetail) => s.unpaid.map((c) => [c.period, c.amountCents, c.paidCents]);
const edit = (body: Record<string, unknown>, shares?: unknown[]) => xaime.saveProduct('PATCH', `/api/products/${p.id}`, {
  name: 'Spotify', billingDay: 1, monthlyCostCents: 1000,
  shares: shares ?? [{ userId: ids.andrea, kind: 'percent', value: 4000 }, { userId: ids.juan, kind: 'fixed', value: 300 }], ...body,
});

test('por meses: N primeros meses futuros sin pagar, ata un mes, límite de 24 y validación; no toca la deuda', async () => {
  const r = await advance(andrea, aShare, { months: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { debtPeriods: [], debtCents: 0, months: ['2027-01', '2027-02', '2027-03'], monthsCents: 1200, creditCents: 0 });
  let a = shareOf(await detail(), ids.andrea);
  assert.deepEqual(ahead(a), [['2027-01', 400, 400], ['2027-02', 400, 400], ['2027-03', 400, 400]]);
  assert.deepEqual([a.aheadCents, a.adjustCents, a.unpaidCents, a.creditCents], [1200, 0, 400, 0], 'decembro sigue pendente');
  assert.ok(a.ahead.every((c) => c.paidBy?.username === 'andrea' && c.canUnpay));
  assert.ok(!a.paid.some((c) => c.period > '2026-12'), 'los adelantados no salen entre los últimos pagados');
  const card = (await mine(andrea)).products[0]!;
  assert.deepEqual([card.myAheadUntil, card.myAheadMonths, card.myDebtCents], ['2027-03', 3, 400]);
  assert.deepEqual((await xaime.get('/api/products')).json.products[0].owedBy.map((o: { aheadUntil: string | null }) => o.aheadUntil), ['2027-03', null]);

  assert.deepEqual((await advance(xaime, aShare, { to: '2027-05' })).json.months, ['2027-04', '2027-05'], 'o propietario tamén');
  const all = await advance(root, aShare, { months: 24 });
  assert.equal(all.status, 200, 'o admin tamén; 19 meses nunha soa sentenza');
  assert.deepEqual([all.json.months[0], all.json.months.at(-1), all.json.months.length], ['2027-06', '2028-12', 19]);
  assert.deepEqual([(await advance(andrea, aShare, { months: 1 })).status, (await advance(andrea, aShare, { months: 1 })).json.error.code], [409, 'nothing_to_pay']);
  for (const body of [{ months: 0 }, { months: 25 }, { months: 1.5 }, { to: '2029-01' }, { to: '2026-12' }, { to: '2027-1' }, {}, { months: 1, to: '2027-01' }, { amountCents: 0 }]) {
    assert.equal((await advance(andrea, aShare, body)).status, 400, JSON.stringify(body));
  }

  // La sincronización perezosa no pisa los meses pagados: al vencer siguen pagados, sin cargo nuevo.
  at('2027-02-01T12:00:00Z');
  a = shareOf(await detail(), ids.andrea);
  assert.deepEqual(unpaid(a), [['2026-12', 400, 0]]);
  assert.deepEqual(a.paid.slice(0, 2).map((c) => [c.period, c.paidBy?.username]), [['2027-02', 'andrea'], ['2027-01', 'andrea']]);
  assert.equal(a.ahead[0]!.period, '2027-03');
});

test('por importe: deuda máis antiga, meses completos e o resto a favor, que cobre o seguinte cargo', async () => {
  await xaime.post(`/api/shares/${aShare}/charges`, { from: '2026-10', to: '2026-11', amountCents: 400 });
  const r = await advance(andrea, aShare, { amountCents: 2100 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { debtPeriods: ['2026-10', '2026-11', '2026-12'], debtCents: 1200, months: ['2027-01', '2027-02'], monthsCents: 800, creditCents: 100 });
  let a = shareOf(await detail(andrea), ids.andrea);
  assert.deepEqual([a.unpaidCents, a.creditCents, a.creditToRefund, a.aheadCents], [0, 100, false, 800]);
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 0);
  assert.deepEqual([(await mine(andrea)).products[0]!.myCreditCents, (await summary(andrea)).items[0]!.creditCents], [100, 100]);
  // Aviso agrupado ao propietario (regla 16): o pago da débeda e, aparte, o adianto co resto a favor.
  at('2026-12-01T12:06:00Z');
  await env.cron();
  assert.deepEqual((await notices(xaime)).filter((x) => x.kind === 'payment_marked').map((x) => [x.title, x.body]).sort(), [
    ['andrea marcou 3 pagamentos', `Total ${eur(1200)}: Spotify (outubro, novembro e decembro de 2026).`],
    ['andrea pagou por adiantado de Spotify', `Total ${eur(900)} (2 meses): Spotify (xaneiro e febreiro de 2027). A favor: ${eur(100)}.`],
  ]);

  // Marzo: o saldo cobre 1 € do cargo novo (en parte); queda 3 € de débeda desde marzo.
  at('2027-03-01T12:00:00Z');
  a = shareOf(await detail(andrea), ids.andrea);
  assert.deepEqual(unpaid(a), [['2027-03', 400, 100]]);
  assert.deepEqual([a.unpaid[0]!.fromCreditCents, a.unpaidCents, a.unpaidSince, a.creditCents], [100, 300, '2027-03', 0]);
  const card = (await mine(andrea)).products[0]!;
  assert.deepEqual([card.myDebtCents, card.myDebtSince, card.myDebtMonths], [300, '2027-03', 1]);

  // Importe menor que a débeda máis antiga: todo a favor e cóbrea en parte ao momento.
  const small = await advance(andrea, aShare, { amountCents: 50 });
  assert.deepEqual([small.json.debtPeriods, small.json.months, small.json.creditCents], [[], [], 50]);
  a = shareOf(await detail(andrea), ids.andrea);
  assert.deepEqual([unpaid(a), a.creditCents], [[['2027-03', 400, 150]], 0]);
  // Pagar o resto liquida o mes (paidCents = importe).
  await andrea.post(`/api/charges/${a.unpaid[0]!.id}/pay`);
  a = shareOf(await detail(andrea), ids.andrea);
  assert.deepEqual([a.unpaidCents, a.paid[0]!.paidCents, a.paid[0]!.canUnpay], [0, 400, true]);
});

test('permisos: debedor, propietario e admin; calquera outro 404 sen filtrar se existe; arquivado e baixa 409', async () => {
  for (const c of [andrea, xaime, root]) assert.equal((await advance(c, aShare, { months: 1 })).status, 200);
  const missing = await advance(juan, 99999, { months: 1 });
  for (const [c, share] of [[juan, aShare], [nadie, aShare], [andrea, jShare]] as const) {
    const r = await advance(c, share, { months: 1 });
    assert.deepEqual([r.status, r.json], [missing.status, missing.json], 'o mesmo 404 que un id que non existe');
  }
  assert.equal(missing.status, 404);
  // Devolver o saldo: só propietario/admin; o debedor 403; outros 404.
  assert.equal((await andrea.post(`/api/shares/${aShare}/refund`)).status, 403);
  assert.equal((await nadie.post(`/api/shares/${aShare}/refund`)).status, 404);
  // Quitar a juan: xa non adianta (409 share_ended); arquivar: 409 archived.
  await edit({}, [{ userId: ids.andrea, kind: 'percent', value: 4000 }]);
  assert.equal((await advance(xaime, jShare, { months: 1 })).json.error.code, 'share_ended');
  await xaime.del(`/api/products/${p.id}`);
  assert.equal((await advance(andrea, aShare, { months: 1 })).json.error.code, 'archived');
});

test('subida de prezo con meses adiantados: diferenza pendente de axuste que non é débeda ata que vence; despois si', async () => {
  await andrea.post(`/api/shares/${aShare}/pay-all`);
  await advance(andrea, aShare, { months: 3 });
  const r = await edit({ monthlyCostCents: 1500, priceFrom: '2027-02' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  let a = shareOf(r.json, ids.andrea);
  assert.deepEqual(ahead(a), [['2027-01', 400, 400], ['2027-02', 600, 400], ['2027-03', 600, 400]]);
  assert.deepEqual([a.adjustCents, a.unpaidCents], [400, 0]);
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 0, 'non é débeda mentres é futuro');
  const [n] = await notices(andrea);
  assert.equal(n!.body, `Dende febreiro de 2027 custa ${eur(1500)} ao mes. A túa parte: ${eur(600)} (antes ${eur(400)}). ` +
    `Nos meses xa pagados por adiantado hai unha diferenza de +${eur(400)}.`);

  // Chega o día de pago de febreiro: a diferenza pasa a débeda (saldo, home, desde cando, resumo e aviso do cron).
  at('2027-02-01T12:00:00Z');
  await env.cron();
  a = shareOf(await detail(andrea), ids.andrea);
  assert.deepEqual(unpaid(a), [['2027-02', 600, 400]]);
  assert.deepEqual([a.unpaidCents, a.unpaidSince, a.adjustCents], [200, '2027-02', 200]);
  const card = (await mine(andrea)).products[0]!;
  assert.deepEqual([card.myDebtCents, card.myDebtSince, card.myDebtMonths], [200, '2027-02', 1]);
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 200);
  assert.equal((await summary(andrea)).items[0]!.owedCents, 200);
  const owner = (await mine(xaime)).products[0]!.owedBy.find((o) => o.user.id === ids.andrea)!;
  assert.deepEqual([owner.cents, owner.since], [200, '2027-02']);
  const due = (await notices(andrea)).find((x) => x.kind === 'billing_due')!;
  assert.equal(due.body, `Envíalle ${eur(200)} a xaime (diferenza por cambio de prezo).`);
});

test('baixada de prezo: o exceso pasa a favor e cobre os cargos seguintes; cancelar un cambio volve cadrar', async () => {
  await andrea.post(`/api/shares/${aShare}/pay-all`);
  await advance(andrea, aShare, { months: 2 });
  const r = await edit({ monthlyCostCents: 500, priceFrom: '2027-01' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  let a = shareOf(r.json, ids.andrea);
  assert.deepEqual([ahead(a), a.creditCents, a.adjustCents], [[['2027-01', 200, 200], ['2027-02', 200, 200]], 400, 0]);
  assert.ok((await notices(andrea))[0]!.body.endsWith(`Pasan ao teu saldo a favor ${eur(400)}.`));

  // Cancelar a baixada (o prezo anterior dende xaneiro): os importes volven subir e o saldo cobre a diferenza.
  a = shareOf((await edit({ monthlyCostCents: 1000, priceFrom: '2027-01' })).json, ids.andrea);
  assert.deepEqual([ahead(a), a.creditCents, a.adjustCents], [[['2027-01', 400, 400], ['2027-02', 400, 400]], 0, 0]);
  // E outra vez a baixada; en marzo o saldo paga o cargo novo enteiro (sen quen o marcase, non se desmarca).
  await edit({ monthlyCostCents: 500, priceFrom: '2027-01' });
  at('2027-03-01T12:00:00Z');
  a = shareOf(await detail(andrea), ids.andrea);
  const march = a.paid.find((c) => c.period === '2027-03')!;
  assert.deepEqual([march.amountCents, march.paidCents, march.fromCreditCents, march.paidBy, march.canUnpay, a.creditCents], [200, 200, 200, null, false, 200]);
  assert.equal((await xaime.post(`/api/charges/${march.id}/unpay`)).json.error.code, 'paid_by_credit');
  // Cancelar unha subida programada: a diferenza desaparece.
  await advance(andrea, aShare, { months: 2 });
  a = shareOf((await edit({ monthlyCostCents: 2000, priceFrom: '2027-05' })).json, ids.andrea);
  assert.deepEqual([ahead(a), a.adjustCents, a.creditCents], [[['2027-04', 200, 200], ['2027-05', 800, 400]], 400, 0], 'o saldo (2 €) cobre parte');
  a = shareOf((await edit({ monthlyCostCents: 500, priceFrom: '2027-05' })).json, ids.andrea);
  assert.deepEqual([ahead(a), a.adjustCents, a.creditCents], [[['2027-04', 200, 200], ['2027-05', 200, 200]], 0, 200]);
});

test('editar a parte con meses adiantados: mesmo tratamento que o prezo', async () => {
  await advance(juan, jShare, { months: 2 });
  const r = await edit({}, [{ userId: ids.andrea, kind: 'percent', value: 4000 }, { userId: ids.juan, kind: 'fixed', value: 500 }]);
  const j = shareOf(r.json, ids.juan);
  assert.deepEqual([ahead(j), j.adjustCents], [[['2027-01', 500, 300], ['2027-02', 500, 300]], 400]);
  assert.equal(unpaid(j)[0]![1], 500, 'o pendente do mes en curso tamén (regla 6)');
  assert.match((await notices(juan))[0]!.body, /diferenza de \+4,00/);
  const back = shareOf((await edit({})).json, ids.juan);
  assert.deepEqual([ahead(back), back.adjustCents, back.creditCents], [[['2027-01', 300, 300], ['2027-02', 300, 300]], 0, 0]);
});

test('desmarcar un adianto bórrao e devolve ao saldo o que viña del; o oco cóbrase ao vencer', async () => {
  await andrea.post(`/api/shares/${aShare}/pay-all`);
  await advance(andrea, aShare, { months: 2 });
  // Saldo de 2 € en xaneiro (baixada só ese mes) que cobre a diferenza de febreiro ao volver subir.
  await edit({ monthlyCostCents: 500, priceFrom: '2027-01' });
  let a = shareOf((await edit({ monthlyCostCents: 1000, priceFrom: '2027-02' })).json, ids.andrea);
  assert.deepEqual([ahead(a), a.ahead[1]!.fromCreditCents, a.creditCents], [[['2027-01', 200, 200], ['2027-02', 400, 400]], 200, 200]);

  // juan non o ve; andrea só desmarca o que marcou ela; o propietario calquera.
  assert.equal((await juan.post(`/api/charges/${a.ahead[1]!.id}/unpay`)).status, 404);
  const r = await andrea.post(`/api/charges/${a.ahead[1]!.id}/unpay`);
  assert.deepEqual([r.status, r.json.removed], [200, true]);
  a = shareOf(await detail(andrea), ids.andrea);
  assert.deepEqual([ahead(a), a.creditCents], [[['2027-01', 200, 200]], 400]);

  // Febreiro vence: o oco énchese e o saldo pagao.
  at('2027-02-01T12:00:00Z');
  a = shareOf(await detail(andrea), ids.andrea);
  assert.deepEqual(a.paid.filter((c) => c.period >= '2027-01').map((c) => [c.period, c.amountCents, c.fromCreditCents]),
    [['2027-02', 400, 400], ['2027-01', 200, 0]]);
  assert.equal(a.creditCents, 0);
  // Avisos agrupados do adianto e do desfeito (regra 16).
  at('2027-02-01T12:10:00Z');
  await env.cron();
  // Marcar e desmarcar febreiro dentro da xanela anúlanse: queda o pago de decembro e o adianto de xaneiro.
  const owner = (await notices(xaime)).filter((x) => x.kind.startsWith('payment_')).map((x) => [x.title, x.body]);
  assert.deepEqual(owner.sort(), [
    ['andrea pagou Spotify', `Marcou como pagado ${eur(400)} de decembro de 2026.`],
    ['andrea pagou por adiantado de Spotify', `Total ${eur(400)} (un mes): Spotify (xaneiro de 2027).`],
  ]);
});

test('arquivar e quitar con adiantos: queda a devolver (visible a propietario e debedor); purge esixe devolvelo', async () => {
  await xaime.post(`/api/shares/${aShare}/charges`, { from: '2026-11', to: '2026-11', amountCents: 400 });
  await advance(andrea, aShare, { months: 3 });
  await advance(juan, jShare, { months: 2 });
  await juan.post(`/api/shares/${jShare}/pay-all`);
  // Quitar a juan: os seus 6 € adiantados quedan a devolver.
  await edit({}, [{ userId: ids.andrea, kind: 'percent', value: 4000 }]);
  let j = shareOf(await detail(), ids.juan);
  assert.deepEqual([j.active, j.creditCents, j.creditToRefund, j.ahead.length], [false, 600, true, 0]);
  const jCard = (await mine(juan)).products[0]!;
  assert.deepEqual([jCard.myCreditCents, jCard.myCreditToRefund], [600, true], 'juan segue vendo o produto co que se lle debe');
  assert.match((await notices(juan)).find((x) => x.kind === 'share_removed')!.body, /queda a devolver/);

  // Arquivar: os 12 € de andrea pasan a favor e cobren primeiro a súa débeda (novembro, 4 €; decembro xa non se cobra).
  assert.equal((await xaime.del(`/api/products/${p.id}`)).status, 204);
  const d = await detail();
  const a = shareOf(d, ids.andrea);
  assert.deepEqual([a.unpaidCents, a.creditCents, a.creditToRefund, a.ahead.length], [0, 800, true, 0]);
  assert.deepEqual((await mine(xaime)).products.map((x) => x.id), [p.id], 'o propietario segue vendo o arquivado');
  assert.deepEqual([(await mine(andrea)).products[0]!.myCreditCents, (await mine(andrea)).products[0]!.myCreditToRefund], [800, true]);
  assert.match((await notices(andrea)).find((x) => x.kind === 'product_archived')!.body, /a devolver/);

  // Purge: non mentres quede algo por devolver.
  assert.equal((await xaime.post(`/api/products/${p.id}/purge`, { name: 'Spotify' })).json.error.code, 'has_refund');
  assert.deepEqual((await xaime.post(`/api/shares/${jShare}/refund`)).json, { refundedCents: 600 });
  assert.deepEqual((await root.post(`/api/shares/${aShare}/refund`)).json, { refundedCents: 800 });
  assert.equal((await notices(andrea))[0]!.title, `root devolveuche ${eur(800)} de Spotify`);
  assert.deepEqual(shareOf(await detail(), ids.juan), undefined, 'xa non se lle debe nada a juan');
  assert.equal((await xaime.post(`/api/products/${p.id}/purge`, { name: 'Spotify' })).status, 204);
});

test('desarquivar con saldo a favor: o saldo paga os cargos novos', async () => {
  await advance(andrea, aShare, { months: 2 });
  await andrea.post(`/api/shares/${aShare}/pay-all`);
  await xaime.del(`/api/products/${p.id}`);
  at('2027-03-10T12:00:00Z');
  const r = await xaime.post(`/api/products/${p.id}/unarchive`);
  assert.equal(r.status, 200);
  at('2027-04-01T12:00:00Z');
  const a = shareOf(await detail(andrea), ids.andrea);
  assert.deepEqual([a.unpaidCents, a.creditCents, a.creditToRefund], [0, 400, false], 'abril (4 €) cuberto cos 8 € a favor');
  assert.equal(a.paid[0]!.period, '2027-04');
});

test('privacidade: un participante non ve adiantos nin saldo doutro (detalle, home, resumo, avisos)', async () => {
  await advance(andrea, aShare, { amountCents: 1450 });
  await advance(juan, jShare, { amountCents: 1000 });
  at('2026-12-01T12:10:00Z');
  await env.cron();
  for (const path of ['/api/products', `/api/products/${p.id}`, '/api/me', '/api/me/summary', '/api/notifications']) {
    const body = JSON.stringify((await andrea.get(path)).json);
    assert.ok(!body.includes('juan'), `andrea ve a juan en ${path}`);
  }
  const d = await detail(andrea);
  assert.deepEqual(d.shares.map((s) => s.user.username), ['andrea']);
  assert.deepEqual([shareOf(d, ids.andrea).creditCents, shareOf(d, ids.andrea).aheadCents], [250, 800]);
  // O propietario si ve os dous.
  const owner = (await mine(xaime)).products[0]!.owedBy.map((o) => [o.user.username, o.creditCents, o.aheadUntil]);
  assert.deepEqual(owner, [['andrea', 250, '2027-02'], ['juan', 100, '2027-02']]);
});

test('/me/summary cadra: pagado = diñeiro entregado (débeda, adiantos e saldo), sen contar dúas veces o saldo usado', async () => {
  await xaime.post(`/api/shares/${aShare}/charges`, { from: '2026-10', to: '2026-11', amountCents: 400 });
  await advance(andrea, aShare, { amountCents: 2100 });
  let s = await summary(andrea);
  assert.deepEqual([s.items[0]!.paidCents, s.items[0]!.owedCents, s.items[0]!.creditCents, s.totals.creditCents], [2100, 0, 100, 100]);
  // O propietario: o que lle deben segue igual (juan 3 €) e os meses futuros aínda non son custo.
  const before = (await summary(xaime)).items[0]!;
  assert.deepEqual([before.receivableCents, before.months, before.creditCents], [300, 3, 100]);
  // Marzo: o saldo (1 €) úsase e non se conta dúas veces; débeda 3 €.
  at('2027-03-01T12:00:00Z');
  s = await summary(andrea);
  assert.deepEqual([s.items[0]!.paidCents, s.items[0]!.owedCents, s.items[0]!.creditCents], [2100, 300, 0]);
  assert.equal(s.totals.owedCents, (await andrea.get('/api/me')).json.totals.owesCents);
  // Baixada de prezo con meses pagados: o pagado non cambia (o exceso queda a favor).
  await advance(andrea, aShare, { months: 2 });
  await edit({ monthlyCostCents: 500, priceFrom: '2027-04' });
  s = await summary(andrea);
  assert.deepEqual([s.items[0]!.paidCents, s.items[0]!.owedCents, s.items[0]!.creditCents], [2100 + 800, 0, 100], 'o exceso (4 €) cobre marzo (3 €)');
  const owner = await summary(xaime);
  assert.equal(owner.items[0]!.receivableCents, (await xaime.get('/api/me')).json.totals.owedCents);
});
