'use strict';

const db = require('../database');

// A password change bumps session_version, which signs every other session out
module.exports = function requireAuth(req, res, next) {
  const s = req.session;
  if (s && s.userId) {
    const user = db.prepare('SELECT session_version FROM users WHERE id = ?').get(s.userId);
    if (user && user.session_version === (s.version ?? 1)) return next();
  }
  res.status(401).json({ error: 'Prisijunkite iš naujo' });
};
