'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const clients = require('../server/services/clients');
const todos = require('../server/routes/todos');

const id = row => Number(row.lastInsertRowid);
const client = (name, email, phone = '') => id(db.prepare("INSERT INTO clients (name, email, phone, type) VALUES (?, ?, ?, 'b2c')").run(name, email, phone));
const order = (n, email, total, status, paid) => db.prepare(`INSERT INTO orders_cache (store_id, order_id, customer_email, status, total, currency, date_created, data)
  VALUES ('bloom_lt', ?, ?, ?, ?, 'EUR', '2026-03-01T10:00:00', ?)`).run(n, email, status, total, JSON.stringify({ date_paid: paid }));
const same = n => n;

test('monthly repeats keep to the end of short months', () => {
  assert.equal(todos.following('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(todos.following('2026-12-15', 'monthly'), '2027-01-15');
  assert.equal(todos.following('2026-03-01', 'weekly'), '2026-03-08');
});

test('a finished repeating task opens one successor', () => {
  const t = id(db.prepare("INSERT INTO todos (title, due_date, status, repeat, assignee) VALUES ('Laistyti', '2030-05-01', 'completed', 'weekly', 'Rasa')").run());
  todos.repeatTask(t);
  todos.repeatTask(t);
  const next = db.prepare("SELECT due_date, assignee FROM todos WHERE title = 'Laistyti' AND status = 'pending'").all();
  assert.deepEqual(next, [{ due_date: '2030-05-08', assignee: 'Rasa' }]);
});

test('spending counts paid orders and shows the rest as outstanding', () => {
  const a = client('Ona Onaitė', 'ona@example.com', '+370 600 11111');
  order(1, 'Ona@example.com', '100', 'processing', '2026-03-01T10:00:00');
  order(2, 'ona@example.com', '40', 'on-hold', null);
  order(3, 'ona@example.com', '999', 'cancelled', null);
  const { client: c } = clients.profile({ id: a }, same);
  assert.deepEqual([c.order_count, c.total_spent, c.outstanding], [2, 100, 40]);
  assert.equal(clients.list({ segment: 'owing' }, same).clients.length, 1);
});

test('merging keeps the history, stores the removed record and is not automatic', () => {
  const b = client('Ona Onaitė', 'ona.kitas@example.com', '860011111');
  order(4, 'ona.kitas@example.com', '10', 'completed', null);
  const pair = clients.duplicates()[0];
  assert.ok(pair);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM clients').get().c, 2);
  clients.merge(pair.a.id, b);
  const { client: c } = clients.profile({ email: 'ona.kitas@example.com' }, same);
  assert.equal(c.id, pair.a.id);
  assert.equal(c.total_spent, 110);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM client_merges').get().c, 1);
  require('../server/services/clients-import').importClientsFromOrders();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM clients').get().c, 1);
});
