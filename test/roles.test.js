'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const { allowed, views } = require('../server/services/permissions');
const requireAuth = require('../server/middleware/auth');

test('each role reaches only its own areas', () => {
  const can = (role, ...list) => list.forEach(([m, p]) => assert.ok(allowed(role, m, p), `${role} ${m} ${p}`));
  const cannot = (role, ...list) => list.forEach(([m, p]) => assert.ok(!allowed(role, m, p), `${role} must not ${m} ${p}`));
  can('owner', ['GET', '/api/admin/backups/db'], ['PATCH', '/api/users/2']);
  cannot('manager', ['GET', '/api/admin/backups/db'], ['GET', '/api/users']);
  can('manager', ['POST', '/api/clients/merge'], ['DELETE', '/api/deals/1']);
  can('production', ['PATCH', '/api/production/3'], ['GET', '/api/files/5'], ['POST', '/api/files/upload']);
  cannot('production', ['GET', '/api/accounting'], ['GET', '/API/Accounting/'], ['GET', '/api/orders'], ['GET', '/api/inbox/threads'],
    ['GET', '/api/dashboard'], ['DELETE', '/api/production/3'], ['DELETE', '/api/files/5']);
  can('support', ['POST', '/api/inbox/send'], ['PATCH', '/api/deals/1'], ['PATCH', '/api/orders/bloom_lt/7']);
  cannot('support', ['GET', '/api/accounting/expenses'], ['POST', '/api/clients/merge'], ['PUT', '/api/quotes/settings'],
    ['DELETE', '/api/deals/1'], ['DELETE', '/api/orders/bloom_lt/7'], ['GET', '/api/outreach/leads'], ['GET', '/api/productionx']);
  can('accounting', ['POST', '/api/accounting/classify'], ['GET', '/api/orders']);
  cannot('accounting', ['GET', '/api/inbox/threads'], ['PATCH', '/api/orders/bloom_lt/7'], ['GET', '/api/admin/backups']);
  cannot('', ['GET', '/api/todos']);
  assert.equal(views('owner'), null);
  assert.deepEqual(views('production'), ['production', 'todos']);
});

test('the server refuses by role and ends a disabled account', () => {
  const id = db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('meistras', 'x', 'production')").run().lastInsertRowid;
  const call = path => {
    let status = 200;
    const res = { status: code => { status = code; return { json() {} }; } };
    requireAuth({ session: { userId: id, version: 1 }, method: 'GET', baseUrl: path, path: '/' }, res, () => {});
    return status;
  };
  assert.equal(call('/api/production'), 200);
  assert.equal(call('/api/accounting'), 403);
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(id);
  assert.equal(call('/api/production'), 401);
});
