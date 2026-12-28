'use strict';

const db = require('../database');
const permissions = require('../services/permissions');

// A password change bumps session_version, which signs every other session out.
// The role is read on every request, so changes apply at once.
module.exports = function requireAuth(req, res, next) {
  const s = req.session;
  if (s && s.userId) {
    const user = db.prepare('SELECT session_version, role, active FROM users WHERE id = ?').get(s.userId);
    if (user && user.active && user.session_version === (s.version ?? 1)) {
      if (!permissions.allowed(user.role, req.method, `${req.baseUrl}${req.path}`)) {
        return res.status(403).json({ error: 'Šiam veiksmui neturite teisių' });
      }
      req.user = { id: s.userId, role: user.role };
      return next();
    }
  }
  res.status(401).json({ error: 'Prisijunkite iš naujo' });
};
