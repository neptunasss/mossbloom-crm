const express     = require('express');
const router      = express.Router();
const requireAuth = require('../middleware/auth');
const db          = require('../database');
const fx          = require('../services/fx');
const stats       = require('../services/accounting-stats');
const sheetsSync       = require('../services/sheets-sync');
const ledger           = require('../services/ledger');
const jobs             = require('../services/jobs');
const classification   = require('../services/classification');
const margins          = require('../services/margins');
const finance          = require('../services/finance');

const STORE_NAME = { ...stats.STORE_NAME, b2b: 'B2B' };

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
    ['Data', 'Tipas', 'Aprašymas', 'Kategorija', 'Parduotuvė', 'Šaltinis', 'Suma EUR', 'PVM EUR', 'Be PVM EUR', 'Apmokėta', 'Pastabos',
      'Priskyrimas', 'Sąnaudų rūšis', 'Mossbloom EUR', 'Prognozuojama savikaina EUR'],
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
      e.biz || '',
      e.costKind || '',
      e.mbEUR != null ? e.mbEUR.toFixed(2) : '',
      e.cogsEUR != null ? e.cogsEUR.toFixed(2) : '',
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

// ── Classification ─────────────────────────────────────────────────────────────
// GET /api/accounting/expenses?from=&to=&biz=
router.get('/expenses', requireAuth, async (req, res) => {
  const rate = await fx.getDkkPerEur();
  const { from = '0000-01-01', to = '9999-12-31', biz } = req.query;
  let list = ledger.getRows(db, rate, from, to).filter(r => r.type === 'expense');
  if (biz) list = list.filter(r => r.biz === biz);
  const types = [...new Set(db.prepare("SELECT * FROM accounting_entries WHERE type = 'expense' AND excluded_at IS NULL").all()
    .map(e => classification.sheetFields(e).type).filter(Boolean))].sort();
  res.json({ expenses: list, types });
});

/** { biz, share_pct, cost_kind } from a request body, or an error message */
function choice(body) {
  const biz = body.biz || null;
  const kind = body.cost_kind || null;
  if (biz && !classification.BUSINESSES.includes(biz)) return { error: 'Nežinomas priskyrimas' };
  if (kind && !classification.KINDS.includes(kind)) return { error: 'Nežinoma sąnaudų rūšis' };
  let share = null;
  if (biz === 'shared') {
    share = parseFloat(body.share_pct);
    if (!(share >= 0 && share <= 100)) return { error: 'Nurodykite Mossbloom dalį procentais (0–100)' };
  }
  return { biz, share, kind };
}

// POST /api/accounting/classify  { ids, biz, share_pct, cost_kind }  — empty biz returns to automatic
router.post('/classify', requireAuth, (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  const c = choice(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  if (!ids.length) return res.status(400).json({ error: 'Nepasirinkta nė viena išlaida' });
  res.json({ updated: finance.classify(db, ids, c) });
});

router.get('/rules', requireAuth, (req, res) => res.json({ rules: classification.loadRules(db) }));

/** The rule described by a request body, or an error message */
function ruleFrom(body) {
  const c = choice(body);
  if (c.error || !c.biz) return { error: c.error || 'Pasirinkite priskyrimą' };
  const category = String(body.category || '');
  const text = String(body.text || '').trim().slice(0, 200);
  if (!category && !text) return { error: 'Nurodykite kategoriją arba aprašymo tekstą' };
  const date = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  return { rule: { category, text, date_from: date(body.date_from), date_to: date(body.date_to), biz: c.biz, share_pct: c.share, cost_kind: c.kind } };
}

router.post('/rules/preview', requireAuth, (req, res) => {
  const { rule, error } = ruleFrom(req.body);
  if (error) return res.status(400).json({ error });
  res.json(finance.previewRule(db, rule));
});

router.post('/rules', requireAuth, (req, res) => {
  const { rule, error } = ruleFrom(req.body);
  if (error) return res.status(400).json({ error });
  res.status(201).json({ id: finance.addRule(db, rule) });
});

router.delete('/rules/:id', requireAuth, (req, res) => {
  finance.deleteRule(db, parseInt(req.params.id));
  res.json({ success: true });
});

router.get('/history', requireAuth, (req, res) => res.json({ history: finance.history(db) }));

router.post('/history/:id/undo', requireAuth, (req, res) => {
  const result = finance.undo(db, parseInt(req.params.id));
  if (!result) return res.status(404).json({ error: 'Šis veiksmas jau atšauktas arba nerastas' });
  res.json(result);
});

// ── VAT and monthly reports ────────────────────────────────────────────────────
router.get('/vat', requireAuth, async (req, res) => {
  const rate = await fx.getDkkPerEur();
  const period = stats.resolvePeriod(req.query);
  let rows = ledger.getRows(db, rate, period.from, period.to);
  if (req.query.store_id) rows = rows.filter(r => stats.matchesStoreFilter(r, req.query.store_id));
  res.json({ period, ...finance.vatReport(rows) });
});

router.get('/monthly', requireAuth, async (req, res) => {
  const rate = await fx.getDkkPerEur();
  const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : stats.today().slice(0, 4);
  res.json({ year, months: finance.monthly(db, rate, year, req.query.store_id || '', stats.today()) });
});

// ── Gross margin ───────────────────────────────────────────────────────────────
router.get('/margins', requireAuth, (req, res) => {
  const names = new Map();
  for (const { data } of db.prepare("SELECT data FROM orders_cache WHERE status IN ('completed','processing')").all()) {
    try {
      for (const i of JSON.parse(data).line_items || []) if (i.name) names.set(margins.productKey(i.name), i.name);
    } catch {}
  }
  const overrides = db.prepare('SELECT * FROM margin_overrides').all();
  res.json({
    global: margins.globalMargin(db),
    products: [...names].map(([key, name]) => ({ key, name, margin_pct: overrides.find(o => o.scope === 'product' && o.key === key)?.margin_pct ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    orders: overrides.filter(o => o.scope === 'order'),
  });
});

// PUT /api/accounting/margins  { scope: global|product|order, key, margin_pct }  — null removes
router.put('/margins', requireAuth, (req, res) => {
  const { scope, key, margin_pct } = req.body;
  try {
    margins.save(db, scope, key, margin_pct === null || margin_pct === '' ? null : Number(margin_pct));
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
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
      (type, source, category, description, amount, currency, entry_date, notes, store_id, biz)
    VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    safeType,
    category || 'Kita',
    description,
    parseFloat(amount) || 0,
    currency || 'EUR',
    entry_date,
    notes || '',
    STORE_NAME[req.body.store_id] ? req.body.store_id : '',
    safeType === 'expense' && STORE_NAME[req.body.store_id] ? req.body.store_id : null,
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
