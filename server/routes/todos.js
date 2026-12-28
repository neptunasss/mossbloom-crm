'use strict';

const express = require('express');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const db = require('../database');

const { today } = require('../services/accounting-stats');
const STORES = require('../../public/js/stores');

const FIELDS = ['title', 'description', 'priority', 'due_date', 'status', 'category', 'store_id', 'customer_email', 'order_ref', 'deal_id', 'thread_id', 'remind', 'assignee', 'repeat', 'remind_days'];
const addDays = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);

const REPEATS = ['daily', 'weekly', 'monthly'];

/** The date after `date`; monthly keeps the day, or the month's last one. */
function following(date, repeat) {
  if (repeat !== 'monthly') return addDays(date, repeat === 'weekly' ? 7 : 1);
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Finishing a repeating task opens the next one, once. */
const repeatTask = db.transaction(id => {
  const t = db.prepare('SELECT * FROM todos WHERE id = ?').get(id);
  if (!t.repeat || t.next_id) return;
  const now = today();
  let due = following(t.due_date || now, t.repeat);
  while (due < now) due = following(due, t.repeat);
  const keep = FIELDS.filter(f => !['status', 'due_date'].includes(f));
  const next = db.prepare(`INSERT INTO todos (${keep.join(', ')}, status, due_date) VALUES (${keep.map(() => '?').join(', ')}, 'pending', ?)`)
    .run(...keep.map(f => t[f]), due).lastInsertRowid;
  db.prepare('UPDATE todos SET next_id = ? WHERE id = ?').run(next, id);
});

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
    if (f === 'repeat' && v && !REPEATS.includes(v)) throw new Error('Netinkamas pasikartojimas');
    if (f === 'remind_days') { out[f] = Math.min(30, Math.max(0, Math.round(Number(v)) || 0)); continue; }
    if (f === 'deal_id' || f === 'thread_id') v = Number(v) || null;
    out[f] = v === '' ? null : v;
  }
  return out;
}

// GET /api/todos?status=all|active|completed|overdue|upcoming&priority=&store_id=&sort=
router.get('/', requireAuth, (req, res) => {
  const { status, priority, store_id, assignee, sort } = req.query;
  const now = today();
  let q = 'SELECT * FROM todos WHERE 1=1';
  const params = [];

  if (status === 'active') q += " AND status = 'pending'";
  if (status === 'completed') q += " AND status = 'completed'";
  if (status === 'overdue') { q += " AND status = 'pending' AND due_date < ?"; params.push(now); }
  if (status === 'upcoming') { q += " AND status = 'pending' AND due_date BETWEEN ? AND ?"; params.push(now, addDays(now, 7)); }
  if (priority && priority !== 'all') { q += ' AND priority = ?'; params.push(priority); }
  if (store_id) { q += ' AND store_id = ?'; params.push(store_id); }
  if (assignee) { q += ' AND assignee = ?'; params.push(assignee); }

  const orderMap = { due_date: 'due_date IS NULL, due_date ASC, created_at ASC', priority: "CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END", created: 'created_at DESC' };
  q += ' ORDER BY ' + (orderMap[sort] || 'created_at DESC');

  const count = (where, ...args) => db.prepare(`SELECT COUNT(*) AS c FROM todos WHERE ${where}`).get(...args).c;
  res.json({
    assignees: db.prepare("SELECT DISTINCT assignee FROM todos WHERE assignee IS NOT NULL ORDER BY assignee").all().map(r => r.assignee),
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
  if (updates.status === 'completed' && todo.status !== 'completed') repeatTask(id);
  res.json({ ok: true });
});

// DELETE /api/todos/:id
router.delete('/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM todos WHERE id=?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

router.following = following;
router.repeatTask = repeatTask;
module.exports = router;
