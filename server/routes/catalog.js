'use strict';

const express = require('express');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const db = require('../database');
const catalog = require('../services/catalog');
const jobs = require('../services/jobs');
const fx = require('../services/fx');

router.use(requireAuth);

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const product = id => db.prepare('SELECT * FROM catalog_products WHERE id = ?').get(parseInt(id, 10) || 0);

router.get('/', async (req, res) => res.json(catalog.list({ dkkRate: await fx.getDkkPerEur() })));

router.post('/sync', async (req, res) => {
  res.json({ results: await jobs.run('catalog-sync', () => catalog.sync(), { retries: 0 }) });
});

router.patch('/:id', (req, res) => {
  const p = product(req.params.id);
  if (!p) return res.status(404).json({ error: 'Produktas nerastas' });
  const name = text(req.body?.name ?? p.name, 200);
  if (!name) return res.status(400).json({ error: 'Įrašykite pavadinimą' });
  db.prepare('UPDATE catalog_products SET name = ?, sku = ?, notes = ? WHERE id = ?')
    .run(name, text(req.body?.sku ?? p.sku, 60), text(req.body?.notes ?? p.notes, 4000), p.id);
  res.json({ ok: true });
});

// A cost change is a new version; earlier ones stay as the record of what was true then
router.post('/:id/costs', (req, res) => {
  const p = product(req.params.id);
  if (!p) return res.status(404).json({ error: 'Produktas nerastas' });
  const costs = ['frame_cost', 'moss_cost', 'extras_cost'].map(k => Number(req.body?.[k] || 0));
  if (costs.some(n => !Number.isFinite(n) || n < 0 || n > 100000)) return res.status(400).json({ error: 'Savikaina turi būti teigiamas skaičius' });
  db.prepare('INSERT INTO cost_versions (product_id, frame_cost, moss_cost, extras_cost, consumption, note) VALUES (?, ?, ?, ?, ?, ?)')
    .run(p.id, ...costs, text(req.body?.consumption, 1000), text(req.body?.note, 500));
  res.status(201).json({ ok: true });
});

// Put a shop listing under another product; the choice survives later syncs
router.patch('/listings/:store/:wc/:variation', (req, res) => {
  const target = product(req.body?.product_id);
  if (!target) return res.status(404).json({ error: 'Produktas nerastas' });
  const info = db.prepare('UPDATE catalog_listings SET product_id = ?, manual = 1 WHERE store_id = ? AND wc_id = ? AND variation_id = ?')
    .run(target.id, req.params.store, Number(req.params.wc), Number(req.params.variation));
  if (!info.changes) return res.status(404).json({ error: 'Įrašas nerastas' });
  res.json({ ok: true });
});

module.exports = router;
