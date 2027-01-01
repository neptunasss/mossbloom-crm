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
const sheetWrite = require('../services/sheet-write');
const invoices = require('../services/invoice-search');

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

/** Spreadsheet row of each transaction; matched across all months, so no row is claimed twice. */
const matched = rows => statements.matchSheet(db.prepare('SELECT * FROM bank_transactions').all(), rows);
const written = () => db.prepare(`SELECT w.*, t.counterparty, t.amount_cents FROM bank_sheet_writes w
  JOIN bank_transactions t ON t.id = w.transaction_id ORDER BY w.created_at DESC`).all();

let lists = null;
async function categoriesFor(year, refresh) {
  if (refresh || lists?.year !== year || Date.now() - lists.at > 5 * 60 * 1000) lists = { year, at: Date.now(), data: await sheetWrite.categories(year) };
  return lists.data;
}

const months = () => db.prepare(`
  SELECT substr(booked_date, 1, 7) month, COUNT(*) count,
         SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END) total_in,
         SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END) total_out
  FROM bank_transactions GROUP BY 1 ORDER BY 1 DESC`).all();

const imports = () => db.prepare('SELECT * FROM bank_imports ORDER BY id DESC LIMIT 50').all()
  .map(i => ({ ...i, checks: JSON.parse(i.checks), skipped: JSON.parse(i.skipped) }));

router.get('/', (req, res) => res.json({ months: months(), imports: imports() }));

const documentsOf = transaction => db.prepare(`SELECT d.id, d.filename, d.source, d.number, m.confidence, m.reason, m.status FROM bank_matches m
  JOIN bank_documents d ON d.id = m.document_id WHERE m.transaction_id = ? AND m.status <> 'rejected' ORDER BY m.status, m.confidence`).all(transaction);
const search = () => ({ ...invoices.status(), sources: invoices.sources().map(s => ({ label: s.label, configured: s.configured })) });

router.get('/search', (req, res) => res.json(search()));

router.post('/month/:month/search', (req, res) => {
  if (!/^\d{4}-\d{2}$/.test(req.params.month)) return res.status(400).json({ error: 'Neteisingas mėnuo' });
  if (!invoices.sources().some(s => s.configured)) return res.status(400).json({ error: 'Nesukonfigūruota nė viena pašto dėžutė' });
  if (!invoices.start(req.params.month)) return res.status(409).json({ error: 'Paieška jau vyksta' });
  res.status(202).json(search());
});

router.get('/documents/:id', (req, res) => {
  const doc = db.prepare('SELECT * FROM bank_documents WHERE id = ?').get(Number(req.params.id));
  const file = doc && path.join(invoices.DIR, `${doc.sha256}${doc.ext}`);
  if (!file || !fs.existsSync(file)) return res.status(404).json({ error: 'Dokumentas nerastas' });
  res.set({ 'Content-Type': doc.ext === '.pdf' ? 'application/pdf' : doc.ext === '.png' ? 'image/png' : 'image/jpeg',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}` });
  res.sendFile(path.resolve(file));
});

router.post('/matches', (req, res) => {
  const { transaction_id, document_id, status } = req.body;
  if (!['confirmed', 'rejected'].includes(status)) return res.status(400).json({ error: 'Neteisinga būsena' });
  const done = db.prepare('UPDATE bank_matches SET status = ? WHERE transaction_id = ? AND document_id = ?').run(status, Number(transaction_id), Number(document_id));
  if (!done.changes) return res.status(404).json({ error: 'Nerasta' });
  res.json({ ok: true });
});

// a document added by hand for one transaction
router.post('/transactions/:id/document', (req, res, next) => upload.single('file')(req, res, err => (err ? res.status(400).json({ error: 'Failas per didelis' }) : next())), (req, res) => {
  const t = db.prepare('SELECT id FROM bank_transactions WHERE id = ?').get(Number(req.params.id));
  if (!t || !req.file) return res.status(400).json({ error: 'Failas nepasirinktas' });
  const filename = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const head = req.file.buffer.subarray(0, 4).toString('latin1');
  if (!(head === '%PDF' || head === '\x89PNG' || head.startsWith('\xff\xd8'))) return res.status(400).json({ error: 'Leidžiami tik PDF, PNG ir JPG' });
  const id = invoices.store(req.file.buffer, { source: 'įkelta', filename, mail_from: '', mail_subject: '', mail_date: '' }, '', { number: '', amounts: [] });
  db.prepare(`INSERT INTO bank_matches (transaction_id, document_id, reason, status) VALUES (?, ?, 'įkelta ranka', 'confirmed')
    ON CONFLICT (transaction_id, document_id) DO UPDATE SET status = 'confirmed'`).run(t.id, id);
  res.status(201).json({ ok: true });
});

router.get('/month/:month', async (req, res) => {
  if (!/^\d{4}-\d{2}$/.test(req.params.month)) return res.status(400).json({ error: 'Neteisingas mėnuo' });
  const transactions = db.prepare('SELECT * FROM bank_transactions WHERE substr(booked_date, 1, 7) = ? ORDER BY booked_date, id').all(req.params.month);
  transactions.forEach(t => { t.documents = documentsOf(t.id); });
  let rows = null, sheetError = null;
  try { rows = await sheetRows(req.query.refresh === '1'); }
  catch (err) { console.error('[bookkeeping] sheet:', err.message); sheetError = 'Nepavyko perskaityti Google lentelės'; }
  if (!rows) return res.json({ transactions, sheet: null, sheetError: sheetError || 'Google lentelė nesukonfigūruota' });

  const found = matched(rows);
  const claimed = new Set(found.values());
  const unmatched = [['Pajamos', rows.income], ['Išlaidos', rows.expenses]].flatMap(([direction, list]) => list
    .filter(r => r.date.startsWith(req.params.month) && !claimed.has(r))
    .map(r => ({ direction, date: r.date, cents: r.cents, type: r.type, note: r.note })));

  let categories = { income: [], expenses: [] };
  try { categories = await categoriesFor(req.params.month.slice(0, 4), req.query.refresh === '1'); }
  catch (err) { console.error('[bookkeeping] categories:', err.message); sheetError = 'Nepavyko perskaityti lentelės kategorijų'; }
  // past the latest entry of this month nothing can have been typed in by hand yet
  const entered = [...rows.income, ...rows.expenses].map(r => r.date).filter(d => d.startsWith(req.params.month)).sort().pop() || '';
  const history = written();
  res.json({
    transactions: transactions.map(t => {
      const row = found.get(t.id);
      if (row) return { ...t, sheet_row: { date: row.date, type: row.type, note: row.note, invoice: row.invoice } };
      const direction = t.amount_cents > 0 ? 'income' : 'expenses';
      const suggestion = sheetWrite.suggest(t, { written: history, rows: rows[direction], categories: categories[direction] });
      return { ...t, sheet_row: null, suggestion, include: !!suggestion.type && t.booked_date > entered && t.currency === 'EUR' };
    }),
    sheet: { unmatched, categories, entered },
    sheetError,
  });
});

let writing = false;

// adds the approved transactions to the spreadsheet
router.post('/sheet', async (req, res) => {
  const wanted = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 500) : [];
  if (!wanted.length) return res.status(400).json({ error: 'Nepažymėta nė viena operacija' });
  if (writing) return res.status(409).json({ error: 'Įrašymas jau vyksta' });
  writing = true;
  try {
    // the sheet as it is this very moment, so nothing typed in meanwhile is doubled
    const rows = await sheetRows(true);
    if (!rows) return res.status(400).json({ error: 'Google lentelė nesukonfigūruota' });
    const found = matched(rows);
    const entries = [], already = [];
    for (const w of wanted) {
      const t = db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(Number(w.id));
      if (!t || entries.some(e => e.id === t.id)) continue;
      if (found.has(t.id) || db.prepare('SELECT 1 FROM bank_sheet_writes WHERE transaction_id = ?').get(t.id)) { already.push(t.id); continue; }
      if (t.currency !== 'EUR') return res.status(400).json({ error: `${t.booked_date} ${t.counterparty}: suma ne eurais, įrašykite ranka` });
      const direction = t.amount_cents > 0 ? 'income' : 'expenses';
      const allowed = (await categoriesFor(t.booked_date.slice(0, 4)))[direction];
      if (!allowed.includes(w.type)) return res.status(400).json({ error: `${t.booked_date} ${t.counterparty}: pasirinkite kategoriją` });
      entries.push({ id: t.id, direction, date: t.booked_date, cents: Math.abs(t.amount_cents), type: w.type, note: String(w.note || '').trim().slice(0, 300) });
    }
    const done = entries.length ? await sheetWrite.append(entries) : [];
    const save = db.prepare('INSERT INTO bank_sheet_writes (transaction_id, tab, row_number, type, note, created_by) VALUES (?, ?, ?, ?, ?, ?)');
    db.transaction(() => done.forEach(d => {
      const e = entries.find(x => x.id === d.id);
      save.run(d.id, d.tab, d.row, e.type, e.note, req.user.id);
    }))();
    cache = null;
    res.json({ written: done.length, already: already.length });
  } catch (err) {
    console.error('[bookkeeping] write:', err.message);
    const denied = err.code === 403 || /permission/i.test(err.message);
    res.status(denied ? 403 : 500).json({ error: denied
      ? `Neturiu teisės rašyti į lentelę. Pasidalinkite ja su ${process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL} kaip redaktoriumi (Editor).`
      : err.message });
  } finally { writing = false; }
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
