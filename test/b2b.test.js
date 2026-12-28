'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const deals = require('../server/services/deals');
const ledger = require('../server/services/ledger');

const make = extra => deals.save(null, { customer_name: 'UAB Pavyzdys', description: 'Siena', amount: 1210, expected_cost: 400, ...extra }).deal;
const revenue = id => ledger.getRows(db, 7.46, '2000-01-01', '2100-01-01').filter(r => r.id === `deal-${id}`).length;
const count = table => db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;

test('an accepted opportunity is not revenue until it is finished and paid', () => {
  const d = make({ stage: 'accepted' });
  assert.equal(d.contribution, 600);
  assert.equal(revenue(d.id), 0);
  assert.ok(deals.save(d.id, { stage: 'done' }).error);
  const paid = deals.save(d.id, { stage: 'done', paid_amount: 1210 }).deal;
  assert.equal(paid.status, 'won');
  assert.equal(paid.payment, 'paid');
  assert.equal(revenue(d.id), 1);
});

test('production gets one card and no order or money record', () => {
  const early = make();
  assert.ok(deals.toProduction(early.id).error);
  const d = make({ stage: 'deposit', paid_amount: 300 });
  const before = [count('b2b_orders'), count('accounting_entries')];
  deals.toProduction(d.id);
  assert.equal(deals.toProduction(d.id).existed, true);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM production_queue WHERE order_id = ?").get(`deal-${d.id}`).c, 1);
  assert.deepEqual([count('b2b_orders'), count('accounting_entries')], before);
  deals.save(d.id, { stage: 'lost', lost_reason: 'Atšaukta' });
  assert.equal(deals.detail(d.id).deal.production.stage, 'atsaukta');
});

test('losing needs a reason, and a follow-up date is one task', () => {
  const d = make({ follow_up: '2026-05-01' });
  assert.ok(deals.save(d.id, { stage: 'lost' }).error);
  deals.save(d.id, { follow_up: '2026-05-09' });
  const tasks = () => db.prepare('SELECT status, due_date FROM todos WHERE deal_id = ?').all(d.id);
  assert.deepEqual(tasks(), [{ status: 'pending', due_date: '2026-05-09' }]);
  deals.save(d.id, { stage: 'lost', lost_reason: 'Kaina' });
  assert.equal(tasks()[0].status, 'completed');
  assert.ok(deals.detail(d.id).events.length >= 2);
});

test('pipeline value leaves finished and lost work out', () => {
  const s = deals.list(n => n).summary;
  assert.equal(s.openCount, 1);
  assert.equal(s.pipelineEUR, 1210);
  assert.equal(s.lost.Kaina, 1);
});
