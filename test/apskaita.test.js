'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const finance = require('../server/services/finance');
const ledger = require('../server/services/ledger');
const classification = require('../server/services/classification');

const add = (description, amount = 100) => db.prepare(
  "INSERT INTO accounting_entries (type, source, description, amount, entry_date, category) VALUES ('expense','google_sheets',?,?,'2026-05-04','Kita')"
).run(description, amount).lastInsertRowid;
const entry = id => db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(id);
const bizOf = id => classification.classify(entry(id), classification.loadRules(db)).biz;
const choice = biz => ({ biz, share: null, kind: null });
const rule = { category: '', text: 'hostinger', date_from: '', date_to: '', biz: 'mossbloom', share_pct: null, cost_kind: null };

const a = add('KITA — Hostinger planas');
const b = add('KITA — Hostinger domenas');

test('undo restores the earlier choice but never overwrites a newer one', () => {
  finance.classify(db, [a, b], choice('other'));
  const first = finance.history(db)[0];
  finance.classify(db, [b], choice('mossbloom'));
  assert.deepEqual(finance.undo(db, first.id), { restored: 1, skipped: 1 });
  assert.equal(entry(a).biz, null);
  assert.equal(entry(b).biz, 'mossbloom');
  assert.equal(finance.undo(db, first.id), null);
});

test('a rule preview changes nothing and leaves manual choices out', () => {
  const p = finance.previewRule(db, rule);
  assert.deepEqual(p.changes.map(c => c.id), [Number(a)]);
  assert.equal(p.manual, 1);
  assert.equal(bizOf(a), 'unclassified');
});

test('adding and deleting a rule can both be undone', () => {
  const id = finance.addRule(db, rule);
  assert.equal(bizOf(a), 'mossbloom');
  finance.deleteRule(db, id);
  assert.equal(bizOf(a), 'unclassified');
  finance.undo(db, finance.history(db)[0].id);
  assert.equal(bizOf(a), 'mossbloom');
  finance.undo(db, finance.history(db).find(h => h.action === 'rule-add').id);
  assert.equal(bizOf(a), 'unclassified');
});

test('VAT keeps real zero, missing data and stated tax apart', () => {
  const order = db.prepare(`INSERT INTO orders_cache (store_id, order_id, status, total, currency, date_created, data)
    VALUES ('bloom_lt', ?, 'completed', '121', 'EUR', '2026-05-10T10:00:00', ?)`);
  order.run(1, JSON.stringify({ total_tax: '21', tax_lines: [{}] }));
  order.run(2, JSON.stringify({ total_tax: '0', tax_lines: [{}] }));
  order.run(3, JSON.stringify({}));
  const v = finance.vatReport(ledger.getRows(db, 7.46, '2026-05-01', '2026-05-31'));
  assert.deepEqual([v.totals.shop.count, v.totals.zero.count, v.totals.estimated.count], [1, 1, 1]);
  assert.equal(v.totals.zero.vatEUR, 0);
  assert.equal(Math.round(v.totals.estimated.vatEUR), 21);
});

test('monthly report stops at the current month', () => {
  const months = finance.monthly(db, 7.46, '2026', '', '2026-06-15');
  assert.equal(months.length, 6);
  assert.equal(months[4].salesEUR, 363);
  assert.equal(months[5].running, true);
});
