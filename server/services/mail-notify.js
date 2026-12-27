'use strict';

// One Telegram message per new customer email. Historical imports are stored
// with notify_state 'none' and are never picked up here.
const db = require('../database');
const telegram = require('./telegram');
const STORES = require('../../public/js/stores');

const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Hide card numbers, IBANs, long digit runs and codes from the phone preview. */
function redact(s) {
  return String(s || '')
    .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g, '[IBAN]')
    .replace(/\b(?:\d[ -]?){9,19}\b/g, '[numeris]')
    .replace(/\b(password|slaptažodis|passwort|wachtwoord|mot de passe|adgangskode|pin|cvc|cvv)\b\s*[:=]?\s*\S+/gi, '$1: [paslėpta]');
}

function publicUrl() {
  const domain = process.env.RAILWAY_PUBLIC_DOMAIN;
  return (process.env.PUBLIC_URL || (domain ? `https://${domain}` : '')).replace(/\/$/, '');
}

function format(m) {
  const store = STORES.find(s => s.id === m.store_id);
  const preview = redact(m.snippet).slice(0, 160);
  const url = publicUrl();
  return [
    `${store.flag} <b>${esc(store.name.toUpperCase())} — Naujas laiškas</b>`,
    `Nuo: ${esc(m.from_name || m.from_email)}`,
    `Tema: ${esc(redact(m.subject).slice(0, 150) || '(be temos)')}`,
    preview ? `${esc(preview)}${m.snippet.length > 160 ? '…' : ''}` : '',
    url ? `<a href="${esc(url)}/?mail=${m.thread_id}">Atidaryti CRM</a>` : '',
  ].filter(Boolean).join('\n');
}

let running = false;

async function flush() {
  if (running || !telegram.configured) return 0;
  running = true;
  let sent = 0;
  try {
    const hideAutomated = db.prepare("SELECT value FROM settings WHERE key = 'mail_notify_hide_automated'").get()?.value !== 'false';
    const pending = db.prepare(`
      SELECT m.*, COALESCE(b.notify, 1) AS notify, t.category FROM inbox_messages m
      LEFT JOIN inbox_mailboxes b ON b.store_id = m.store_id
      LEFT JOIN inbox_threads t ON t.thread_id = m.thread_id
      WHERE m.notify_state = 'pending' ORDER BY m.date LIMIT 20
    `).all();
    const set = db.prepare('UPDATE inbox_messages SET notify_state = ?, notify_attempts = ? WHERE id = ?');
    for (const m of pending) {
      const skip = !m.notify || (hideAutomated && m.automated) || ['spam', 'auto', 'warmup'].includes(m.category) || !['inbox', 'inbox2'].includes(m.folder) || isWarmup(m);
      if (skip) { set.run('skipped', m.notify_attempts, m.id); continue; }
      // claimed before sending, so a restart in between cannot send it twice
      set.run('sending', m.notify_attempts, m.id);
      try {
        await telegram.call('sendMessage', { chat_id: telegram.chatId, text: format(m), parse_mode: 'HTML', disable_web_page_preview: true });
        set.run('sent', m.notify_attempts + 1, m.id);
        sent++;
      } catch (err) {
        const attempts = m.notify_attempts + 1;
        set.run(attempts >= 5 ? 'failed' : 'pending', attempts, m.id);
        console.error(`[telegram] mail notification failed: ${err.response?.data?.description || err.code || 'request error'}`);
        break;
      }
    }
  } finally {
    running = false;
  }
  return sent;
}

/** Outreach warmup traffic is machine-made and not a customer. */
function isWarmup(m) {
  return !!db.prepare('SELECT 1 FROM outreach_warmup_messages WHERE message_id = ? LIMIT 1').get(m.message_id);
}

module.exports = { flush, format, redact };
