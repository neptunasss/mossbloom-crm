'use strict';

const express = require('express');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const quotes = require('../services/quotes');

router.use(requireAuth);

const found = (req, res) => {
  const q = quotes.get(req.params.id);
  if (!q) res.status(404).json({ error: 'Pasiūlymas nerastas' });
  return q;
};

router.get('/', (req, res) => res.json({ quotes: quotes.list(), settings: quotes.settings() }));
router.put('/settings', (req, res) => res.json({ settings: quotes.saveSettings(req.body) }));

router.post('/', (req, res) => {
  const { quote, error } = quotes.read(req.body);
  if (error) return res.status(400).json({ error });
  const id = quotes.create(quote);
  if (req.body.deal_id) quotes.link(id, req.body.deal_id);
  res.status(201).json({ quote: quotes.get(id) });
});

router.get('/:id', (req, res) => {
  const q = found(req, res);
  if (q) res.json({ quote: q, versions: quotes.versions(q.id) });
});

router.put('/:id', (req, res) => {
  const q = found(req, res);
  if (!q) return;
  const { quote, error } = quotes.read(req.body);
  if (error) return res.status(400).json({ error });
  quotes.update(q.id, quote);
  res.json({ quote: quotes.get(q.id) });
});

router.patch('/:id/status', (req, res) => {
  const q = found(req, res);
  if (!q) return;
  if (!quotes.setStatus(q.id, req.body?.status)) return res.status(400).json({ error: 'Netinkama būsena' });
  res.json({ quote: quotes.get(q.id) });
});

router.post('/:id/deal', (req, res) => {
  const q = found(req, res);
  if (q) res.json({ deal_id: quotes.toDeal(q.id) });
});

router.get('/:id/print', (req, res) => {
  const q = req.query.v ? quotes.version(req.params.id, req.query.v) : quotes.get(req.params.id);
  if (!q) return res.status(404).send('Nerasta');
  res.type('html').send(quotes.html(q));
});

module.exports = router;
