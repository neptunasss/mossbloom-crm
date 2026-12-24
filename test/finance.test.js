'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const ledger = require('../server/services/ledger');
const margins = require('../server/services/margins');
const sheets = require('../server/services/sheets-sync');
const stats = require('../server/services/accounting-stats');

const row = (type, amount, note = '', date = '2026-05-05') => ({ tab: 'IŠLAIDOS 2026', date, amount, cents: Math.round(amount * 100), type, note, invoice: true, key: null });
const SHEET = [
  row('SAMANOS', 1000), row('RĖMAI', 200), row('KITOS PREKĖS', 50, 'KLIJAI'),
  row('ALGA', 500), row('ALGA', 700, 'ALGA SAU'), row('SODRA', 100),
  row('FACEBOOK ADS', 80), row('SIUNTIMO IŠLAIDOS', 30), row('B2B PASLAUGOS', 13, 'HOSTINGER'),
  row('KITA', 2600, 'GRĄŽINU SAU PINIGUS'), row('PREKĖS(LEMODUS.LT)', 25), row('PVM', 400), row('VMI', 196, 'PELNO MOKESTIS UŽ 2025'),
];
const read = () => ledger.getRows(db, 7.46, '2026-05-01', '2026-05-31');
const totals = () => ledger.summarize(read());
const id = (type, note = '') => read().find(r => r.sheetType === type && r.sheetNote === note).id;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test.before(() => {
  sheets.mirrorExpenses(SHEET);
  db.prepare("INSERT INTO orders_cache (store_id, order_id, status, total, currency, date_created, data) VALUES ('mossbloom_nl', 1, 'completed', 1210, 'EUR', '2026-05-10', ?)")
    .run(JSON.stringify({ total_tax: '210', line_items: [{ name: 'Circle 60', total: '1000' }] }));
});

test('only clearly Mossbloom expenses are counted; materials are not subtracted twice', () => {
  const t = totals();
  near(t.netIncomeEUR, 1000);
  near(t.cogsEUR, 350);
  near(t.opexEUR, 600);                 // production pay + Sodra, no materials
  near(t.profitEUR, 1000 - 350 - 600);
  near(t.materialsPaidEUR, 1250);
  near(t.cashFlowEUR, 1210 - 1850);
  near(t.vatPaidEUR, 400);
  near(t.mbVatPaidEUR, 0);
  near(t.unclassifiedEUR, 700 + 80 + 30 + 13 + 2600 + 400 + 196);
});

test('manual choices beat rules, rules beat defaults, and both survive a sync', () => {
  db.prepare("INSERT INTO expense_rules (category, text, biz, share_pct) VALUES ('B2B PASLAUGOS', 'hostinger', 'shared', 40)").run();
  db.prepare("INSERT INTO expense_rules (category, biz) VALUES ('FACEBOOK ADS', 'other')").run();
  db.prepare("UPDATE accounting_entries SET biz = 'mossbloom_nl' WHERE id = ?").run(id('FACEBOOK ADS'));
  near(totals().opexEUR, 600 + 80 + 13 * 0.4);

  const moved = SHEET.map(r => r.type === 'FACEBOOK ADS' ? { ...r, amount: 90, cents: 9000 } : r).reverse();
  assert.equal(sheets.mirrorExpenses(moved).added, 0);
  near(totals().opexEUR, 600 + 90 + 13 * 0.4);
  assert.equal(read().find(r => r.sheetType === 'FACEBOOK ADS').classifiedBy, 'manual');
});

test('a manual copy of a sheet payment is not counted twice', () => {
  const before = totals().cashOutEUR;
  db.prepare("INSERT INTO accounting_entries (type, source, description, amount, entry_date, category, biz) VALUES ('expense','manual','samanos vėl',1000,'2026-05-05','Žaliavos','mossbloom')").run();
  near(totals().cashOutEUR, before);
});

test('margin: order beats product beats global', () => {
  margins.save(db, 'global', null, 60);
  near(totals().cogsEUR, 400);
  margins.save(db, 'product', 'Circle 60', 70);
  near(totals().cogsEUR, 300);
  margins.save(db, 'order', 'wc-mossbloom_nl-1', 50);
  near(totals().cogsEUR, 500);
  assert.throws(() => margins.save(db, 'global', null, 140));
});

test('a store shows only its own attributed costs; the rest stays unallocated', async () => {
  const d = await stats.buildDashboard(db, { from: '2026-05-01', to: '2026-05-31', store_id: 'mossbloom_nl' });
  near(d.stats.opex.value, 90);
  near(d.unallocatedEUR, ledger.summarize(read()).cashOutEUR - 90);
  const total = d.storeProfit.find(r => r.id === 'total');
  near(total.profitEUR, ledger.summarize(read()).profitEUR);
});
