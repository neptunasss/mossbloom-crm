'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const monitor = require('../server/services/monitor');

const of = id => monitor.overview().find(s => s.id === id).checks;
for (const k of ['URL', 'KEY', 'SECRET']) { process.env[`MOSSBLOOM_DK_${k}`] = 'x.example'; delete process.env[`MOSSBLOOM_SE_${k}`]; }

test('seven markets, each connection with its own state', () => {
  assert.equal(monitor.overview().length, 7);
  assert.equal(of('mossbloom_se').api.state, 'none');
  assert.equal(of('mossbloom_dk').api.state, 'never');
  db.prepare("INSERT INTO sync_log (store_id, status) VALUES ('mossbloom_dk', 'success')").run();
  assert.equal(of('mossbloom_dk').orders.state, 'empty');
  db.prepare("INSERT INTO sync_log (store_id, status, error_message) VALUES ('mossbloom_dk', 'error', '401')").run();
  assert.equal(of('mossbloom_dk').api.state, 'failed');
  assert.equal(monitor.overview(Date.now() + 2 * 3600000).find(s => s.id === 'mossbloom_dk').checks.orders.state, 'stale');
  assert.equal(of('mossbloom_dk').ga4.state, 'none');
});

test('a website is down after three failures, and never-seen domains stay quiet', async () => {
  const down = () => Promise.resolve({ status: 503 });
  await monitor.checkSites(down);
  await monitor.checkSites(down);
  assert.equal(monitor.downSites().length, 0);
  await monitor.checkSites(down);
  assert.deepEqual(monitor.downSites().map(s => s.store.id), ['mossbloom_dk']);
  await monitor.checkSites(() => Promise.resolve({ status: 403 }));
  assert.equal(monitor.downSites().length, 0);
  assert.equal(of('mossbloom_dk').website.state, 'ok');
});
