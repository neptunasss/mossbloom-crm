'use strict';

const db = require('../database');

const STORE_COUNTRY = Object.fromEntries(require('../../public/js/stores').map(s => [s.id, s.label]));

// Resolve country code — prefer billing, fallback to store_id
function getCountryCode(billingCountry, storeId) {
  const bc = (billingCountry || '').trim().toUpperCase();
  if (Object.values(STORE_COUNTRY).includes(bc)) return bc;
  return STORE_COUNTRY[storeId] || '';
}

function addDays(dateStr, n) {
  const d = new Date(dateStr || new Date());
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

const sizeOf = item => {
  const meta = (item.meta_data || []).find(m =>
    ['pa_size', 'size', 'Size'].includes(m.key) || (m.display_key || '').toLowerCase().includes('size'));
  return meta?.display_value || meta?.value || '';
};

/**
 * One card per order line, identified by store + order + line id, so repeating
 * it changes nothing. Cards made before line ids existed are matched by name
 * and size; only lines that have no card at all are added.
 */
const addOrderToQueue = db.transaction((storeId, order) => {
  const orderId = String(order.id);
  const country = getCountryCode(order.billing?.country, storeId);
  const dueDate = addDays((order.date_created || '').slice(0, 10), 14);
  const orderNumber = order.number ? `#${order.number}` : `#${order.id}`;
  const items = order.line_items?.length ? order.line_items : [{ id: 0, name: `Užsakymas ${orderNumber}`, quantity: 1 }];

  const cards = db.prepare('SELECT * FROM production_queue WHERE store_id = ? AND order_id = ?').all(storeId, orderId);
  const known = new Set(cards.map(c => c.line_item_id).filter(id => id != null));
  const legacy = cards.filter(c => c.line_item_id == null);
  const adopt = db.prepare('UPDATE production_queue SET line_item_id = ?, quantity = ? WHERE id = ?');
  const missing = [];
  for (const item of items) {
    const lineId = item.id ?? 0;
    if (known.has(lineId)) continue;
    const i = legacy.findIndex(c => c.product_name === item.name && (c.product_size || '') === sizeOf(item));
    if (i >= 0) adopt.run(lineId, item.quantity || 1, legacy.splice(i, 1)[0].id);
    else missing.push(item);
  }
  // an unmatched old card (renamed by hand) still stands for one of the lines
  const add = missing.slice(legacy.length);
  const insert = db.prepare(`
    INSERT INTO production_queue
      (order_id, store_id, order_number, product_name, product_size, product_image,
       country, country_flag, due_date, line_item_id, quantity)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const item of add) {
    insert.run(orderId, storeId, orderNumber, item.name || `Užsakymas ${orderNumber}`, sizeOf(item), item.image?.src || '',
      country, country, dueDate, item.id ?? 0, item.quantity || 1);
  }
  return add.length;
});

// Backfill cards and missing lines for orders still being made
function populateFromCache() {
  const orders = db.prepare(`
    SELECT store_id, order_id, date_created, data FROM orders_cache
    WHERE status = 'processing'
    ORDER BY date_created DESC
    LIMIT 500
  `).all();
  let added = 0;
  for (const row of orders) {
    let parsed;
    try { parsed = JSON.parse(row.data); } catch { continue; }
    added += addOrderToQueue(row.store_id, { ...parsed, id: row.order_id, date_created: row.date_created });
  }
  return added;
}

const SAME_ORDER = `o.store_id = production_queue.store_id AND CAST(o.order_id AS TEXT) = production_queue.order_id`;

// A completed order is delivered; its own completion time is kept, never guessed
function markCompletedAsPristatyta() {
  db.prepare(`
    UPDATE production_queue
    SET stage = 'pristatyta', updated_at = datetime('now'),
        delivered_at = (SELECT json_extract(o.data, '$.date_completed') FROM orders_cache o WHERE ${SAME_ORDER})
    WHERE stage NOT IN ('pristatyta', 'atsaukta')
      AND EXISTS (SELECT 1 FROM orders_cache o WHERE ${SAME_ORDER} AND o.status = 'completed')
  `).run();
}

// Cancelled, refunded and failed orders leave the board but keep their card and notes
function cleanupStaleGauta() {
  db.prepare(`
    UPDATE production_queue
    SET stage = 'atsaukta', updated_at = datetime('now')
    WHERE stage NOT IN ('pristatyta', 'atsaukta')
      AND EXISTS (SELECT 1 FROM orders_cache o WHERE ${SAME_ORDER} AND o.status IN ('cancelled', 'refunded', 'failed'))
  `).run();
}

// Fix existing rows that have blank country — backfill from store_id
function fixBlankCountries() {
  const rows = db.prepare(
    "SELECT id, store_id FROM production_queue WHERE country = '' OR country IS NULL"
  ).all();
  for (const r of rows) {
    const code = STORE_COUNTRY[r.store_id] || '';
    if (code) {
      db.prepare(
        "UPDATE production_queue SET country = ?, country_flag = ? WHERE id = ?"
      ).run(code, code, r.id);
    }
  }
  return rows.length;
}

module.exports = {
  addOrderToQueue,
  populateFromCache,
  markCompletedAsPristatyta,
  cleanupStaleGauta,
  fixBlankCountries,
  getCountryCode,
  addDays,
};
