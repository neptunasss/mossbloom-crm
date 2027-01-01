'use strict';

// Company bookkeeping; only the owner and accounting reach it (services/permissions.js).
const express = require('express');
const router = express.Router();
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../database');
const requireAuth = require('../middleware/auth');
const statements = require('../services/statements');
const sheets = require('../services/sheets-sync');

const DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '../../data'), 'bookkeeping');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.use(requireAuth);

let cache = null;
/** The spreadsheet as it is now (read only), kept for five minutes. */
async function sheetRows(refresh) {
  if (!sheets.isConfigured()) return null;
  if (refresh || !cache || Date.now() - cache.at > 5 * 60 * 1000) cache = { at: Date.now(), data: await sheets.fetchTabs() };
  return { income: cache.data.income.rows, expenses: cache.data.expenses.rows };
}

const months = () => db.prepare(`
  SELECT substr(booked_date, 1, 7) month, COUNT(*) count,
         SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END) total_in,
         SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END) total_out
  FROM bank_transactions GROUP BY 1 ORDER BY 1 DESC`).all();

const imports = () => db.prepare('SELECT * FROM bank_imports ORDER BY id DESC LIMIT 50').all()
  .map(i => ({ ...i, checks: JSON.parse(i.checks), skipped: JSON.parse(i.skipped) }));

router.get('/', (req, res) => res.json({ months: months(), imports: imports() }));

router.get('/month/:month', async (req, res) => {
  if (!/^\d{4}-\d{2}$/.test(req.params.month)) return res.status(400).json({ error: 'Neteisingas mėnuo' });
  const transactions = db.prepare('SELECT * FROM bank_transactions WHERE substr(booked_date, 1, 7) = ? ORDER BY booked_date, id').all(req.params.month);
  let rows = null, sheetError = null;
  try { rows = await sheetRows(req.query.refresh === '1'); }
  catch (err) { console.error('[bookkeeping] sheet:', err.message); sheetError = 'Nepavyko perskaityti Google lentelės'; }
  if (!rows) return res.json({ transactions, sheet: null, sheetError: sheetError || 'Google lentelė nesukonfigūruota' });

  // matched across all months, so one row is never claimed by two of them
  const found = statements.matchSheet(db.prepare('SELECT * FROM bank_transactions').all(), rows);
  const claimed = new Set(found.values());
  const unmatched = [['Pajamos', rows.income], ['Išlaidos', rows.expenses]].flatMap(([direction, list]) => list
    .filter(r => r.date.startsWith(req.params.month) && !claimed.has(r))
    .map(r => ({ direction, date: r.date, cents: r.cents, type: r.type, note: r.note })));
  res.json({
    transactions: transactions.map(t => {
      const row = found.get(t.id);
      return { ...t, sheet_row: row ? { date: row.date, type: row.type, note: row.note, invoice: row.invoice } : null };
    }),
    sheet: { unmatched },
  });
});

router.post('/import', (req, res, next) => upload.single('file')(req, res, err => (err ? res.status(400).json({ error: 'Failas per didelis arba netinkamas' }) : next())), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Failas nepasirinktas' });
  const filename = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  let parsed;
  try { parsed = statements.parseStatement(req.file.buffer, filename, { account: String(req.body.account || '').trim().slice(0, 60) }); }
  catch (err) { return res.status(400).json({ error: err.message }); }
  const { transactions, skipped, checks } = parsed;
  if (!transactions.length) return res.status(400).json({ error: `Nerasta nė vienos operacijos${skipped.length ? `: ${skipped[0].reason}` : ''}` });

  // the original is kept as it came, for the audit trail
  const hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, `${hash}${path.extname(filename).toLowerCase()}`), req.file.buffer);

  const added = db.transaction(() => {
    const id = db.prepare('INSERT INTO bank_imports (filename, sha256, row_count, checks, skipped, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(filename.slice(0, 200), hash, transactions.length, JSON.stringify(checks), JSON.stringify(skipped), req.user.id).lastInsertRowid;
    const insert = db.prepare(`INSERT OR IGNORE INTO bank_transactions (import_id, dedupe_key, account, ref, booked_date, value_date, amount_cents,
      currency, orig_cents, orig_currency, fee_cents, balance_cents, counterparty, description, reference, type)
      VALUES (@import_id, @dedupe_key, @account, @ref, @booked_date, @value_date, @amount_cents, @currency, @orig_cents, @orig_currency,
      @fee_cents, @balance_cents, @counterparty, @description, @reference, @type)`);
    const n = transactions.reduce((sum, t) => sum + insert.run({ ...t, import_id: id }).changes, 0);
    db.prepare('UPDATE bank_imports SET added = ? WHERE id = ?').run(n, id);
    return n;
  })();
  res.status(201).json({
    added, duplicates: transactions.length - added, skipped: skipped.length, checks,
    month: transactions.map(t => t.booked_date.slice(0, 7)).sort().pop(), months: months(), imports: imports(),
  });
});

module.exports = router;
