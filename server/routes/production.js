'use strict';

const express  = require('express');
const router   = express.Router();
const requireAuth = require('../middleware/auth');
const db       = require('../database');
const {
  populateFromCache,
  markCompletedAsPristatyta,
  cleanupStaleGauta,
  fixBlankCountries,
} = require('../services/production-queue');

const view = require('../services/production-view');
const stores = require('../../public/js/stores');

const { STAGES } = view;
const TEXT_FIELDS = ['notes', 'product_name', 'product_size', 'customer_name', 'frame_color', 'moss_type',
  'requirements', 'assignee', 'materials', 'packaging', 'carrier', 'tracking'];
const isDate = v => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v);

// The editable part of a card, checked; returns { error } or { fields }
function read(body) {
  const fields = {};
  for (const key of TEXT_FIELDS) if (body[key] !== undefined) fields[key] = String(body[key] ?? '').trim().slice(0, 4000);
  if (fields.product_name === '') return { error: 'Įrašykite produkto pavadinimą' };
  if (body.due_date !== undefined) {
    if (!isDate(body.due_date)) return { error: 'Netinkama termino data' };
    fields.due_date = body.due_date;
  }
  if (body.quantity !== undefined) {
    const n = Number(body.quantity);
    if (!Number.isInteger(n) || n < 1 || n > 999) return { error: 'Kiekis turi būti sveikas skaičius nuo 1' };
    fields.quantity = n;
  }
  if (body.checklist !== undefined) {
    if (!Array.isArray(body.checklist)) return { error: 'Netinkamas kontrolinis sąrašas' };
    fields.checklist = JSON.stringify(body.checklist.slice(0, 40)
      .map(i => ({ text: String(i?.text || '').trim().slice(0, 200), done: !!i?.done })).filter(i => i.text));
  }
  if (body.stage !== undefined) {
    if (!STAGES.includes(body.stage)) return { error: 'Netinkamas etapas' };
    fields.stage = body.stage;
  }
  return { fields };
}

router.get('/', requireAuth, (req, res) => {
  const period = [7, 30, 90, 365].includes(Number(req.query.period)) ? Number(req.query.period) : 30;
  res.json(view.list({ period }));
});

router.put('/prefs', requireAuth, (req, res) => {
  const days = view.saveArchiveDays(req.body?.archive_days);
  if (!days) return res.status(400).json({ error: 'Nurodykite nuo 1 iki 365 dienų' });
  res.json({ archive_days: days });
});

router.patch('/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT id, stage FROM production_queue WHERE id = ?').get(parseInt(req.params.id, 10) || 0);
  if (!row) return res.status(404).json({ error: 'Kortelė nerasta' });
  const { fields, error } = read(req.body || {});
  if (error) return res.status(400).json({ error });
  if (!Object.keys(fields).length) return res.status(400).json({ error: 'Nėra ką išsaugoti' });

  const sets = Object.keys(fields).map(k => `${k} = @${k}`);
  if (fields.stage && fields.stage !== row.stage) {
    sets.push("stage_changed_at = datetime('now')");
    // moving a card to delivered by hand records when that happened
    sets.push(fields.stage === 'pristatyta' ? "delivered_at = COALESCE(delivered_at, datetime('now'))" : 'delivered_at = NULL');
  }
  sets.push("updated_at = datetime('now')");
  db.prepare(`UPDATE production_queue SET ${sets.join(', ')} WHERE id = @id`).run({ ...fields, id: row.id });
  res.json({ ok: true });
});

// A job that did not come from a web shop: a custom or business order
router.post('/', requireAuth, (req, res) => {
  const { fields, error } = read({ ...req.body, product_name: req.body?.product_name || '' });
  if (error) return res.status(400).json({ error });
  const store = req.body?.store_id === 'b2b' ? 'b2b' : stores.find(s => s.id === req.body?.store_id)?.id || 'b2b';
  const country = stores.find(s => s.id === store)?.label || 'LT';
  const data = { stage: 'gauta', ...fields, order_id: '', store_id: store,
    order_number: String(req.body?.order_number || '').trim().slice(0, 60),
    country, country_flag: store === 'b2b' ? 'B2B' : country };
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO production_queue (${keys.join(', ')}) VALUES (${keys.map(k => `@${k}`).join(', ')})`).run(data);
  res.status(201).json({ ok: true, id: info.lastInsertRowid });
});

// Only hand-made cards can be removed; a shop order's card belongs to the order
router.delete('/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT id, order_id FROM production_queue WHERE id = ?').get(parseInt(req.params.id, 10) || 0);
  if (!row) return res.status(404).json({ error: 'Kortelė nerasta' });
  if (row.order_id) return res.status(403).json({ error: 'Užsakymo kortelės ištrinti negalima' });
  db.prepare('DELETE FROM production_queue WHERE id = ?').run(row.id);
  res.json({ ok: true });
});

// POST /api/production/populate — backfill from orders_cache
router.post('/populate', requireAuth, (req, res) => {
  fixBlankCountries();
  cleanupStaleGauta();
  markCompletedAsPristatyta();
  const added = populateFromCache();
  res.json({ ok: true, added });
});

module.exports = { router };
