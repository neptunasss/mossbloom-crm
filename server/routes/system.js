'use strict';

const express = require('express');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const jobs = require('../services/jobs');
const db = require('../database');

// Health of the background jobs and records that need a person's attention
router.get('/status', requireAuth, (req, res) => {
  res.json({
    jobs: jobs.status(),
    b2bNeedsReview: db.prepare("SELECT id, order_date, amount, status, customer_name FROM b2b_orders WHERE status IN ('removed','unverified') ORDER BY order_date DESC").all(),
  });
});

module.exports = router;
