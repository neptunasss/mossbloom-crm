'use strict';

const express = require('express');
const router  = express.Router();
const requireAuth = require('../middleware/auth');
const db = require('../database');
const fx = require('../services/fx');

const clients = require('../services/clients');

const converter = async () => {
  const rate = await fx.getDkkPerEur().catch(() => 7.46);
  const day = new Date().toISOString().slice(0, 10);
  return (n, currency) => fx.toEur(n, currency || 'EUR', rate, day);
};

router.get('/', requireAuth, async (req, res) => res.json(clients.list(req.query, await converter())));

router.get('/duplicates', requireAuth, (req, res) => res.json({ pairs: clients.duplicates() }));

router.get('/profile', requireAuth, async (req, res) => {
  const found = clients.profile(req.query, await converter());
  if (!found) return res.status(404).json({ error: 'Klientas nerastas' });
  res.json(found);
});

router.post('/merge', requireAuth, (req, res) => {
  const result = clients.merge(req.body.keep, req.body.remove);
  res.status(result.error ? 400 : 200).json(result);
});

router.post('/not-duplicates', requireAuth, (req, res) => {
  const a = Number(req.body.a), b = Number(req.body.b);
  if (!a || !b) return res.status(400).json({ error: 'Trūksta klientų' });
  clients.dismiss(a, b);
  res.json({ ok: true });
});

// POST /api/clients
router.post('/', requireAuth, (req, res) => {
  const { type, name, company, email, phone, address, country, company_code, vat_code, notes } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  try {
    const result = db.prepare(`
      INSERT INTO clients (type,name,company,email,phone,address,country,company_code,vat_code,notes,source)
      VALUES (?,?,?,?,?,?,?,?,?,?,'manual')
    `).run(type||'b2c', name, company||'', email||null, phone||'', address||'', country||'', company_code||'', vat_code||'', notes||'');
    res.status(201).json({ id: result.lastInsertRowid });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// PATCH /api/clients/:id
router.patch('/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id);
  const { name, company, email, phone, address, country, company_code, vat_code, notes, type } = req.body;
  try {
    db.prepare(`
      UPDATE clients SET
        name=?, company=?, email=?, phone=?, address=?, country=?,
        company_code=?, vat_code=?, notes=?, type=?
      WHERE id=?
    `).run(name||'', company||'', email||null, phone||'', address||'', country||'',
           company_code||'', vat_code||'', notes||'', type||'b2c', id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// DELETE /api/clients/:id
router.delete('/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM clients WHERE id = ?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

module.exports = router;
