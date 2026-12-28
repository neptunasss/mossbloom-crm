'use strict';

const express = require('express');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const monitor = require('../services/monitor');

router.use(requireAuth);
router.get('/', (req, res) => res.json({ stores: monitor.overview() }));
router.post('/check', async (req, res) => {
  await monitor.checkSites();
  res.json({ stores: monitor.overview() });
});

module.exports = router;
