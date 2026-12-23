import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimedShare, EXACT_SETTLE_MAX, netBalances, scaleItems, settle, splitEqual, type Transfer } from './index.ts';

const apply = (nets: Map<number, number>, ts: Transfer[]) => {
  const left = new Map(nets);
  for (const t of ts) {
    assert.ok(t.amountCents > 0);
    left.set(t.from, left.get(t.from)! + t.amountCents);
    left.set(t.to, left.get(t.to)! - t.amountCents);
  }
  return [...left.values()].every((v) => v === 0);
};

test('splitEqual reparte os céntimos sobrantes', () => {
  assert.deepEqual(splitEqual(1000, [3, 1, 2]), [
    { userId: 1, amountCents: 334 }, { userId: 2, amountCents: 333 }, { userId: 3, amountCents: 333 },
  ]);
  assert.deepEqual(splitEqual(5, [7]), [{ userId: 7, amountCents: 5 }]);
});

test('netBalances: pagado − consumido; unha transferencia compensa', () => {
  const b = netBalances([
    { paidBy: 1, amountCents: 900, splits: splitEqual(900, [1, 2, 3]) },
    { paidBy: 2, amountCents: 300, splits: [{ userId: 1, amountCents: 300 }] },
  ]);
  assert.deepEqual(Object.fromEntries(b), { 1: { paid: 900, owed: 600 }, 2: { paid: 300, owed: 300 }, 3: { paid: 0, owed: 300 } });
});

test('settle atopa o mínimo exacto (mellor ca voraz)', () => {
  // Dous subgrupos que suman cero: {1,3} e {2,4,5} → 3 transferencias (o voraz faría 4).
  const nets = new Map([[1, 600], [2, 500], [3, -600], [4, -300], [5, -200]]);
  const ts = settle(nets);
  assert.ok(apply(nets, ts));
  assert.equal(ts.length, 3);
  assert.deepEqual(settle(new Map([[1, 0], [2, 0]])), []);
});

test('settle: aleatorio, cadra sempre e nunca pasa de n − 1', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let k = 0; k < 200; k++) {
    const n = 2 + Math.floor(rnd() * (EXACT_SETTLE_MAX + 4));
    const vals = Array.from({ length: n - 1 }, () => Math.round((rnd() - 0.5) * 4) * 500);
    vals.push(-vals.reduce((a, b) => a + b, 0));
    const nets = new Map(vals.map((v, i) => [i + 1, v]));
    const ts = settle(nets);
    assert.ok(apply(nets, ts));
    assert.ok(ts.length <= Math.max(0, vals.filter((v) => v !== 0).length - 1));
  }
});

test('produtos: axustar a diferenza cadra sempre e ningún queda a cero', () => {
  for (const [amounts, total] of [[[1000, 500, 250], 1801], [[1, 1, 9998], 5000], [[3333, 3333, 3333], 10000], [[1, 5000], 2]] as [number[], number][]) {
    const out = scaleItems(amounts, total);
    assert.equal(out.reduce((a, b) => a + b, 0), total, JSON.stringify(out));
    assert.ok(out.every((c) => c >= 1), JSON.stringify(out));
  }
  assert.equal(claimedShare([{ amountCents: 1001, claimedBy: [2, 1] }, { amountCents: 300, claimedBy: [] }], 1), 501);
});
