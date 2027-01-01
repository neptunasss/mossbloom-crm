'use strict';

// Looks for invoices in the owner's private mailbox and info@bloom.lt. Both are
// opened read-only. Only PDF attachments that match a bank transaction are
// kept; nothing here touches the customer inbox.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ImapFlow } = require('imapflow');
const db = require('../database');
const { pdfText, read } = require('./invoice-read');
const { candidates, nameWords } = require('./invoice-match');

const DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '../../data'), 'bookkeeping', 'documents');
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGES = 1500;
const DAY = 86400000;

/** The same address may already be connected as a warm-up recipient; that login is only read here. */
function savedPassword(address) {
  const seed = db.prepare('SELECT imap_pass FROM outreach_warmup_seeds WHERE lower(email) = lower(?)').get(address);
  try { return seed?.imap_pass ? require('./outreach-common').decrypt(seed.imap_pass) : ''; } catch { return ''; }
}

function sources() {
  const out = [];
  const user = process.env.ACCOUNTING_MAIL_USER;
  const pass = (process.env.ACCOUNTING_MAIL_PASSWORD || (user ? savedPassword(user) : '')).replace(/\s/g, '');
  out.push({ id: 'asmeninis', label: 'Asmeninis paštas', configured: !!(user && pass),
    imap: { host: process.env.ACCOUNTING_MAIL_HOST || 'imap.gmail.com', port: 993, secure: true, auth: { user, pass } } });
  const bloom = require('./mail-config').mailbox('bloom_lt');
  out.push({ id: 'bloom.lt', label: 'info@bloom.lt', configured: !!bloom?.configured, imap: bloom?.imap, extra: bloom?.extraInbox });
  return out;
}

const attachments = (node, found = []) => {
  if (!node) return found;
  const name = node.dispositionParameters?.filename || node.parameters?.name || '';
  if (node.type === 'application/pdf' || /\.pdf$/i.test(name)) found.push({ part: node.part || '1', name: name || 'dokumentas.pdf', size: node.size || 0 });
  (node.childNodes || []).forEach(child => attachments(child, found));
  return found;
};

async function collect(stream) {
  const parts = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('per didelis');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

/** Calls onFile for every PDF attached to a message of the period. */
async function scan(source, from, to, onFile, state) {
  const client = new ImapFlow({ ...source.imap, logger: false, socketTimeout: 60000, connectionTimeout: 20000 });
  client.on('error', () => {});
  await client.connect();
  try {
    const list = await client.list();
    const special = use => list.find(f => f.specialUse === use)?.path;
    const gmail = client.capabilities.has('X-GM-EXT-1') && special('\\All');
    const folders = gmail ? [gmail] : ['INBOX', list.find(f => f.path === source.extra)?.path,
      special('\\Sent') || list.find(f => /(^|[./])sent/i.test(f.path))?.path, special('\\Archive')].filter(Boolean);
    const day = d => d.toISOString().slice(0, 10).replace(/-/g, '/');
    for (const folder of folders) {
      const lock = await client.getMailboxLock(folder, { readOnly: true });
      try {
        const query = gmail ? { gmraw: `has:attachment filename:pdf after:${day(from)} before:${day(to)}` } : { since: from, before: to };
        const uids = (await client.search(query, { uid: true })) || [];
        if (uids.length > MAX_MESSAGES) state.errors.push(`${source.label}: peržiūrėta tik ${MAX_MESSAGES} naujausių laiškų iš ${uids.length}`);
        const wanted = uids.slice(-MAX_MESSAGES);
        if (!wanted.length) continue;
        const messages = [];
        for await (const m of client.fetch(wanted, { envelope: true, bodyStructure: true, internalDate: true }, { uid: true })) {
          const files = attachments(m.bodyStructure);
          if (files.length) messages.push({ uid: m.uid, files, date: (m.internalDate || m.envelope.date)?.toISOString?.() || '',
            from: (m.envelope.from || []).map(a => `${a.name || ''} ${a.address || ''}`).join(' ').trim(), subject: m.envelope.subject || '' });
        }
        // one command at a time: downloads start only after the listing has ended
        for (const m of messages) {
          for (const file of m.files) {
            if (file.size > MAX_BYTES * 1.4) continue;
            try {
              const { content } = await client.download(m.uid, file.part, { uid: true });
              await onFile(await collect(content), { source: source.id, filename: file.name, mail_from: m.from, mail_subject: m.subject, mail_date: m.date });
            } catch (err) { state.errors.push(`${file.name}: ${err.message}`.slice(0, 160)); }
          }
        }
      } finally { lock.release(); }
    }
  } finally { await client.logout().catch(() => client.close()); }
}

const monthTransactions = month => db.prepare('SELECT * FROM bank_transactions WHERE substr(booked_date, 1, 7) = ?').all(month);
const documents = () => db.prepare('SELECT * FROM bank_documents').all().map(d => ({ ...d, amounts: JSON.parse(d.amounts) }));

/** Saves the file and what was read from it; the same bytes are stored once. */
function store(buffer, meta, text, info) {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const existing = db.prepare('SELECT id FROM bank_documents WHERE sha256 = ?').get(sha256);
  if (existing) return existing.id;
  fs.mkdirSync(DIR, { recursive: true });
  const ext = (path.extname(meta.filename).toLowerCase().match(/^\.(pdf|png|jpe?g)$/) || ['.pdf'])[0];
  fs.writeFileSync(path.join(DIR, `${sha256}${ext}`), buffer);
  return db.prepare(`INSERT INTO bank_documents (sha256, ext, source, filename, mail_from, mail_subject, mail_date, number, amounts, proforma, invoice, text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(sha256, ext, meta.source, meta.filename.slice(0, 200), meta.mail_from.slice(0, 200),
    meta.mail_subject.slice(0, 300), meta.mail_date, info.number, JSON.stringify(info.amounts), info.proforma ? 1 : 0, info.invoice ? 1 : 0,
    text.slice(0, 20000)).lastInsertRowid;
}

/** Suggestions are rebuilt; what a person confirmed or rejected stays. */
function rematch(month) {
  const all = documents();
  db.transaction(() => {
    for (const t of monthTransactions(month)) {
      db.prepare("DELETE FROM bank_matches WHERE transaction_id = ? AND status = 'suggested'").run(t.id);
      if (db.prepare("SELECT 1 FROM bank_matches WHERE transaction_id = ? AND status = 'confirmed'").get(t.id)) continue;
      for (const c of candidates(t, all)) {
        db.prepare('INSERT OR IGNORE INTO bank_matches (transaction_id, document_id, confidence, reason) VALUES (?, ?, ?, ?)')
          .run(t.id, c.document_id, c.confidence, c.reason);
      }
    }
  })();
}

let state = { running: false, errors: [] };

/** Runs in the background; progress is read with status(). */
function start(month) {
  if (state.running) return false;
  const transactions = monthTransactions(month);
  const cents = new Set(transactions.flatMap(t => [Math.abs(t.amount_cents), Math.abs(t.orig_cents || t.amount_cents)]));
  const words = new Set(transactions.flatMap(t => nameWords(t.counterparty)));
  // invoices may be issued before the payment or arrive after it
  const from = new Date(Date.parse(`${month}-01T00:00:00Z`) - 45 * DAY);
  const to = new Date(Date.parse(`${month}-01T00:00:00Z`) + 76 * DAY);
  state = { running: true, month, seen: 0, kept: 0, unreadable: 0, errors: [] };
  const seen = new Set();
  const onFile = async (buffer, meta) => {
    const sha = crypto.createHash('sha256').update(buffer).digest('hex');
    if (seen.has(sha)) return;
    seen.add(sha);
    state.seen++;
    let text = '';
    try { text = await pdfText(buffer); } catch {}
    if (!text.trim()) { state.unreadable++; return; }
    const info = read(text);
    const hay = `${text} ${meta.mail_from} ${meta.mail_subject}`.toLowerCase();
    // unrelated personal files are not kept
    if (!info.amounts.some(a => cents.has(a)) && !(info.invoice && [...words].some(w => hay.includes(w)))) return;
    store(buffer, meta, text, info);
    state.kept++;
  };
  (async () => {
    for (const source of sources().filter(s => s.configured)) {
      state.source = source.label;
      try { await scan(source, from, to, onFile, state); }
      catch (err) { state.errors.push(`${source.label}: ${err.authenticationFailed ? 'netinkamas prisijungimas' : err.message}`); }
    }
    rematch(month);
  })().catch(err => { console.error('[invoices]', err.message); state.errors.push(err.message); })
    .finally(() => { state.running = false; });
  return true;
}

module.exports = { start, status: () => state, sources, store, rematch, scan, DIR };
