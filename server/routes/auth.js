'use strict';

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../database');
const requireAuth = require('../middleware/auth');
const { ROLES, views } = require('../services/permissions');

// the old built-in password is public in the source history
const isWeak = password => password === 'mossbloom2024' || password.length < 10;

// 8 wrong passwords per address and name, then a 15 minute pause
const failures = new Map();
const WINDOW = 15 * 60 * 1000;
const recent = key => (failures.get(key) || []).filter(t => Date.now() - t < WINDOW);

router.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'Įveskite vartotojo vardą ir slaptažodį' });
  }
  const key = `${req.ip}|${username.toLowerCase()}`;
  if (recent(key).length >= 8) return res.status(429).json({ error: 'Per daug bandymų. Pabandykite po 15 minučių.' });

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !user.active || !bcrypt.compareSync(password, user.password_hash)) {
    failures.set(key, [...recent(key), Date.now()]);
    return res.status(401).json({ error: 'Neteisingas vartotojo vardas arba slaptažodis' });
  }
  failures.delete(key);

  // a fresh session id, so an id planted before login is worthless
  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: 'Prisijungti nepavyko' });
    Object.assign(req.session, { userId: user.id, username: user.username, version: user.session_version, weak: isWeak(password) });
    res.json({ success: true, username: user.username });
  });
});

router.post('/password', requireAuth, (req, res) => {
  const { current, next } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);
  if (typeof current !== 'string' || !bcrypt.compareSync(current, user.password_hash)) {
    return res.status(400).json({ error: 'Dabartinis slaptažodis neteisingas' });
  }
  if (typeof next !== 'string' || isWeak(next) || next === current) {
    return res.status(400).json({ error: 'Naujas slaptažodis: bent 10 simbolių ir kitoks nei dabartinis' });
  }
  const version = user.session_version + 1;
  db.prepare('UPDATE users SET password_hash = ?, session_version = ? WHERE id = ?').run(bcrypt.hashSync(next, 12), version, user.id);
  Object.assign(req.session, { version, weak: false });
  res.json({ success: true });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.json({ success: true }));
});

router.get('/status', (req, res) => {
  const s = req.session;
  const user = s?.userId && db.prepare('SELECT session_version, role, active FROM users WHERE id = ?').get(s.userId);
  if (user && user.active && user.session_version === (s.version ?? 1)) {
    return res.json({ authenticated: true, username: s.username, weakPassword: !!s.weak, role: user.role, roleName: ROLES[user.role], views: views(user.role) });
  }
  res.json({ authenticated: false });
});

module.exports = router;
