'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const { actions } = require('../server/services/actions');

const run = store => Object.fromEntries(actions({ today: '2026-06-10', store, ledgerRows: [
  { type: 'expense', biz: 'unclassified', entry_date: '2026-01-02', amountEUR: 5, sheetType: 'Kita', storeKey: '' },
  { type: 'expense', biz: 'mossbloom', entry_date: '2026-01-02', amountEUR: 9, storeKey: '' },
] }).map(a => [a.id, a]));

test('each item on the dashboard leads to its record', () => {
  db.prepare("INSERT INTO custom_deals (customer_name, description, amount, stage, store_id) VALUES ('UAB A', 'Siena', 500, 'sent', 'custom')").run();
  db.prepare("INSERT INTO custom_deals (customer_name, description, amount, paid_amount, stage, store_id) VALUES ('UAB B', 'Logotipas', 300, 100, 'deposit', 'custom')").run();
  db.prepare("INSERT INTO todos (title, due_date, status) VALUES ('Paskambinti', '2026-06-09', 'pending'), ('Vėliau', '2026-07-01', 'pending')").run();
  db.prepare("INSERT INTO production_queue (order_id, store_id, order_number, product_name, due_date, stage) VALUES ('1', 'bloom_lt', '#1', 'S', '2026-06-01', 'gauta')").run();

  const a = run('');
  assert.deepEqual([a.quotes.count, a.payments.count, a.followups.count, a.waiting.count, a.deadlines.count, a.expenses.count], [1, 1, 1, 1, 1, 1]);
  assert.ok(a.quotes.items[0].link.deal);
  assert.match(a.payments.items[0].sub, /200,00/);
  assert.match(a.deadlines.label, /vėluoja 1/);
  assert.ok(a.waiting.items[0].link.card);
  assert.ok(Object.values(a).every(x => x.all.view));
});

test('the store filter narrows what has a store', () => {
  const a = run('mossbloom_dk');
  assert.deepEqual([a.quotes.count, a.waiting.count, a.payments.count], [0, 0, 0]);
});
