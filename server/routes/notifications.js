'use strict';

const express = require('express');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const notifications = require('../services/notifications');
const telegram = require('../services/telegram');

router.use(requireAuth);

router.get('/', (req, res) => res.json({
  configured: telegram.configured,
  events: Object.entries(notifications.EVENTS).map(([id, e]) => ({ id, label: e.label })),
  prefs: notifications.prefs(),
  history: notifications.history(),
}));

router.put('/prefs', (req, res) => res.json({ prefs: notifications.savePrefs(req.body || {}) }));

router.post('/:id/retry', async (req, res) => {
  if (!notifications.retry(Number(req.params.id))) return res.status(404).json({ error: 'Pranešimas nerastas' });
  await notifications.flush();
  res.json({ ok: true });
});

module.exports = router;
