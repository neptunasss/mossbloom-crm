'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const queue = require('../server/services/production-queue');
const view = require('../server/services/production-view');

const order = {
  id: 700, number: '700', date_created: '2026-12-01T10:00:00', date_paid: '2026-12-01T10:05:00',
  billing: { first_name: 'Testas', last_name: 'Pirkėjas', country: 'DK' }, shipping_lines: [{ method_title: 'DPD' }],
  line_items: [
    { id: 1, name: 'Runde mosvægge pude - Sort', quantity: 2, meta_data: [
      { key: 'pa_size', display_key: 'Størrelse', display_value: 'Ø80 cm' },
      { key: 'pa_frame', display_key: 'Rammens farve', display_value: 'Sort' },
      { key: '_reduced_stock', value: '1' }] },
    { id: 2, name: 'Skydas 100x70', quantity: 1 },
  ],
};
db.prepare(`INSERT INTO orders_cache (store_id, order_id, customer_name, status, total, currency, date_created, data)
  VALUES ('mossbloom_dk', 700, 'Testas', 'processing', '100', 'DKK', '2026-12-01T10:00:00', ?)`).run(JSON.stringify(order));
queue.addOrderToQueue('mossbloom_dk', order);
const set = (line, sql) => db.prepare(`UPDATE production_queue SET ${sql} WHERE order_id = '700' AND line_item_id = ?`).run(line);
const read = () => view.list({ today: '2026-12-28', period: 30 });
const line = (data, n) => data.items.find(c => c.line_item_id === n);

test('cards take size, frame colour and customer from the order, and nothing it does not say', () => {
  const data = read();
  assert.equal(line(data, 1).product_size, 'Ø80 cm');
  assert.equal(line(data, 1).frame_color, 'Sort');
  assert.equal(line(data, 1).moss_type, 'Kupstinės samanos');
  assert.equal(line(data, 1).customer_name, 'Testas Pirkėjas');
  assert.equal(line(data, 1).payment, 'Apmokėta');
  assert.deepEqual(line(data, 1).options, []);
  assert.equal(line(data, 2).product_size, '100×70 cm');
  assert.equal(view.sizeFromName('Trio pudemos (Ø50, Ø40 og Ø30 cm)'), 'ø50, ø40, ø30 cm');
  assert.equal(line(data, 2).frame_color, '');
  assert.equal(line(data, 2).moss_type, '');
});

test('a value typed by hand wins over the order', () => {
  set(1, "frame_color = 'Balta'");
  assert.equal(line(read(), 1).frame_color, 'Balta');
});

test('an order is ready to send only when all of it is ready', () => {
  set(1, "stage = 'paruosta'");
  assert.equal(read().summary.to_send, 0);
  set(2, "stage = 'paruosta'");
  const s = read().summary;
  assert.equal(s.to_send, 1);
  assert.equal(s.ready, 2);
});

test('delivered cards leave the board after the chosen days, and undated ones are not counted as delivered', () => {
  set(1, "stage = 'pristatyta', delivered_at = '2026-12-01T12:00:00'");
  set(2, "stage = 'pristatyta', delivered_at = NULL, stage_changed_at = '2026-12-27 09:00:00'");
  let data = read();
  assert.equal(line(data, 1).archived, true);
  assert.equal(line(data, 2).archived, false);
  assert.equal(data.summary.delivered, 1);
  assert.equal(data.summary.delivered_undated, 1);
  assert.equal(view.saveArchiveDays(60), 60);
  assert.equal(line(read(), 1).archived, false);
  assert.equal(view.saveArchiveDays(0), null);
});

test('an old card without a line id, on an order with the name only under shipping, is still filled in', () => {
  const old = { id: 701, billing: { email: 'a@b.test' }, shipping: { first_name: 'Ona', last_name: 'Testė' },
    line_items: [{ id: 9, name: 'Skydas', meta_data: [{ key: 'f', display_key: 'Rėmelio spalva', display_value: 'Ruda' }] }] };
  db.prepare(`INSERT INTO orders_cache (store_id, order_id, customer_name, status, total, currency, date_created, data)
    VALUES ('bloom_lt', 701, 'x', 'completed', '50', 'EUR', '2026-12-01', ?)`).run(JSON.stringify(old));
  db.prepare("INSERT INTO production_queue (order_id, store_id, product_name, stage) VALUES ('701', 'bloom_lt', 'Skydas', 'gauta')").run();
  const card = read().items.find(c => c.order_id === '701');
  assert.equal(card.customer_name, 'Ona Testė');
  assert.equal(card.frame_color, 'Ruda');
});
