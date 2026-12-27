'use strict';

// One notification per new customer email. Historical imports are stored
// with notify_state 'none' and are never picked up here.
const db = require('../database');
const telegram = require('./telegram');
const notifications = require('./notifications');
const STORES = require('../../public/js/stores');

const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Hide card numbers, IBANs, long digit runs and codes from the phone preview. */
function redact(s) {
  return String(s || '')
    .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g, '[IBAN]')
    .replace(/\b(?:\d[ -]?){9,19}\b/g, '[numeris]')
    .replace(/\b(password|slaptažodis|passwort|wachtwoord|mot de passe|adgangskode|pin|cvc|cvv)\b\s*[:=]?\s*\S+/gi, '$1: [paslėpta]');
}

function format(m) {
  const store = STORES.find(s => s.id === m.store_id);
  const preview = redact(m.snippet).slice(0, 160);
  const kind = { b2b: 'Verslo užklausa', custom: 'Individualus užsakymas', supplier: 'Tiekėjas', order: 'Užsakymas ar pristatymas' }[m.category];
  return [
    `${store.flag} <b>${esc(store.name.toUpperCase())} — Naujas laiškas</b>`,
    kind ? `<i>${kind}</i>` : '',
    `Nuo: ${esc(m.from_name || m.from_email)}`,
    `Tema: ${esc(redact(m.subject).slice(0, 150) || '(be temos)')}`,
    preview ? `${esc(preview)}${m.snippet.length > 160 ? '…' : ''}` : '',
    notifications.link(`mail=${m.thread_id}`),
  ].filter(Boolean).join('\n');
}

const EVENT = { customer: 'inquiry', b2b: 'b2b', custom: 'custom', supplier: 'supplier', order: 'order_mail' };

/** Hand newly arrived mail to the outbox, then send what is due. */
async function flush() {
  if (!telegram.configured) return 0;
  const hideAutomated = db.prepare("SELECT value FROM settings WHERE key = 'mail_notify_hide_automated'").get()?.value !== 'false';
  const pending = db.prepare(`
    SELECT m.*, COALESCE(b.notify, 1) AS notify, t.category,
      EXISTS (SELECT 1 FROM inbox_messages o WHERE o.thread_id = m.thread_id AND o.direction = 'out') AS answered_before
    FROM inbox_messages m
    LEFT JOIN inbox_mailboxes b ON b.store_id = m.store_id
    LEFT JOIN inbox_threads t ON t.thread_id = m.thread_id
    WHERE m.notify_state = 'pending' ORDER BY m.date LIMIT 50
  `).all();
  const set = db.prepare('UPDATE inbox_messages SET notify_state = ? WHERE id = ?');
  for (const m of pending) {
    const skip = !m.notify || (hideAutomated && m.automated) || ['spam', 'auto', 'warmup'].includes(m.category)
      || !['inbox', 'inbox2'].includes(m.folder) || isWarmup(m);
    if (!skip) {
      const event = m.answered_before && EVENT[m.category] === 'inquiry' ? 'reply' : EVENT[m.category] || 'inquiry';
      notifications.enqueue(event, `mail:${m.store_id}:${m.message_id}`, format(m), { storeId: m.store_id });
    }
    set.run(skip ? 'skipped' : 'queued', m.id);
  }
  return notifications.flush();
}

/** Outreach warmup traffic is machine-made and not a customer. */
function isWarmup(m) {
  return !!db.prepare('SELECT 1 FROM outreach_warmup_messages WHERE message_id = ? LIMIT 1').get(m.message_id);
}

module.exports = { flush, format, redact };
