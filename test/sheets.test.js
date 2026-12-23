'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const s = require('../server/services/sheets-sync');

const b2b = (date, amount, note = '', type = 'B2B ORDER') =>
  ({ tab: 'PAJAMOS 2026', date, amount, cents: Math.round(amount * 100), type, note, invoice: true, key: null });
const counted = () => db.prepare("SELECT COUNT(*) c, COALESCE(ROUND(SUM(amount),2),0) s FROM b2b_orders WHERE status = 'paid'").get();

test('amounts in every spreadsheet format', () => {
  assert.equal(s.parseAmount('€3,025.00'), 3025);
  assert.equal(s.parseAmount('3.025,50'), 3025.5);
  assert.equal(s.parseAmount('4,248'), 4248);
  assert.equal(s.parseAmount('12,5'), 12.5);
  assert.equal(s.parseAmount(4248), 4248);
  assert.equal(s.parseDateCell(46030), '2026-01-08');
});

test('columns are found by header and only B2B rows count', () => {
  const { rows } = s.parseTab('PAJAMOS 2026', [
    ['TRANSAKCIJOS DATA', 'SUMA', 'TIPAS', 'SF', 'PASTABA'],
    [46030, 3025, 'B2B ORDER', true, 'AVANSAS'],
    [46030, 10, 'PARDAVIMAS (BLOOM.LT)', true],
    ['', '', '', false],
  ]);
  assert.equal(rows.length, 2);
  s.mirrorB2b(rows);
  assert.deepEqual(counted(), { c: 1, s: 3025 });
});

test('repeating, editing, identical rows and removals', () => {
  let rows = [b2b('2026-01-08', 3025, 'AVANSAS'), b2b('2026-02-01', 100), b2b('2026-02-01', 100)];
  s.mirrorB2b(rows);
  assert.equal(counted().c, 3, 'two identical payments stay two orders');
  assert.equal(s.mirrorB2b(rows).added, 0);
  const ids = db.prepare('SELECT id FROM b2b_orders ORDER BY id').all().map(r => r.id);

  rows = [b2b('2026-01-08', 3100, 'AVANSAS'), rows[2], rows[1]]; // amount corrected, order shuffled
  const r = s.mirrorB2b(rows);
  assert.deepEqual([r.added, r.updated, r.removed], [0, 1, 0]);
  assert.deepEqual(db.prepare('SELECT id FROM b2b_orders ORDER BY id').all().map(x => x.id), ids);

  assert.equal(s.mirrorB2b(rows.slice(0, 2)).removed, 1);
  assert.deepEqual(counted(), { c: 2, s: 3200 });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM b2b_orders').get().c, 3, 'nothing is deleted');
  s.mirrorB2b(rows);
  assert.equal(counted().c, 3, 'a restored row is re-linked, not duplicated');
});

test('an order entered in the CRM is matched to its payment, keeping the customer', () => {
  db.prepare("INSERT INTO b2b_orders (customer_name, amount, order_date, source, status, name_locked) VALUES ('UAB Testas', 777, '2026-03-01', 'manual', 'pending', 1)").run();
  s.mirrorB2b([...db.prepare("SELECT order_date d, amount a, sheet_note n FROM b2b_orders WHERE status='paid'").all().map(x => b2b(x.d, x.a, x.n)), b2b('2026-03-20', 777)]);
  const o = db.prepare("SELECT * FROM b2b_orders WHERE customer_name = 'UAB Testas'").get();
  assert.deepEqual([o.status, o.source, o.order_date], ['paid', 'sheet', '2026-03-20']);
});

test('an emptied sheet changes nothing', () => {
  for (let i = 1; i <= 6; i++) db.prepare("INSERT INTO b2b_orders (customer_name, amount, order_date, source, status) VALUES ('x', ?, '2026-04-01', 'sheet', 'paid')").run(i);
  const before = counted();
  assert.throws(() => s.mirrorB2b([]), /nothing was changed/);
  assert.deepEqual(counted(), before);
});

test('misread expense amounts are repaired in place', () => {
  db.prepare("INSERT INTO accounting_entries (type, source, description, amount, entry_date) VALUES ('expense','google_sheets','SAMANOS', 4.248, '2026-01-08')").run();
  const rows = [{ tab: 'IŠLAIDOS 2026', date: '2026-01-08', amount: 4248, cents: 424800, type: 'SAMANOS', note: '', invoice: true, key: null }];
  const r = s.mirrorExpenses(rows);
  assert.deepEqual([r.added, r.updated, r.excluded], [0, 1, 0]);
  assert.equal(db.prepare("SELECT amount FROM accounting_entries WHERE source='google_sheets'").get().amount, 4248);
});
