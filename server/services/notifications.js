'use strict';

// Every Telegram message goes through this outbox: one place for the user's
// choices, de-duplication, quiet hours, retries and history.
const db = require('../database');
const telegram = require('./telegram');
const STORES = require('../../public/js/stores');

const EVENTS = {
  new_order: { label: 'Naujas apmokėtas užsakymas', mode: 'now' },
  inquiry:   { label: 'Kliento užklausa', mode: 'now' },
  b2b:       { label: 'Verslo (B2B) užklausa', mode: 'now' },
  custom:    { label: 'Individualaus užsakymo užklausa', mode: 'now' },
  reply:     { label: 'Kliento atsakymas pokalbyje', mode: 'now' },
  overdue:   { label: 'Praleistas gamybos terminas', mode: 'now' },
  failure:   { label: 'Svetainės ar integracijos gedimas', mode: 'now' },
  task:      { label: 'Užduoties terminas', mode: 'now' },
  supplier:  { label: 'Tiekėjo laiškas', mode: 'digest' },
  order_mail: { label: 'Laiškai apie užsakymus ir pristatymą', mode: 'digest' },
  daily:     { label: 'Dienos santrauka', mode: 'now' },
  weekly:    { label: 'Savaitės santrauka', mode: 'now' },
};
const MODES = ['now', 'digest', 'off'];
const DEFAULTS = {
  events: Object.fromEntries(Object.entries(EVENTS).map(([k, v]) => [k, v.mode])),
  muted: [],
  quiet: { on: false, from: '22:00', to: '08:00' },
  daily: { time: '08:30' },
  weekly: { day: 1, time: '09:00' },
};
const RETRY_MINUTES = [1, 5, 15, 60];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function prefs() {
  let saved = {};
  try { saved = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'notify_prefs'").get()?.value || '{}'); } catch {}
  return {
    events: { ...DEFAULTS.events, ...saved.events },
    muted: saved.muted || DEFAULTS.muted,
    quiet: { ...DEFAULTS.quiet, ...saved.quiet },
    daily: { ...DEFAULTS.daily, ...saved.daily },
    weekly: { ...DEFAULTS.weekly, ...saved.weekly },
  };
}

function savePrefs(input) {
  const next = prefs();
  for (const [event, mode] of Object.entries(input.events || {})) {
    if (EVENTS[event] && MODES.includes(mode)) next.events[event] = mode;
  }
  if (Array.isArray(input.muted)) next.muted = input.muted.filter(id => STORES.some(s => s.id === id));
  if (input.quiet) {
    next.quiet.on = !!input.quiet.on;
    for (const k of ['from', 'to']) if (TIME.test(input.quiet[k])) next.quiet[k] = input.quiet[k];
  }
  if (TIME.test(input.daily?.time)) next.daily.time = input.daily.time;
  if (TIME.test(input.weekly?.time)) next.weekly.time = input.weekly.time;
  if (input.weekly && Number(input.weekly.day) >= 1 && Number(input.weekly.day) <= 7) next.weekly.day = Number(input.weekly.day);
  db.prepare("INSERT INTO settings (key, value) VALUES ('notify_prefs', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(next));
  return next;
}

/** Date, weekday (1 = Monday) and time as they are in Vilnius. */
function vilnius(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Vilnius', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(p => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday) + 1,
  };
}

function isQuiet(q, time) {
  if (!q.on || q.from === q.to) return false;
  return q.from < q.to ? time >= q.from && time < q.to : time >= q.from || time < q.to;
}

const publicUrl = () => {
  const domain = process.env.RAILWAY_PUBLIC_DOMAIN;
  return (process.env.PUBLIC_URL || (domain ? `https://${domain}` : '')).replace(/\/$/, '');
};
const link = query => (publicUrl() ? `<a href="${publicUrl()}/?${query}">Atidaryti CRM</a>` : '');

/**
 * Record a notification. The same key is never recorded twice.
 * @returns {boolean} true when it was new and is waiting to be sent
 */
function enqueue(event, key, text, { storeId = null, markup = null } = {}) {
  const p = prefs();
  const mode = storeId && p.muted.includes(storeId) ? 'off' : p.events[event] || 'now';
  const status = { now: 'pending', digest: 'digest', off: 'skipped' }[mode];
  const info = db.prepare(`INSERT OR IGNORE INTO notifications (event, store_id, dedupe_key, body, markup, status)
    VALUES (?, ?, ?, ?, ?, ?)`).run(event, storeId, key, text, markup && JSON.stringify(markup), status);
  return info.changes > 0 && status === 'pending';
}

let running = false;

async function flush({ now = new Date() } = {}) {
  if (running || !telegram.configured) return 0;
  running = true;
  let sent = 0;
  try {
    const quiet = isQuiet(prefs().quiet, vilnius(now).time);
    const due = db.prepare(`SELECT * FROM notifications WHERE status = 'pending'
      AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY id LIMIT 20`).all(now.toISOString());
    const set = db.prepare('UPDATE notifications SET status = ?, attempts = ?, next_attempt_at = ?, error = ?, sent_at = ? WHERE id = ?');
    for (const n of due) {
      // a failing website or integration cannot wait for the morning
      if (quiet && n.event !== 'failure') continue;
      // claimed before sending, so a restart in between cannot send it twice
      set.run('sending', n.attempts, null, null, null, n.id);
      try {
        await telegram.call('sendMessage', {
          chat_id: telegram.chatId, text: n.body, parse_mode: 'HTML', disable_web_page_preview: true,
          ...(n.markup && { reply_markup: JSON.parse(n.markup) }),
        });
        set.run('sent', n.attempts + 1, null, null, new Date().toISOString(), n.id);
        sent++;
      } catch (err) {
        const attempts = n.attempts + 1;
        const reason = err.response?.data?.description || err.code || 'request error';
        const wait = err.response?.data?.parameters?.retry_after ? err.response.data.parameters.retry_after / 60 : RETRY_MINUTES[attempts - 1] || 60;
        set.run(attempts >= 5 ? 'failed' : 'pending', attempts, new Date(now.getTime() + wait * 60000).toISOString(), reason, null, n.id);
        console.error(`[telegram] ${n.event} notification failed: ${reason}`);
        break;
      }
    }
  } finally {
    running = false;
  }
  return sent;
}

/** A message interrupted mid-send may or may not have arrived: shown as failed, resent only by hand. */
function recover() {
  db.prepare("UPDATE notifications SET status = 'failed', error = 'Nutraukta siuntimo metu — galėjo būti pristatyta' WHERE status = 'sending'").run();
}

function retry(id) {
  return db.prepare("UPDATE notifications SET status = 'pending', attempts = 0, next_attempt_at = NULL, error = NULL WHERE id = ? AND status = 'failed'")
    .run(id).changes > 0;
}

const history = (limit = 100) => db.prepare('SELECT id, event, store_id, body, status, attempts, error, created_at, sent_at FROM notifications ORDER BY id DESC LIMIT ?').all(limit);

module.exports = { EVENTS, prefs, savePrefs, enqueue, flush, recover, retry, history, vilnius, isQuiet, link, publicUrl };
