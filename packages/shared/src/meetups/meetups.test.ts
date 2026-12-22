import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDay, todayOf, weekdayIndex } from '../core/index.ts';
import { availableForAll, countDay, freeForAll, indexMarks, monthGrid } from './index.ts';

test('monthGrid empeza en luns e remata en domingo', () => {
  const dec = monthGrid('2026-12');
  assert.deepEqual([dec[0], dec.at(-1), dec.length], ['2026-11-30', '2027-01-03', 35]);
  const feb = monthGrid('2027-02'); // 1/2/2027 é luns
  assert.deepEqual([feb[0], feb.length], ['2027-02-01', 28]);
  assert.equal(monthGrid('2026-03').length, 42);
  assert.equal(weekdayIndex('2026-12-14'), 0);
});

test('isDay e todayOf (Madrid)', () => {
  assert.ok(isDay('2028-02-29'));
  assert.ok(!isDay('2027-02-29') && !isDay('2026-1-01') && !isDay(20261201));
  assert.equal(todayOf(new Date('2026-12-14T23:30:00Z')), '2026-12-15');
});

test('dispoñibilidade: por defecto ninguén ocupado; filtro, todos libres', () => {
  const idx = indexMarks([
    { userId: 1, day: '2026-12-20', status: 'free' },
    { userId: 2, day: '2026-12-20', status: 'free' },
    { userId: 2, day: '2026-12-21', status: 'busy' },
  ]);
  assert.deepEqual(countDay(idx, [1, 2, 3], '2026-12-20'), { free: 2, busy: 0, unmarked: 1 });
  assert.ok(availableForAll(countDay(idx, [1, 2, 3], '2026-12-20')));
  assert.ok(!availableForAll(countDay(idx, [1, 2, 3], '2026-12-21')));
  assert.ok(freeForAll(countDay(idx, [1, 2], '2026-12-20')));
  assert.ok(!freeForAll(countDay(idx, [1, 2, 3], '2026-12-20')));
});
