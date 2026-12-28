const express = require('express');
const router  = express.Router();
const requireAuth = require('../middleware/auth');
const db = require('../database');
const { stores, fetchAllStoreOrders } = require('../services/woocommerce');
const telegram = require('../services/telegram');
const { addOrderToQueue, markCompletedAsPristatyta, cleanupStaleGauta } = require('../services/production-queue');
const fx = require('../services/fx');
const jobs = require('../services/jobs');
const ledger = require('../services/ledger');
const stats = require('../services/accounting-stats');

// List orders — WooCommerce cache + B2B manual orders
router.get('/', requireAuth, (req, res) => {
  const { store, status, search, limit = 300, offset = 0, from, to, payment, production, delivery } = req.query;

  // Load source tags into a lookup map
  const sourceMap = {};
  try {
    const allSources = db.prepare('SELECT store_id, order_id, source FROM order_sources').all();
    for (const s of allSources) sourceMap[`${s.store_id}:${s.order_id}`] = s.source;
  } catch {}

  // WC orders
  let wcOrders = [];
  if (!store || store === 'all' || store !== 'b2b') {
    let query = `
      SELECT store_id, order_id, customer_name, customer_email,
             status, total, currency, date_created, producer_status,
             CASE WHEN json_valid(data) THEN json_extract(data, '$.date_paid') END AS date_paid
      FROM orders_cache WHERE (hidden IS NULL OR hidden = 0)
    `;
    const params = [];

    if (store && store !== 'all') {
      query += ' AND store_id = ?';
      params.push(store);
    }
    if (status && status !== 'all') {
      query += ' AND status = ?';
      params.push(status);
    }
    if (search) {
      query += ' AND (customer_name LIKE ? OR customer_email LIKE ? OR CAST(order_id AS TEXT) LIKE ?)';
      const s = `%${search}%`;
      params.push(s, s, s);
    }

    query += ' ORDER BY date_created DESC';
    wcOrders = db.prepare(query).all(...params).map(o => ({
      ...o,
      source: sourceMap[`${o.store_id}:${String(o.order_id)}`] || null,
    }));
  }

  // B2B orders — one canonical table, mirrored from the PAJAMOS sheet
  let b2bOrders = [];
  if (!store || store === 'all' || store === 'b2b') {
    let b2bQuery = "SELECT * FROM b2b_orders WHERE status != 'cancelled'";
    const b2bArgs = [];
    if (search) {
      b2bQuery += ' AND (customer_name LIKE ? OR description LIKE ? OR customer_email LIKE ?)';
      const s = `%${search}%`;
      b2bArgs.push(s, s, s);
    }
    b2bOrders = db.prepare(b2bQuery).all(...b2bArgs).map(o => ({
      store_id:       'b2b',
      order_id:       o.id,
      customer_name:  o.customer_name,
      customer_email: o.customer_email || '',
      status:         o.status === 'paid' ? 'completed' : o.status,
      total:          String(o.amount),
      currency:       o.currency || 'EUR',
      date_created:   o.order_date + 'T00:00:00',
      producer_status: null,
      is_b2b:         true,
      from_sheet:     o.source === 'sheet',
      description:    o.description,
      has_invoice:    o.has_invoice,
      source:         sourceMap[`b2b:${o.id}`] || null,
    })).filter(o => !status || status === 'all' || o.status === status);
  }

  const allOrders = [...b2bOrders, ...wcOrders].sort((a, b) =>
    b.date_created.localeCompare(a.date_created)
  );

  // Payment comes from the shop, production and delivery from the Gamyba card.
  const cards = new Map(db.prepare("SELECT store_id, order_id, stage FROM production_queue WHERE order_id != ''").all()
    .map(c => [`${c.store_id}:${c.order_id}`, c.stage]));
  const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  const filtered = allOrders.map(({ date_paid, ...o }) => {
    const stage = cards.get(`${o.store_id}:${o.order_id}`) || null;
    return {
      ...o,
      production: stage,
      payment: o.status === 'refunded' ? 'refunded' : ['cancelled', 'failed'].includes(o.status) ? 'void'
        : date_paid || ['completed', 'paid'].includes(o.status) ? 'paid' : 'unpaid',
      delivery: stage === 'pristatyta' ? 'delivered' : stage === 'issista' ? 'sent' : stage && stage !== 'atsaukta' ? 'waiting' : 'unknown',
    };
  }).filter(o => (!isDate(from) || o.date_created.slice(0, 10) >= from)
    && (!isDate(to) || o.date_created.slice(0, 10) <= to)
    && (!payment || o.payment === payment)
    && (!production || (production === 'none' ? !o.production : o.production === production))
    && (!delivery || o.delivery === delivery));

  const total   = filtered.length;
  const sliced  = filtered.slice(Number(offset), Number(offset) + Number(limit));
  res.json({ orders: sliced, total });
});

// Create a B2B order in the CRM. It counts as revenue only once the matching
// payment row appears in the PAJAMOS sheet (same amount within 45 days).
router.post('/b2b', requireAuth, (req, res) => {
  const { customer_name, customer_email, amount, description, has_invoice, order_date } = req.body;

  if (!customer_name || !amount || !order_date) {
    return res.status(400).json({ error: 'customer_name, amount ir order_date privalomi' });
  }
  const amt = parseFloat(amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    return res.status(400).json({ error: 'Netinkama suma' });
  }
  const desc = description || customer_name;

  const orderResult = db.prepare(`
    INSERT INTO b2b_orders (customer_name, customer_email, amount, currency, description, has_invoice, order_date, source, status, name_locked)
    VALUES (?, ?, ?, 'EUR', ?, ?, ?, 'manual', 'pending', 1)
  `).run(customer_name, customer_email || '', amt, description || '', has_invoice ? 1 : 0, order_date);

  // Auto-add to production queue
  try {
    const pqDue = new Date(order_date);
    pqDue.setDate(pqDue.getDate() + 14);
    db.prepare(`
      INSERT OR IGNORE INTO production_queue
        (order_id, store_id, order_number, product_name, customer_name, country, country_flag, due_date, stage)
      VALUES (?, 'b2b', ?, ?, ?, 'LT', 'B2B', ?, 'gauta')
    `).run(String(orderResult.lastInsertRowid), `B2B-${orderResult.lastInsertRowid}`, desc, customer_name, pqDue.toISOString().slice(0, 10));
  } catch {}

  res.status(201).json({
    id: orderResult.lastInsertRowid,
    customer_name, amount: amt, currency: 'EUR', description, has_invoice, order_date,
  });
});

// Standalone sync function — used by the route AND by startup/interval auto-sync.
// A second caller while one is running shares its result.
function runSync() {
  return jobs.run('woocommerce-sync', syncStores, { retries: 0 });
}

async function syncStores() {
  const results = [];
  console.log('[sync] starting for', stores.map(s => `${s.id}(url=${s.url},key=${s.key ? 'set' : 'MISSING'})`).join(', '));

  for (const store of stores) {
    if (!store.url || !store.key || !store.secret) {
      console.error(`[sync] ${store.id} skipped — missing env vars (url=${store.url}, key=${store.key ? 'set' : 'MISSING'}, secret=${store.secret ? 'set' : 'MISSING'})`);
      results.push({ store: store.id, name: store.name, status: 'skipped', reason: 'not configured' });
      continue;
    }

    const wasSyncedBefore = db.prepare(
      'SELECT id FROM sync_log WHERE store_id = ? AND status = ? LIMIT 1'
    ).get(store.id, 'success');

    try {
      const orders = await fetchAllStoreOrders(store);

      const upsert = db.prepare(`
        INSERT INTO orders_cache
          (store_id, order_id, customer_name, customer_email, status, total, currency, date_created, data, synced_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(store_id, order_id) DO UPDATE SET
          customer_name  = excluded.customer_name,
          customer_email = excluded.customer_email,
          status         = excluded.status,
          total          = excluded.total,
          currency       = excluded.currency,
          date_created   = excluded.date_created,
          data           = excluded.data,
          synced_at      = excluded.synced_at
      `);

      db.exec('BEGIN');
      try {
        for (const order of orders) {
          const first = order.billing?.first_name || '';
          const last  = order.billing?.last_name  || '';
          const name  = `${first} ${last}`.trim() || order.billing?.email || 'Unknown';
          upsert.run(
            store.id, order.id, name,
            order.billing?.email || '',
            order.status, order.total, order.currency,
            order.date_created, JSON.stringify(order)
          );
        }
        db.exec('COMMIT');
      } catch (txErr) {
        db.exec('ROLLBACK');
        throw txErr;
      }

      // Add new processing orders to production queue
      for (const order of orders) {
        if (['processing', 'on-hold'].includes(order.status)) {
          addOrderToQueue(store.id, order);
        }
      }

      // A newly connected store: its existing orders are history, never announce them
      if (!wasSyncedBefore) {
        const mark = db.prepare('INSERT OR IGNORE INTO telegram_notifications (store_id, order_id, message_id, reminded_at) VALUES (?, ?, 0, datetime(\'now\'))');
        for (const order of orders) mark.run(store.id, order.id);
      }

      if (wasSyncedBefore && telegram.configured) {
        const unnotified = db.prepare(`
          SELECT * FROM orders_cache
          WHERE store_id = ?
            AND date_created > datetime('now', '-14 days')
            AND status IN ('processing', 'completed')
            AND NOT EXISTS (
              SELECT 1 FROM telegram_notifications
              WHERE store_id = orders_cache.store_id
                AND order_id = orders_cache.order_id
            )
          ORDER BY date_created DESC
          LIMIT 20
        `).all(store.id);

        for (const o of unnotified) {
          await telegram.sendOrderNotification(store.id, o);
        }
      }

      db.prepare('INSERT INTO sync_log (store_id, status, orders_fetched) VALUES (?, ?, ?)')
        .run(store.id, 'success', orders.length);

      results.push({ store: store.id, name: store.name, status: 'success', count: orders.length });
    } catch (err) {
      console.error(`[sync] ${store.id} error: ${err.message}`, err.stack);
      db.prepare('INSERT INTO sync_log (store_id, status, error_message) VALUES (?, ?, ?)')
        .run(store.id, 'error', err.message);
      results.push({ store: store.id, name: store.name, status: 'error', error: err.message });
    }
  }

  // Sync production queue state with WC order statuses
  markCompletedAsPristatyta();
  cleanupStaleGauta();

  return results;
}

// Sync all stores from WooCommerce
router.post('/sync', requireAuth, async (req, res) => {
  const results = await runSync();
  res.json({ results });
});

// Update production status from the UI
router.patch('/:storeId/:orderId/producer-status', requireAuth, (req, res) => {
  const { storeId, orderId } = req.params;
  const { status } = req.body;
  const allowed = ['', 'started', 'ready'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  db.prepare('UPDATE orders_cache SET producer_status = ? WHERE store_id = ? AND order_id = ?')
    .run(status || null, storeId, parseInt(orderId));
  res.json({ ok: true });
});

// Last sync info per store
router.get('/sync-status', requireAuth, async (req, res) => {
  const rate = await fx.getDkkPerEur().catch(() => 7.46);
  const thisMonth = stats.today().slice(0, 7);

  const statuses = stores.map(store => {
    const last = db.prepare(
      'SELECT status, orders_fetched, synced_at FROM sync_log WHERE store_id = ? ORDER BY synced_at DESC LIMIT 1'
    ).get(store.id);

    const { cnt } = db.prepare('SELECT COUNT(*) as cnt FROM orders_cache WHERE store_id = ?').get(store.id);

    const sales = ledger.getRows(db, rate, `${thisMonth}-01`, `${thisMonth}-31`)
      .filter(r => r.type === 'income' && r.paid && r.storeKey === store.id);
    const monthOrders  = sales.length;
    const monthRevenue = sales.reduce((s, r) => s + r.amountEUR, 0);

    return {
      store: store.id,
      name: store.name,
      label: store.label,
      color: store.color,
      orderCount: cnt,
      monthOrders,
      monthRevenue,
      configured: !!(store.url && store.key && store.secret),
      lastSync: last?.synced_at || null,
      lastSyncStatus: last?.status || null,
    };
  });

  res.json(statuses);
});

// Get order source tag
router.get('/:storeId/:orderId/source', requireAuth, (req, res) => {
  const { storeId, orderId } = req.params;
  try {
    const row = db.prepare('SELECT source FROM order_sources WHERE store_id = ? AND order_id = ?').get(storeId, orderId);
    res.json({ source: row?.source || null });
  } catch {
    res.json({ source: null });
  }
});

// Set/update order source tag
router.put('/:storeId/:orderId/source', requireAuth, (req, res) => {
  const { storeId, orderId } = req.params;
  const { source } = req.body;
  const ALLOWED = ['Meta', 'Google', 'Organic', 'Referral', 'Repeat', 'B2B outbound', 'Other'];
  if (source && !ALLOWED.includes(source)) return res.status(400).json({ error: 'Invalid source' });
  try {
    if (!source) {
      db.prepare('DELETE FROM order_sources WHERE store_id = ? AND order_id = ?').run(storeId, orderId);
    } else {
      db.prepare(`
        INSERT INTO order_sources (store_id, order_id, source) VALUES (?, ?, ?)
        ON CONFLICT(store_id, order_id) DO UPDATE SET source = excluded.source
      `).run(storeId, orderId, source);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Edit order fields
router.patch('/:storeId/:orderId', requireAuth, (req, res) => {
  const { storeId, orderId } = req.params;
  const { status, notes, customer_name, amount, description } = req.body;

  try {
    if (storeId === 'b2b') {
      const order = db.prepare('SELECT * FROM b2b_orders WHERE id = ?').get(parseInt(orderId));
      if (!order) return res.status(404).json({ error: 'Įrašas nerastas' });
      const { customer_email, vat_rate } = req.body;
      const fields = [];
      const vals   = [];
      const set = (col, v) => { fields.push(`${col} = ?`); vals.push(v); };
      if (customer_name !== undefined && customer_name !== order.customer_name) { set('customer_name', customer_name); set('name_locked', 1); }
      if (customer_email !== undefined) set('customer_email', customer_email);
      if (description !== undefined) set('description', description);
      if (vat_rate !== undefined && Number(vat_rate) >= 0 && Number(vat_rate) < 100) set('vat_rate', Number(vat_rate));
      if (amount !== undefined && Math.abs(parseFloat(amount) - order.amount) > 0.001) {
        if (order.source === 'sheet') return res.status(409).json({ error: 'Sumą keiskite Google Sheets lentelėje' });
        set('amount', parseFloat(amount));
      }
      if (fields.length) {
        vals.push(order.id);
        db.prepare(`UPDATE b2b_orders SET ${fields.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...vals);
      }
    } else {
      const fields = [];
      const vals   = [];
      if (status !== undefined) { fields.push('status = ?'); vals.push(status); }
      if (fields.length) {
        vals.push(storeId, parseInt(orderId));
        db.prepare(`UPDATE orders_cache SET ${fields.join(', ')} WHERE store_id = ? AND order_id = ?`).run(...vals);
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete order — WC: soft-delete (hidden=1); B2B: hard-delete
router.delete('/:storeId/:orderId', requireAuth, (req, res) => {
  const { storeId, orderId } = req.params;
  try {
    if (storeId === 'b2b') {
      const order = db.prepare('SELECT source, status FROM b2b_orders WHERE id = ?').get(parseInt(orderId));
      if (!order) return res.status(404).json({ error: 'Įrašas nerastas' });
      if (order.source === 'sheet' && order.status === 'paid') {
        return res.status(403).json({ error: 'Šis užsakymas yra Google Sheets (PAJAMOS) — ištrinkite jį ten' });
      }
      // kept in the database as cancelled, never hard-deleted
      db.prepare("UPDATE b2b_orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(parseInt(orderId));
      db.prepare("UPDATE production_queue SET stage = 'atsaukta', updated_at = datetime('now') WHERE store_id = 'b2b' AND order_id = ?").run(String(orderId));
    } else {
      db.prepare('UPDATE orders_cache SET hidden = 1 WHERE store_id = ? AND order_id = ?')
        .run(storeId, parseInt(orderId));
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = { router, runSync };
