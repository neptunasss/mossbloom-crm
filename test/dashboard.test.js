'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const dashboard = require('../server/services/dashboard');

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test.before(() => {
  const order = (store, id, date, total, country) => db.prepare(
    "INSERT INTO orders_cache (store_id, order_id, status, total, currency, date_created, data) VALUES (?,?,'completed',?,'EUR',?,?)",
  ).run(store, id, total, `${date}T10:00:00`, JSON.stringify({ shipping: { country } }));
  order('bloom_lt', 1, '2026-03-02', 121, 'LT');
  order('mossbloom_dk', 2, '2026-03-20', 242, '');
  db.prepare("INSERT INTO b2b_orders (customer_name, amount, order_date, status) VALUES ('a', 1210, '2026-03-05', 'paid')").run();
  db.prepare("INSERT INTO accounting_entries (type, source, description, amount, entry_date, category, biz) VALUES ('expense','manual','x',100,'2026-03-04','Reklama','mossbloom')").run();
});

test('cards, chart, markets, waterfall and map agree', async () => {
  const d = await dashboard.build(db, { from: '2026-03-01', to: '2026-03-31' });
  const t = d.kpi.current;
  near(t.netIncomeEUR, 1300);
  near(d.daily.reduce((s, r) => s + r.net, 0), t.netIncomeEUR);
  near(d.daily.reduce((s, r) => s + r.profit, 0), t.profitEUR);
  near(d.markets.reduce((s, m) => s + m.revenue, 0), t.netIncomeEUR);
  near(d.countries.list.reduce((s, c) => s + c.revenue, 0) + d.countries.unknown, t.netIncomeEUR);
  const steps = d.waterfall.filter(w => !w.total).reduce((s, w) => s + w.value, 0);
  near(d.waterfall[0].value + steps, d.waterfall.at(-1).value);
  assert.equal(d.countries.list[0].code, 'LT');
  // B2B (net 1000) joins the bloom.lt order (net 100) in Lithuania
  near(d.countries.list.find(c => c.code === 'LT').revenue, 1100);
  assert.equal(d.quality.count, 0);
  assert.equal(d.history.length, 24);
  assert.equal(d.customers.projects.length, 1);
});

test('a store filter keeps only its own sales and costs', async () => {
  const d = await dashboard.build(db, { from: '2026-03-01', to: '2026-03-31', store: 'bloom_lt' });
  near(d.kpi.current.netIncomeEUR, 100);
  near(d.kpi.current.opexEUR, 0);
  near(d.unallocated, 100);
});

test('targets are per year and configurable; no seasonal forecast without history', async () => {
  dashboard.savePrefs(db, { targets: { [new Date().getFullYear()]: 50000 }, basis: 'net' });
  const d = await dashboard.build(db, { period: 'this_year' });
  assert.equal(d.target.goal, 50000);
  assert.equal(d.target.seasonal, null);
  assert.ok(d.target.seasonalWhy);
  assert.ok(d.insights.every(i => i.title && i.why));
});
