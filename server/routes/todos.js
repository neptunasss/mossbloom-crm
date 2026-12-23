'use strict';

const express = require('express');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const db = require('../database');

const { today } = require('../services/accounting-stats');
const STORES = require('../../public/js/stores');

const FIELDS = ['title', 'description', 'priority', 'due_date', 'status', 'category', 'store_id', 'customer_email', 'order_ref', 'deal_id', 'thread_id', 'remind'];
const addDays = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);

/** Trim and validate the fields present in a request body. */
function clean(body) {
  const out = {};
  for (const f of FIELDS) {
    if (body[f] === undefined) continue;
    let v = typeof body[f] === 'string' ? body[f].trim() : body[f];
    if (f === 'title' && !v) throw new Error('Pavadinimas būtinas');
    if (f === 'priority' && !['high', 'medium', 'low'].includes(v)) v = 'medium';
    if (f === 'status' && !['pending', 'completed'].includes(v)) throw new Error('Netinkamas statusas');
    if (f === 'due_date' && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('Netinkama data');
    if (f === 'store_id' && v && v !== 'b2b' && !STORES.some(s => s.id === v)) throw new Error('Nežinoma parduotuvė');
    if (f === 'remind') v = v && v !== '0' ? 1 : 0;
    if (f === 'deal_id' || f === 'thread_id') v = Number(v) || null;
    out[f] = v === '' ? null : v;
  }
  return out;
}

// GET /api/todos?status=all|active|completed|overdue|upcoming&priority=&store_id=&sort=
router.get('/', requireAuth, (req, res) => {
  const { status, priority, store_id, sort } = req.query;
  const now = today();
  let q = 'SELECT * FROM todos WHERE 1=1';
  const params = [];

  if (status === 'active') q += " AND status = 'pending'";
  if (status === 'completed') q += " AND status = 'completed'";
  if (status === 'overdue') { q += " AND status = 'pending' AND due_date < ?"; params.push(now); }
  if (status === 'upcoming') { q += " AND status = 'pending' AND due_date BETWEEN ? AND ?"; params.push(now, addDays(now, 7)); }
  if (priority && priority !== 'all') { q += ' AND priority = ?'; params.push(priority); }
  if (store_id) { q += ' AND store_id = ?'; params.push(store_id); }

  const orderMap = { due_date: 'due_date IS NULL, due_date ASC, created_at ASC', priority: "CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END", created: 'created_at DESC' };
  q += ' ORDER BY ' + (orderMap[sort] || 'created_at DESC');

  const count = (where, ...args) => db.prepare(`SELECT COUNT(*) AS c FROM todos WHERE ${where}`).get(...args).c;
  res.json({
    todos: db.prepare(q).all(...params),
    stats: {
      active: count("status = 'pending'"),
      overdue: count("status = 'pending' AND due_date < ?", now),
      completed_week: count("status = 'completed' AND completed_at >= ?", addDays(now, -7)),
      high_priority: count("status = 'pending' AND priority = 'high'"),
    },
  });
});

// POST /api/todos
router.post('/', requireAuth, (req, res) => {
  let data;
  try { data = clean({ ...req.body, title: req.body.title || '', status: 'pending' }); }
  catch (err) { return res.status(400).json({ error: err.message }); }
  const cols = Object.keys(data);
  const result = db.prepare(`INSERT INTO todos (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...Object.values(data));
  res.status(201).json({ id: result.lastInsertRowid });
});

// PATCH /api/todos/:id
router.patch('/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id);
  const todo = db.prepare('SELECT * FROM todos WHERE id=?').get(id);
  if (!todo) return res.status(404).json({ error: 'not found' });

  let updates;
  try { updates = clean(req.body); } catch (err) { return res.status(400).json({ error: err.message }); }

  if (updates.status === 'completed' && todo.status !== 'completed') updates.completed_at = new Date().toISOString();
  else if (updates.status === 'pending') updates.completed_at = null;
  // a new due date gets its own reminders
  if (updates.due_date !== undefined && updates.due_date !== todo.due_date) {
    updates.reminded_at = null;
    updates.overdue_reminded_at = null;
  }
  if (!Object.keys(updates).length) return res.json({ ok: true });

  const setClauses = Object.keys(updates).map(k => `${k}=?`).join(', ');
  db.prepare(`UPDATE todos SET ${setClauses} WHERE id=?`).run(...Object.values(updates), id);
  res.json({ ok: true });
});

// DELETE /api/todos/:id
router.delete('/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM todos WHERE id=?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

module.exports = router;
