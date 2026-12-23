'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { db } = require('./helpers');
// the route is tested without the login wall
require.cache[require.resolve('../server/middleware/auth')] = { exports: (req, res, next) => next() };
const telegram = require('../server/services/telegram');
const reminders = require('../server/services/task-reminders');

test('create, edit, filter, complete, delete and remind', async t => {
  const app = express().use(express.json()).use('/t', require('../server/routes/todos'));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/t`;
  const call = async (method, url = '', body) => {
    const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return [r.status, await r.json()];
  };

  assert.equal((await call('POST', '', {}))[0], 400);
  const [, { id }] = await call('POST', '', { title: 'Paskambinti', due_date: '2020-01-01', priority: 'high', store_id: 'mossbloom_nl', customer_email: 'a@b.nl', order_ref: '#5', remind: true });
  assert.equal((await call('GET', '?status=overdue'))[1].todos.length, 1);
  assert.equal((await call('GET', '?store_id=mossbloom_fr'))[1].todos.length, 0);

  const sent = [];
  process.env.TELEGRAM_BOT_TOKEN = 't';
  process.env.TELEGRAM_CHAT_ID = '1';
  telegram.call = async (m, d) => { sent.push(d.text); };
  assert.equal(await reminders.sendDue({ hour: 3 }), 0, 'quiet at night');
  assert.equal(await reminders.sendDue({ hour: 10 }), 1);
  assert.equal(await reminders.sendDue({ hour: 10 }), 0, 'only once');
  assert.match(sent[0], /Vėluojanti/);

  await call('PATCH', `/${id}`, { status: 'completed' });
  assert.equal((await call('GET', '?status=completed'))[1].todos[0].completed_at !== null, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM todos').get().c, 1);
  await call('DELETE', `/${id}`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM todos').get().c, 0);
});
