'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const ledger = require('../server/services/ledger');
const stats = require('../server/services/accounting-stats');

test('refunds, unpaid, cancelled, currencies, deals and VAT payments', () => {
  const order = (store, id, status, total, currency, data = {}) => db.prepare(
    "INSERT INTO orders_cache (store_id, order_id, status, total, currency, date_created, data) VALUES (?,?,?,?,?,'2026-05-10T10:00:00',?)"
  ).run(store, id, status, total, currency, JSON.stringify(data));
  order('bloom_lt', 1, 'completed', 121, 'EUR', { total_tax: '21' });
  order('mossbloom_dk', 1, 'processing', 746, 'DKK'); // same order number, other store
  order('mossbloom_nl', 2, 'completed', 100, 'EUR', { refunds: [{ total: '-40' }] });
  order('mossbloom_fr', 3, 'cancelled', 999, 'EUR');
  order('mossbloom_de', 4, 'refunded', 999, 'EUR');
  order('mossbloom_de', 5, 'on-hold', 50, 'EUR');
  db.prepare("INSERT INTO b2b_orders (customer_name, amount, order_date, status) VALUES ('a', 1210, '2026-05-02', 'paid'), ('b', 500, '2026-05-03', 'pending')").run();
  db.prepare("INSERT INTO custom_deals (customer_name, description, amount, status, deal_date) VALUES ('a','same money',1210,'won','2026-05-01')").run();
  db.prepare("INSERT INTO accounting_entries (type, source, description, amount, entry_date, category, biz, cost_kind) VALUES ('expense','manual','Hostinger',100,'2026-05-04','Paslaugos','mossbloom',NULL), ('expense','manual','PVM',200,'2026-05-15','Mokesčiai',NULL,'vat'), ('income','woocommerce','stale copy',5000,'2026-05-10','Pardavimai',NULL,NULL)").run();

  const t = ledger.summarize(ledger.getRows(db, 7.46, '2026-05-01', '2026-05-31'));
  assert.equal(Math.round(t.incomeEUR), 121 + 100 + 60 + 1210);
  assert.equal(t.orderCount, 4);
  assert.equal(t.outstandingEUR, 550);
  assert.equal(t.opexEUR, 100);
  assert.equal(t.vatPaidEUR, 200);
  assert.ok(Math.abs(t.netIncomeEUR - (t.incomeEUR - t.vatEUR)) < 1e-9);
  assert.ok(Math.abs(t.profitEUR - (t.netIncomeEUR * 0.65 - 100)) < 1e-9);
});

test('store table adds up to the dashboard', async () => {
  const d = await stats.buildDashboard(db, { from: '2026-05-01', to: '2026-05-31' });
  const total = d.storeProfit.find(r => r.id === 'total');
  assert.ok(Math.abs(total.profitEUR - d.stats.profit.value) < 1e-6);
  assert.ok(Math.abs(d.stores.find(r => r.id === 'total').incomeEUR - d.stats.income.value) < 1e-6);
  assert.equal(d.stores.length, 9); // seven stores, B2B, total
});

test('previous periods are calendar periods', () => {
  assert.deepEqual(stats.previousPeriod('2026-07-01', '2026-09-30', 'last_quarter'), { from: '2026-04-01', to: '2026-06-30' });
  assert.deepEqual(stats.previousPeriod('2026-03-01', '2026-03-31', 'last_month'), { from: '2026-02-01', to: '2026-02-28' });
});
