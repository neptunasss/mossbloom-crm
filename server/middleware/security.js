'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** SESSION_SECRET from the environment, or a random one kept on the data volume. */
function sessionSecret(dataDir) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const file = path.join(dataDir, '.session-secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

/** Response headers, and no state change on behalf of another website. */
function guard(req, res, next) {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'same-origin' });
  const origin = req.get('origin');
  // /u is the one-click unsubscribe that mail providers post to
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && !req.path.startsWith('/u/')) {
    let host = null;
    try { host = new URL(origin).host; } catch {}
    if (host !== req.get('host')) return res.status(403).json({ error: 'Užklausa iš kitos svetainės atmesta' });
  }
  next();
}

module.exports = { sessionSecret, guard };
