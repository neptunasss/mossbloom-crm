'use strict';

// Estimated gross margin: per order > per product > global (65% unless changed).
const DEFAULT_MARGIN = 65;
const KEY = 'gross_margin_pct';

const productKey = name => String(name || '').trim().toLowerCase();

function globalMargin(db) {
  const v = parseFloat(db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY)?.value);
  return Number.isFinite(v) ? v : DEFAULT_MARGIN;
}

/** Returns marginFor(orderKey, lineItems) as a percentage. */
function loader(db) {
  const fallback = globalMargin(db);
  const orders = new Map();
  const products = new Map();
  for (const o of db.prepare('SELECT scope, key, margin_pct FROM margin_overrides').all()) {
    (o.scope === 'order' ? orders : products).set(o.key, o.margin_pct);
  }
  return (orderKey, items) => {
    if (orders.has(orderKey)) return orders.get(orderKey);
    let weight = 0;
    let sum = 0;
    for (const item of products.size ? items || [] : []) {
      const value = Math.abs(parseFloat(item.total) || 0);
      weight += value;
      sum += value * (products.get(productKey(item.name)) ?? fallback);
    }
    return weight > 0 ? sum / weight : fallback;
  };
}

/** margin null removes the override (or restores the default for scope 'global'). */
function save(db, scope, key, margin) {
  if (margin !== null && !(Number.isFinite(margin) && margin >= 0 && margin <= 100)) {
    throw new Error('Marža turi būti nuo 0 iki 100');
  }
  if (scope === 'global') {
    if (margin === null) db.prepare('DELETE FROM settings WHERE key = ?').run(KEY);
    else db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, String(margin));
    return;
  }
  if (!['order', 'product'].includes(scope) || !key) throw new Error('Netinkamas maržos įrašas');
  const k = scope === 'product' ? productKey(key) : String(key);
  if (margin === null) db.prepare('DELETE FROM margin_overrides WHERE scope = ? AND key = ?').run(scope, k);
  else db.prepare('INSERT INTO margin_overrides (scope, key, margin_pct) VALUES (?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET margin_pct = excluded.margin_pct').run(scope, k, margin);
}

module.exports = { DEFAULT_MARGIN, globalMargin, loader, save, productKey };
