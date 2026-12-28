import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../app/dates.js';

test('実在する日付だけを受け付ける', () => {
  assert.ok(D.isValidDate('2024-02-29'));
  for (const s of ['2026-02-29', '2026-13-01', '2026-1-1', '../../etc', null]) assert.ok(!D.isValidDate(s));
});

test('日付の移動と曜日', () => {
  assert.equal(D.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(D.addDays('2024-03-01', -1), '2024-02-29');
  assert.equal(D.weekday('2026-12-28'), '月');
});

test('ページ送りは年末年始と2月29日を通る', () => {
  assert.deepEqual(D.movePage({ m: 12, d: 31 }, 1), { m: 1, d: 1 });
  assert.deepEqual(D.movePage({ m: 1, d: 1 }, -1), { m: 12, d: 31 });
  assert.deepEqual(D.movePage({ m: 2, d: 28 }, 1), { m: 2, d: 29 });
});

test('いちばん近い日を探す', () => {
  const has = (...ds) => (s) => ds.includes(s);
  assert.equal(D.nearest('2025-01-01', has('2024-12-30', '2025-01-02')), '2025-01-02');
  assert.equal(D.nearest('2025-01-01', has('2025-01-05')), null);
});
