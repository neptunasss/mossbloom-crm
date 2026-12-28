'use strict';

// Staff accounts; only the owner reaches these (services/permissions.js).
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../database');
const requireAuth = require('../middleware/auth');
const { ROLES } = require('../services/permissions');

router.use(requireAuth);

const list = () => db.prepare('SELECT id, username, name, role, active FROM users ORDER BY active DESC, id').all();
const owners = () => db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'owner' AND active = 1").get().c;
const weak = p => typeof p !== 'string' || p.length < 10 || p === 'mossbloom2024';
const fail = (res, error) => res.status(400).json({ error });

router.get('/', (req, res) => res.json({ users: list(), roles: ROLES, me: req.user.id }));

router.post('/', (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const { password, role } = req.body;
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) return fail(res, 'Vartotojo vardas: 3–40 simbolių (raidės, skaičiai, . _ -)');
  if (!ROLES[role]) return fail(res, 'Pasirinkite rolę');
  if (weak(password)) return fail(res, 'Slaptažodis: bent 10 simbolių');
  if (db.prepare('SELECT 1 FROM users WHERE lower(username) = ?').get(username)) return fail(res, 'Toks vartotojas jau yra');
  db.prepare('INSERT INTO users (username, password_hash, name, role) VALUES (?, ?, ?, ?)')
    .run(username, bcrypt.hashSync(password, 12), String(req.body.name || '').trim().slice(0, 100), role);
  res.status(201).json({ users: list() });
});

router.patch('/:id', (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!user) return res.status(404).json({ error: 'Nerasta' });
  const { role, active, password, name } = req.body;
  if (role !== undefined && !ROLES[role]) return fail(res, 'Netinkama rolė');
  if (password !== undefined && weak(password)) return fail(res, 'Slaptažodis: bent 10 simbolių');
  if (password !== undefined && user.id === req.user.id) return fail(res, 'Savo slaptažodį keiskite per „Keisti slaptažodį“');
  const next = {
    role: role ?? user.role,
    active: active === undefined ? user.active : active ? 1 : 0,
    name: name === undefined ? user.name : String(name).trim().slice(0, 100),
  };
  const losesOwner = user.role === 'owner' && user.active && (next.role !== 'owner' || !next.active);
  if (losesOwner && (user.id === req.user.id || owners() < 2)) return fail(res, 'Turi likti bent vienas savininkas, o savęs pažeminti negalima');
  db.prepare('UPDATE users SET role = ?, active = ?, name = ? WHERE id = ?').run(next.role, next.active, next.name, user.id);
  // a new password or a disabled account ends that person's sessions
  if (password !== undefined || !next.active) {
    db.prepare('UPDATE users SET session_version = session_version + 1 WHERE id = ?').run(user.id);
    if (password !== undefined) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 12), user.id);
  }
  res.json({ users: list() });
});

module.exports = router;
