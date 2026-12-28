const express = require('express');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const { views } = require('../services/permissions');
const db = require('../database');
const dashboard = require('../services/dashboard');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PREF_KEYS = ['period', 'from', 'to', 'store', 'hidden', 'order', 'collapsed', 'targets', 'basis', 'sidebar', 'tab'];

// GET /api/dashboard?period=&from=&to=&store=
router.get('/', requireAuth, async (req, res) => {
  const { from, to } = req.query;
  if ((from && !DATE.test(from)) || (to && !DATE.test(to)) || (from && to && from > to)) {
    return res.status(400).json({ error: 'Neteisingas laikotarpis' });
  }
  if (from && to && Date.parse(to) - Date.parse(from) > 3660 * 86400000) {
    return res.status(400).json({ error: 'Laikotarpis per ilgas' });
  }
  try {
    const data = await dashboard.build(db, req.query);
    const seen = views(req.user.role);
    // only what this person can open
    if (seen) data.actions = data.actions.filter(a => seen.includes(a.all.view));
    res.json(data);
  } catch (err) {
    console.error('[dashboard]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/prefs', requireAuth, (req, res) => res.json(dashboard.prefs(db)));

router.put('/prefs', requireAuth, (req, res) => {
  const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => PREF_KEYS.includes(k)));
  res.json(dashboard.savePrefs(db, patch));
});

module.exports = router;
