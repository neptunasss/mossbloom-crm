'use strict';

// The events nothing else announces: overdue production, sustained failures and
// the daily and weekly summaries.
const axios = require('axios');
const db = require('../database');
const notifications = require('./notifications');
const STORES = require('../../public/js/stores');
const fx = require('./fx');
const ledger = require('./ledger');

const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const addDays = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
const eur = v => `${Math.round(v).toLocaleString('lt-LT')} €`;
const UNFINISHED = "stage NOT IN ('issista', 'pristatyta', 'atsaukta')";

function overdue(today) {
  const rows = db.prepare(`SELECT store_id, order_id, order_number, due_date, COUNT(*) AS lines FROM production_queue
    WHERE ${UNFINISHED} AND due_date != '' AND due_date < ? AND due_date >= ? GROUP BY store_id, order_id, due_date`)
    // older ones are history the user already knows about; they stay in the daily summary
    .all(today, addDays(today, -7));
  for (const r of rows) {
    const store = STORES.find(s => s.id === r.store_id);
    notifications.enqueue('overdue', `overdue:${r.store_id}:${r.order_id}:${r.due_date}`, [
      '⚠️ <b>Praleistas gamybos terminas</b>',
      `${esc(store?.name || r.store_id || 'B2B')} ${esc(r.order_number)} · terminas ${r.due_date}`,
      notifications.link('view=production'),
    ].filter(Boolean).join('\n'), { storeId: store?.id });
  }
}

const siteFailures = new Map();

/** A problem is reported once it lasts, and once per day while it does. */
async function failures(today, { checkSites = true } = {}) {
  const report = (key, title, detail, storeId) => notifications.enqueue('failure', `failure:${key}:${today}`,
    [`🔴 <b>${esc(title)}</b>`, esc(String(detail || '').slice(0, 300)), notifications.link('view=notifications')].filter(Boolean).join('\n'), { storeId });

  for (const store of STORES) {
    const last = db.prepare('SELECT status, error_message FROM sync_log WHERE store_id = ? ORDER BY id DESC LIMIT 3').all(store.id);
    if (last.length === 3 && last.every(r => r.status === 'error')) {
      report(`sync:${store.id}`, `${store.name}: nepavyksta gauti užsakymų`, last[0].error_message, store.id);
    }
    const box = db.prepare("SELECT last_error FROM inbox_mailboxes WHERE store_id = ? AND last_error IS NOT NULL AND (last_sync_at IS NULL OR last_sync_at < datetime('now', '-30 minutes'))").get(store.id);
    if (box) report(`mail:${store.id}`, `${store.name}: nesinchronizuojamas paštas`, box.last_error, store.id);

    const url = process.env[`${store.env}_URL`];
    if (!checkSites || !url) continue;
    try {
      await axios.get(url, { timeout: 20000, validateStatus: s => s < 500 });
      siteFailures.delete(store.id);
    } catch (err) {
      const count = (siteFailures.get(store.id) || 0) + 1;
      siteFailures.set(store.id, count);
      if (count >= 3) report(`site:${store.id}`, `${store.name}: svetainė nepasiekiama`, err.message, store.id);
    }
  }
}

/** Paid sales excluding VAT between two dates, from the same ledger as the accounting page. */
function sales(from, to) {
  const rows = ledger.getRows(db, fx.currentRate(), from, to).filter(r => r.type === 'income' && r.paid && !r.duplicate && !r.unconverted);
  return { count: rows.length, net: rows.reduce((s, r) => s + r.netEUR, 0) };
}

function openItems(today) {
  const one = (sql, ...args) => db.prepare(sql).get(...args).c;
  return [
    ['Laiškai, laukiantys atsakymo', one(`SELECT COUNT(*) c FROM inbox_threads t WHERE t.category IN ('customer','b2b','custom') AND t.resolved_at IS NULL
      AND (SELECT direction || answered FROM inbox_messages m WHERE m.thread_id = t.thread_id AND m.folder IN ('inbox','inbox2','sent') ORDER BY date DESC LIMIT 1) = 'in0'
      AND (SELECT MAX(date) FROM inbox_messages m WHERE m.thread_id = t.thread_id) >= ?`, addDays(today, -14))],
    ['Vėluojančios gamybos kortelės', one(`SELECT COUNT(*) c FROM production_queue WHERE ${UNFINISHED} AND due_date != '' AND due_date < ?`, today)],
    ['Nepradėtos gamybos kortelės', one("SELECT COUNT(*) c FROM production_queue WHERE stage IN ('gauta', 'laukia')")],
    ['Vėluojančios užduotys', one("SELECT COUNT(*) c FROM todos WHERE status = 'pending' AND due_date < ?", today)],
  ].filter(([, n]) => n > 0).map(([label, n]) => `• ${label}: <b>${n}</b>`);
}

/** Events the user chose to read in the summary; each is listed once. */
function digestLines() {
  const rows = db.prepare("SELECT event, COUNT(*) AS n FROM notifications WHERE status = 'digest' GROUP BY event").all();
  db.prepare("UPDATE notifications SET status = 'summarised' WHERE status = 'digest'").run();
  return rows.map(r => `• ${notifications.EVENTS[r.event]?.label || r.event}: <b>${r.n}</b>`);
}

function summaries(now = new Date()) {
  const p = notifications.prefs();
  const { date, time, weekday } = notifications.vilnius(now);
  const exists = key => db.prepare('SELECT 1 FROM notifications WHERE dedupe_key = ?').get(key);

  if (p.events.daily !== 'off' && time >= p.daily.time && !exists(`daily:${date}`)) {
    const y = addDays(date, -1);
    const s = sales(y, y);
    const open = openItems(date);
    const collected = digestLines();
    notifications.enqueue('daily', `daily:${date}`, [
      `📋 <b>Dienos santrauka ${date}</b>`,
      `Vakar: ${s.count} apmok. pardavimų, ${eur(s.net)} be PVM`,
      open.length ? `\n<b>Reikia dėmesio</b>\n${open.join('\n')}` : '\nAtvirų darbų nėra.',
      collected.length ? `\n<b>Kita nuo paskutinės santraukos</b>\n${collected.join('\n')}` : '',
      notifications.link('view=home'),
    ].filter(Boolean).join('\n'));
  }

  if (p.events.weekly !== 'off' && weekday === p.weekly.day && time >= p.weekly.time && !exists(`weekly:${date}`)) {
    const cur = sales(addDays(date, -7), addDays(date, -1));
    const prev = sales(addDays(date, -14), addDays(date, -8));
    notifications.enqueue('weekly', `weekly:${date}`, [
      `📈 <b>Savaitės santrauka</b> (${addDays(date, -7)} – ${addDays(date, -1)})`,
      `Pardavimai: ${cur.count}, ${eur(cur.net)} be PVM`,
      `Ankstesnę savaitę: ${prev.count}, ${eur(prev.net)}`,
      notifications.link('view=accounting'),
    ].filter(Boolean).join('\n'));
  }
}

async function run(now = new Date()) {
  const { date } = notifications.vilnius(now);
  overdue(date);
  await failures(date);
  summaries(now);
  return notifications.flush();
}

module.exports = { run, overdue, failures, summaries };
