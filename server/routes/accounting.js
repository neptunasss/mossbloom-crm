const express     = require('express');
const router      = express.Router();
const requireAuth = require('../middleware/auth');
const db          = require('../database');
const fx          = require('../services/fx');
const stats       = require('../services/accounting-stats');
const sheetsSync       = require('../services/sheets-sync');
const ledger           = require('../services/ledger');
const jobs             = require('../services/jobs');

const STORE_NAME = { ...stats.STORE_NAME, b2b: 'B2B' };

// ── Today's activity + alerts ─────────────────────────────────────────────────
// GET /api/accounting/today
router.get('/today', requireAuth, async (req, res) => {
  try {
    const data = await stats.buildTodayData(db);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Dashboard (stats, chart, stores, transactions) ───────────────────────────
// GET /api/accounting/dashboard?period=this_month|last_month|...&from=&to=&type=&category=&store_id=

router.get('/dashboard', requireAuth, async (req, res) => {
  try {
    const data = await stats.buildDashboard(db, req.query);
    res.json(data);
  } catch (err) {
    console.error('[acct-dashboard] error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Summary bar ────────────────────────────────────────────────────────────────
// GET /api/accounting/summary?month=YYYY-MM&store_id=

router.get('/summary', requireAuth, async (req, res) => {
  const month = req.query.month || stats.today().slice(0, 7);
  const rate  = await fx.getDkkPerEur();

  let rows = ledger.getRows(db, rate, `${month}-01`, `${month}-31`);
  if (req.query.store_id) rows = rows.filter(r => stats.matchesStoreFilter(r, req.query.store_id));
  const t = ledger.summarize(rows);
  res.json({ ...t, rate, month });
});

// ── P&L chart — last 12 calendar months ───────────────────────────────────────
// GET /api/accounting/chart

router.get('/chart', requireAuth, async (req, res) => {
  const rate = await fx.getDkkPerEur();
  const data = stats.buildChartMonths(db, rate).map(({ month, incomeEUR, expensesEUR }) => ({
    month, incomeEUR, expensesEUR,
  }));

  res.json({ months: data, rate });
});

// ── CSV export ─────────────────────────────────────────────────────────────────
// GET /api/accounting/export.csv?month=YYYY-MM&store_id=

router.get('/export.csv', requireAuth, async (req, res) => {
  const storeId = req.query.store_id || '';
  const rate    = await fx.getDkkPerEur();
  let entries;
  let filename = 'apskaita';

  if (req.query.from && req.query.to) {
    entries = ledger.getRows(db, rate, req.query.from, req.query.to);
    filename = `apskaita-${req.query.from}_${req.query.to}`;
  } else {
    const month = req.query.month || stats.today().slice(0, 7);
    entries = ledger.getRows(db, rate, `${month}-01`, `${month}-31`);
    filename = `apskaita-${month}`;
  }

  if (storeId) entries = entries.filter(e => stats.matchesStoreFilter(e, storeId));

  const rows = [
    ['Data', 'Tipas', 'Aprašymas', 'Kategorija', 'Parduotuvė', 'Šaltinis', 'Suma EUR', 'PVM EUR', 'Be PVM EUR', 'Apmokėta', 'Pastabos'],
    ...entries.map(e => [
      e.entry_date,
      e.type === 'income' ? 'Pajamos' : 'Išlaidos',
      e.description,
      e.category || '',
      STORE_NAME[e.storeKey] || e.storeKey || '',
      e.source || '',
      e.amountEUR.toFixed(2),
      e.vatEUR.toFixed(2),
      e.netEUR.toFixed(2),
      e.paid ? 'taip' : 'ne',
      e.notes || '',
    ]),
  ];

  const csv = rows
    .map(r => r.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\r\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
  res.send('﻿' + csv); // UTF-8 BOM for Excel
});

// ── List entries ───────────────────────────────────────────────────────────────
// GET /api/accounting?month=YYYY-MM&type=&category=&store_id=&limit=&offset=

router.get('/', requireAuth, async (req, res) => {
  const { month, from, to, type, category, store_id, limit = 500, offset = 0 } = req.query;
  const rate = await fx.getDkkPerEur();
  const range = from && to ? [from, to] : month ? [`${month}-01`, `${month}-31`] : ['0000-01-01', '9999-12-31'];

  let entries = ledger.getRows(db, rate, ...range);
  if (type)     entries = entries.filter(e => e.type === type);
  if (category) entries = entries.filter(e => e.category === category);
  if (store_id) entries = entries.filter(e => stats.matchesStoreFilter(e, store_id));

  const total = entries.length;
  res.json({ entries: entries.slice(Number(offset), Number(offset) + Number(limit)), total, rate });
});

// ── Google Sheets sync (PAJAMOS B2B orders + IŠLAIDOS expenses) ───────────────
// POST /api/accounting/sync-sheets  body: { force }

router.post('/sync-sheets', requireAuth, async (req, res) => {
  if (!sheetsSync.isConfigured()) {
    return res.status(400).json({ error: 'Google Sheets credentials not configured' });
  }
  try {
    const result = await jobs.run('sheets-sync', () => sheetsSync.runSync({ force: req.body?.force === true }), { retries: 0 });
    res.json({ results: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Assign an expense to a store (or clear it) for per-store profitability
router.patch('/:id/store', requireAuth, (req, res) => {
  const storeId = req.body.store_id || '';
  if (storeId && !STORE_NAME[storeId]) return res.status(400).json({ error: 'Nežinoma parduotuvė' });
  const r = db.prepare("UPDATE accounting_entries SET store_id = ? WHERE id = ? AND type = 'expense'")
    .run(storeId, parseInt(req.params.id));
  res.status(r.changes ? 200 : 404).json({ success: !!r.changes });
});

// ── Create manual entry ────────────────────────────────────────────────────────
// POST /api/accounting  body: { type, category, description, amount, currency, entry_date, notes }

router.post('/', requireAuth, (req, res) => {
  const { type, category, description, amount, currency, entry_date, notes } = req.body;

  if (!description || !amount || !entry_date) {
    return res.status(400).json({ error: 'Aprašymas, suma ir data yra privalomi' });
  }

  const safeType = ['income', 'expense'].includes(type) ? type : 'expense';

  const result = db.prepare(`
    INSERT INTO accounting_entries
      (type, source, category, description, amount, currency, entry_date, notes, store_id)
    VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    safeType,
    category || 'Kita',
    description,
    parseFloat(amount) || 0,
    currency || 'EUR',
    entry_date,
    notes || '',
    STORE_NAME[req.body.store_id] ? req.body.store_id : '',
  );

  const entry = db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ entry });
});

// ── Delete entry ───────────────────────────────────────────────────────────────
// DELETE /api/accounting/:id

router.delete('/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id);
  const entry = db.prepare('SELECT id, source FROM accounting_entries WHERE id=?').get(id);
  if (!entry) {
    return res.status(404).json({ error: 'Įrašas nerastas' });
  }
  // Everything else is mirrored from the sheet or kept as history
  if (entry.source !== 'manual') {
    return res.status(403).json({ error: 'Šis įrašas keičiamas Google Sheets lentelėje' });
  }
  db.prepare('DELETE FROM accounting_entries WHERE id=?').run(id);
  res.json({ success: true });
});

module.exports = router;
