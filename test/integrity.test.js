'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const queue = require('../server/services/production-queue');
const fx = require('../server/services/fx');
const ledger = require('../server/services/ledger');

const order = (id, extra = {}) => ({
  id, number: String(id), date_created: '2026-12-01T10:00:00', billing: { country: 'DK' },
  line_items: Array.from({ length: 7 }, (_, i) => ({ id: 100 + i, name: `Skydas ${i + 1}`, quantity: i + 1 })),
  ...extra,
});
const cache = (store, o, status) => db.prepare(`
  INSERT INTO orders_cache (store_id, order_id, customer_name, status, total, currency, date_created, data)
  VALUES (?, ?, 'X', ?, ?, ?, ?, ?)
  ON CONFLICT(store_id, order_id) DO UPDATE SET status = excluded.status, data = excluded.data
`).run(store, o.id, status, o.total || '100', o.currency || 'EUR', o.date_created, JSON.stringify(o));
const cards = (store, id) => db.prepare('SELECT * FROM production_queue WHERE store_id = ? AND order_id = ? ORDER BY line_item_id').all(store, String(id));

test('every order line gets one card with its quantity, however often it is replayed', () => {
  assert.equal(queue.addOrderToQueue('mossbloom_dk', order(500)), 7);
  assert.equal(queue.addOrderToQueue('mossbloom_dk', order(500)), 0);
  assert.deepEqual(cards('mossbloom_dk', 500).map(c => c.quantity), [1, 2, 3, 4, 5, 6, 7]);
});

test('the same order number in another store is left alone', () => {
  queue.addOrderToQueue('mossbloom_de', order(500));
  cache('mossbloom_dk', order(500), 'processing');
  cache('mossbloom_de', order(500, { date_completed: '2026-12-10T09:00:00' }), 'completed');
  queue.markCompletedAsPristatyta();
  assert.ok(cards('mossbloom_dk', 500).every(c => c.stage === 'gauta'));
  assert.ok(cards('mossbloom_de', 500).every(c => c.stage === 'pristatyta' && c.delivered_at === '2026-12-10T09:00:00'));
});

test('a cancelled order is set aside, not deleted and not delivered', () => {
  queue.addOrderToQueue('bloom_lt', order(501));
  cache('bloom_lt', order(501), 'cancelled');
  queue.markCompletedAsPristatyta();
  queue.cleanupStaleGauta();
  assert.equal(cards('bloom_lt', 501).length, 7);
  assert.ok(cards('bloom_lt', 501).every(c => c.stage === 'atsaukta' && !c.delivered_at));
});

test('an older card without a line id is adopted, and only missing lines are added', () => {
  db.prepare("INSERT INTO production_queue (order_id, store_id, product_name, stage, notes) VALUES ('502', 'bloom_lt', 'Skydas 1', 'gaminama', 'mano')").run();
  assert.equal(queue.addOrderToQueue('bloom_lt', order(502)), 6);
  const all = cards('bloom_lt', 502);
  assert.equal(all.length, 7);
  assert.equal(all.find(c => c.line_item_id === 100).notes, 'mano');
});

test('a currency without a rate is never counted as euros', () => {
  db.prepare("INSERT INTO fx_rates (date, currency, rate) VALUES ('2026-11-27', 'SEK', 11)").run();
  assert.equal(fx.toEur(746, 'DKK', 7.46), 100);
  assert.equal(fx.toEur(1000, 'SEK', 7.46, '2025-06-01'), null);
  // a weekend sale uses the rate published on the Friday before
  assert.equal(fx.toEur(1100, 'SEK', 7.46, '2026-11-29'), 100);
});

test('zero VAT applied by the shop stays zero; missing VAT data is estimated', () => {
  const zero = ledger.wcAmounts('100', JSON.stringify({ total_tax: '0', tax_lines: [{ rate_percent: 0 }] }));
  assert.deepEqual([zero.vat, zero.estimated], [0, false]);
  const missing = ledger.wcAmounts('121', JSON.stringify({ total_tax: '0', tax_lines: [] }));
  assert.equal(missing.estimated, true);
  assert.ok(Math.abs(missing.vat - 21) < 0.001);
});
