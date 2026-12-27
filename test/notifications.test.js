'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const telegram = require('../server/services/telegram');
const notifications = require('../server/services/notifications');
const watch = require('../server/services/notify-watch');

const sent = [];
test.before(() => {
  process.env.TELEGRAM_BOT_TOKEN = 't';
  process.env.TELEGRAM_CHAT_ID = '1';
  telegram.call = async (method, data) => { sent.push(data.text); return {}; };
});
const status = key => db.prepare('SELECT status FROM notifications WHERE dedupe_key = ?').get(key).status;

test('the same event is sent once; disabled, muted and digest choices are kept', async () => {
  notifications.savePrefs({ events: { supplier: 'digest', task: 'off', nonsense: 'now' }, muted: ['mossbloom_nl'] });
  assert.equal(notifications.enqueue('inquiry', 'a', 'A'), true);
  assert.equal(notifications.enqueue('inquiry', 'a', 'A'), false);
  notifications.enqueue('supplier', 'b', 'B');
  notifications.enqueue('task', 'c', 'C');
  notifications.enqueue('inquiry', 'd', 'D', { storeId: 'mossbloom_nl' });
  await notifications.flush();
  assert.deepEqual(sent.splice(0), ['A']);
  assert.deepEqual(['b', 'c', 'd'].map(status), ['digest', 'skipped', 'skipped']);
});

test('quiet hours hold everything except failures, and release it afterwards', async () => {
  notifications.savePrefs({ quiet: { on: true, from: '22:00', to: '08:00' } });
  const night = new Date('2026-12-01T23:30:00Z'); // 01:30 in Vilnius
  notifications.enqueue('inquiry', 'e', 'E');
  notifications.enqueue('failure', 'f', 'F');
  await notifications.flush({ now: night });
  assert.deepEqual(sent.splice(0), ['F']);
  await notifications.flush({ now: new Date('2026-12-02T07:00:00Z') });
  assert.deepEqual(sent.splice(0), ['E']);
  notifications.savePrefs({ quiet: { on: false } });
});

test('overdue production and repeated sync failures are announced once; the summary once a day', async () => {
  db.prepare("INSERT INTO production_queue (order_id, store_id, order_number, product_name, due_date) VALUES ('9', 'bloom_lt', '#9', 'S', '2026-12-10')").run();
  for (let i = 0; i < 3; i++) db.prepare("INSERT INTO sync_log (store_id, status, error_message) VALUES ('mossbloom_dk', 'error', '401')").run();
  const morning = new Date('2026-12-12T09:00:00Z');
  for (let i = 0; i < 2; i++) {
    watch.overdue('2026-12-12');
    await watch.failures('2026-12-12', { checkSites: false });
    watch.summaries(morning);
    await notifications.flush({ now: morning });
  }
  assert.equal(sent.filter(t => t.includes('Praleistas gamybos terminas')).length, 1);
  assert.equal(sent.filter(t => t.includes('nepavyksta gauti užsakymų')).length, 1);
  const daily = sent.filter(t => t.includes('Dienos santrauka'));
  assert.equal(daily.length, 1);
  assert.match(daily[0], /Vėluojančios gamybos kortelės: <b>1<\/b>/);
  assert.match(daily[0], /Tiekėjo laiškas: <b>1<\/b>/);
});

test('a status button moves only that store\'s production cards', async () => {
  for (const store of ['bloom_lt', 'mossbloom_de']) {
    db.prepare("INSERT INTO production_queue (order_id, store_id, product_name) VALUES ('77', ?, 'S')").run(store);
  }
  await telegram.handleCallback({ id: '1', data: 'start|bloom_lt|77', message: { chat: { id: 1 }, message_id: 2 } });
  const stage = store => db.prepare("SELECT stage FROM production_queue WHERE order_id = '77' AND store_id = ?").get(store).stage;
  assert.deepEqual([stage('bloom_lt'), stage('mossbloom_de')], ['gaminama', 'gauta']);
});
