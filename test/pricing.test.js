'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const math = require('../public/js/pricing-math');
const quotes = require('../server/services/quotes');
const ledger = require('../server/services/ledger');

const settings = { materials: { kupstines: { price: 100, verified: true }, plokscios: { price: '', verified: false } }, rates: { frame_per_m: { price: 10, verified: true } }, vat_rate: 21, target_margin: 60 };
const spec = { shape: 'round', radius: 50, moss: [{ type: 'kupstines', pct: 80 }], quantity: 2 };

test('a circle is priced from its radius or diameter, with VAT on top', () => {
  const r = math.calculate(spec, settings);
  assert.equal(r.area, 0.7854);
  assert.equal(r.cost, 94.25);            // 0.7854 m² × 80 % × 100 + 3.14 m × 10
  assert.equal(r.price, 235.63);          // 60 % margin
  assert.equal(r.margin, 60);
  assert.equal(r.net, 471.26);
  assert.equal(r.gross, 570.22);
  assert.equal(math.calculate({ ...spec, radius: '', diameter: 100 }, settings).cost, 94.25);
  assert.deepEqual(r.scenarios.map(s => s.margin), [40, 50, 60, 70]);
});

test('a material without a price gives no suggested price instead of a guess', () => {
  const r = math.calculate({ ...spec, moss: [{ type: 'plokscios', pct: 100 }] }, settings);
  assert.deepEqual(r.missing, ['Plokščios samanos']);
  assert.equal(r.price, null);
  assert.equal(math.calculate({ ...spec, price_mode: 'manual', price: 500, moss: [{ type: 'plokscios', pct: 100 }] }, settings).margin, null);
});

test('over 100 % coverage is refused', () => {
  const r = math.calculate({ ...spec, moss: [{ type: 'kupstines', pct: 70 }, { type: 'kupstines', pct: 50 }] }, settings);
  assert.ok(r.errors.length);
  assert.equal(r.price, null);
});

const input = { customer_name: 'UAB Pavyzdys', language: 'de', lines: [{ quantity: 2, unit_price: 100, spec }] };

test('editing a sent quotation keeps what was sent', () => {
  const id = quotes.create(quotes.read(input).quote);
  quotes.update(id, quotes.read({ ...input, notes: 'a' }).quote);
  assert.equal(quotes.get(id).version, 1);
  quotes.setStatus(id, 'sent');
  quotes.update(id, quotes.read({ ...input, lines: [{ ...input.lines[0], unit_price: 150 }] }).quote);
  assert.equal(quotes.get(id).version, 2);
  assert.equal(quotes.get(id).status, 'draft');
  assert.equal(quotes.version(id, 1).net, 200);
  assert.equal(quotes.get(id).gross, 363);
});

test('a quotation moved to the pipeline is not revenue and is not duplicated', () => {
  const id = quotes.create(quotes.read(input).quote);
  const deal = quotes.toDeal(id);
  assert.equal(quotes.toDeal(id), deal);
  const row = db.prepare('SELECT status, amount FROM custom_deals WHERE id = ?').get(deal);
  assert.deepEqual([row.status, row.amount], ['lead', 242]);   // a draft quotation is still being prepared
  quotes.setStatus(id, 'sent');
  assert.equal(db.prepare('SELECT stage FROM custom_deals WHERE id = ?').get(deal).stage, 'sent');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM custom_deals').get().c, 1);
  assert.equal(ledger.getRows(db, 7.46, '2000-01-01', '2100-01-01').filter(r => r.id === `deal-${deal}`).length, 0);
});

test('the printed quotation is in the customer language and shows no costs', () => {
  const q = quotes.get(quotes.create(quotes.read({ ...input, customer_name: '<b>X</b>', lines: [{ quantity: 1, unit_price: 10, unit_cost: 7.77, spec }] }).quote));
  const page = quotes.html(q);
  assert.match(page, /Angebot/);
  assert.match(page, /Moosbild ø100 cm, Kugelmoos/);
  assert.ok(!page.includes('<b>X</b>'));
  assert.ok(!page.includes('7,77'));
});

test('bad input is refused', () => {
  assert.ok(quotes.read({ lines: [] }).error);
  assert.ok(quotes.read({ customer_name: 'A', lines: [{ quantity: 0, unit_price: 1, description: 'x' }] }).error);
});
