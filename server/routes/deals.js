const express = require('express');
const router  = express.Router();
const requireAuth = require('../middleware/auth');
const db = require('../database');
const fx = require('../services/fx');
const deals = require('../services/deals');

router.use(requireAuth);

router.get('/', async (req, res) => {
  const rate = await fx.getDkkPerEur();
  res.json(deals.list((n, currency) => fx.toEur(n, currency, rate, deals.today())));
});

router.get('/:id', (req, res) => {
  const d = deals.detail(req.params.id);
  if (!d) return res.status(404).json({ error: 'Nerasta' });
  res.json(d);
});

const answer = (res, result, code = 200) => (result.error ? res.status(400).json({ error: result.error }) : res.status(code).json(result));

router.post('/', (req, res) => answer(res, deals.save(null, req.body || {}), 201));

router.patch('/:id', (req, res) => {
  if (!deals.row(req.params.id)) return res.status(404).json({ error: 'Nerasta' });
  answer(res, deals.save(Number(req.params.id), req.body || {}));
});

router.post('/:id/note', (req, res) => {
  const body = String(req.body?.text || '').trim().slice(0, 2000);
  if (!deals.row(req.params.id) || !body) return res.status(400).json({ error: 'Įrašykite pastabą' });
  deals.event(Number(req.params.id), 'note', body);
  res.status(201).json({ success: true });
});

router.post('/:id/production', (req, res) => answer(res, deals.toProduction(req.params.id)));

// Delete deal
router.delete('/:id', (req, res) => {
  const id = parseInt(req.params.id);
  if (!deals.row(id)) return res.status(404).json({ error: 'Nerasta' });
  // Also delete any attached files
  const files = db.prepare('SELECT filename FROM order_files WHERE deal_id = ?').all(id);
  const path = require('path');
  const fs   = require('fs');
  const dataDir = process.env.DATA_DIR || path.join(__dirname, '../../data');
  const dir  = path.join(dataDir, 'uploads');
  for (const f of files) {
    const fp = path.join(dir, f.filename);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  }
  db.transaction(() => {
    db.prepare('DELETE FROM order_files WHERE deal_id = ?').run(id);
    db.prepare("UPDATE production_queue SET stage = 'atsaukta' WHERE store_id = 'b2b' AND order_id = ?").run(`deal-${id}`);
    db.prepare("UPDATE todos SET status = 'completed', completed_at = datetime('now') WHERE deal_id = ? AND category = 'B2B sekimas' AND status = 'pending'").run(id);
    db.prepare('DELETE FROM deal_events WHERE deal_id = ?').run(id);
    db.prepare('UPDATE quotes SET deal_id = NULL WHERE deal_id = ?').run(id);
    db.prepare('DELETE FROM custom_deals WHERE id = ?').run(id);
  })();
  res.json({ success: true });
});

module.exports = router;
