'use strict';

// Mirrors the store mailboxes over IMAP. The mail server stays the source of
// truth: nothing is ever deleted there, and read/star/archive are written back.
const crypto = require('crypto');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const db = require('../database');
const config = require('./mail-config');
const triage = require('./inbox-triage');

const BACKFILL_DAYS = Number(process.env.INBOX_BACKFILL_DAYS || 180);
const MAX_SOURCE_BYTES = 30 * 1024 * 1024;
// spam and trash are never imported; 'inbox2' is a second incoming folder, shown as part of the inbox
const ROLES = ['inbox', 'sent', 'archive', 'inbox2'];
const INCOMING = ['inbox', 'inbox2'];

async function withClient(box, fn) {
  const client = new ImapFlow({ ...box.imap, logger: false, socketTimeout: 60000, connectionTimeout: 20000 });
  client.on('error', () => {}); // surfaced by the awaited command; without this the process would crash
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

async function folderPaths(client, box) {
  const list = await client.list();
  const find = (use, names) =>
    list.find(f => f.specialUse === use)?.path ||
    list.find(f => names.includes(f.path.toLowerCase().replace(/^inbox[./]/, '')))?.path;
  return {
    inbox: 'INBOX',
    inbox2: list.find(f => f.path === box.extraInbox)?.path,
    sent: find('\\Sent', ['sent', 'sent items', 'sent messages']),
    archive: find('\\Archive', ['archive', 'archives']),
  };
}

/** Large base64 blobs have no place in the database; the mail server keeps the original. */
const dropEmbeddedData = html => html.replace(/data:[\w.+\/-]+;base64,[A-Za-z0-9+\/=]+/g, m => (m.length > 20000 ? '' : m));

// ── Parsing ──────────────────────────────────────────────────────────────────

const addressList = a => (a?.value || []).flatMap(v => v.group || [v])
  .filter(v => v.address).map(v => ({ name: v.name || '', email: v.address.toLowerCase() }));

const stripHtml = html => String(html || '')
  .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/(p|div|tr|h\d|li)>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();

const ownDomains = () => config.all().map(b => b.address.split('@')[1]);

/** '' for people, 'woocommerce' for shop order mail, 'auto' for other machine mail. */
function classify(mail, from, subject) {
  const [local, domain] = from.split('@');
  const header = name => String(mail.headers.get(name) || '').toLowerCase();
  if (ownDomains().includes(domain) && /#\s?\d{2,}|\border\b|užsakym|\bordre\b|bestell|bestelling|commande/i.test(subject)) {
    return 'woocommerce';
  }
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|notifications?)$/.test(local || '')) return 'auto';
  if ((header('auto-submitted') && header('auto-submitted') !== 'no') || /bulk|junk|list/.test(header('precedence'))) return 'auto';
  return '';
}

async function parseMessage(source) {
  // skipImageLinks: otherwise every embedded picture is copied into the HTML as base64 text
  const mail = await simpleParser(source, { skipImageLinks: true });
  const from = addressList(mail.from)[0] || { name: '', email: '' };
  const subject = mail.subject || '';
  const text = mail.text || stripHtml(mail.html);
  const messageId = mail.messageId ||
    `<generated-${crypto.createHash('sha1').update(`${mail.date?.toISOString()}|${from.email}|${subject}|${text.slice(0, 500)}`).digest('hex')}>`;
  return {
    message_id: messageId,
    from_name: from.name,
    from_email: from.email,
    reply_to: addressList(mail.replyTo)[0]?.email || '',
    to_list: JSON.stringify(addressList(mail.to)),
    cc_list: JSON.stringify(addressList(mail.cc)),
    subject,
    date: (mail.date || new Date()).toISOString(),
    in_reply_to: mail.inReplyTo || '',
    refs: [].concat(mail.references || []).join(' '),
    body_text: text,
    body_html: dropEmbeddedData(mail.html || ''),
    snippet: text.replace(/^>.*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, 200),
    attachments: JSON.stringify((mail.attachments || []).map((a, i) => ({
      index: i, name: a.filename || `priedas-${i + 1}`, type: a.contentType, size: a.size, inline: !!a.related,
    }))),
    automated: classify(mail, from.email, subject),
  };
}

// ── Threading ────────────────────────────────────────────────────────────────

const REPLY_PREFIX = /^\s*((re|fw|fwd|aw|wg|sv|vs|antw|tr|rép|ats|per)\s*(\[\d+\])?\s*:\s*)+/i;

function threadFor(storeId, m) {
  const ids = [m.in_reply_to, ...m.refs.split(/\s+/)].filter(Boolean);
  const byId = db.prepare('SELECT thread_id FROM inbox_messages WHERE store_id = ? AND message_id = ?');
  for (const id of ids) {
    const hit = byId.get(storeId, id);
    if (hit) return hit.thread_id;
  }
  if (REPLY_PREFIX.test(m.subject)) {
    const other = m.direction === 'in' ? m.from_email : JSON.parse(m.to_list)[0]?.email;
    const base = m.subject.replace(REPLY_PREFIX, '').trim().toLowerCase();
    const candidates = db.prepare(`
      SELECT thread_id, subject FROM inbox_messages
      WHERE store_id = ? AND (from_email = ? OR to_list LIKE ?) AND ABS(julianday(date) - julianday(?)) < 60
      ORDER BY date DESC LIMIT 50
    `).all(storeId, other || '', `%"${other || '-'}"%`, m.date);
    const hit = candidates.find(c => c.subject.replace(REPLY_PREFIX, '').trim().toLowerCase() === base);
    if (hit) return hit.thread_id;
  }
  return null;
}

/** Insert once per (store, Message-ID); a known message only gets its location updated. */
function saveMessage(storeId, role, uid, flags, parsed, { historical }) {
  const state = {
    seen: flags.has('\\Seen') ? 1 : 0,
    flagged: flags.has('\\Flagged') ? 1 : 0,
    answered: flags.has('\\Answered') ? 1 : 0,
  };
  const existing = db.prepare('SELECT id, folder FROM inbox_messages WHERE store_id = ? AND message_id = ?').get(storeId, parsed.message_id);
  if (existing) {
    // a copy in Sent of something also in the Inbox must not move it out of the Inbox
    if (!(INCOMING.includes(existing.folder) && role === 'sent')) {
      db.prepare('UPDATE inbox_messages SET folder = ?, uid = ?, seen = ?, flagged = ?, answered = ? WHERE id = ?')
        .run(role, uid, state.seen, state.flagged, state.answered, existing.id);
    }
    return { id: existing.id, isNew: false };
  }
  const own = config.mailbox(storeId).address.toLowerCase();
  const direction = role === 'sent' || (parsed.from_email === own && !parsed.reply_to) ? 'out' : 'in';
  const m = { ...parsed, direction };
  const notify = !historical && INCOMING.includes(role) && direction === 'in' ? 'pending' : 'none';
  const row = { ...m, ...state, store_id: storeId, folder: role, uid, notify_state: notify, thread_id: threadFor(storeId, m) };
  const cols = Object.keys(row);
  const id = db.prepare(`INSERT INTO inbox_messages (${cols.join(',')}) VALUES (${cols.map(c => '@' + c).join(',')})`)
    .run(row).lastInsertRowid;
  if (!row.thread_id) db.prepare('UPDATE inbox_messages SET thread_id = ? WHERE id = ?').run(id, id);
  // replies imported before their parent join the parent's thread
  db.prepare(`
    UPDATE inbox_messages SET thread_id = (SELECT thread_id FROM inbox_messages WHERE id = @id)
    WHERE store_id = @store AND thread_id IN (SELECT thread_id FROM inbox_messages WHERE store_id = @store AND in_reply_to = @mid)
  `).run({ id, store: storeId, mid: m.message_id });
  const threadId = db.prepare('SELECT thread_id FROM inbox_messages WHERE id = ?').get(id).thread_id;
  triage.refresh(threadId);
  // a new message from the other side reopens a resolved or snoozed conversation
  if (direction === 'in' && !historical) db.prepare('UPDATE inbox_threads SET resolved_at = NULL, snoozed_until = NULL WHERE thread_id = ?').run(threadId);
  return { id, isNew: true };
}

// ── Sync ─────────────────────────────────────────────────────────────────────

async function syncFolder(client, box, role, path, historical) {
  const storeId = box.store.id;
  const lock = await client.getMailboxLock(path, { readOnly: true });
  try {
    const validity = String(client.mailbox.uidValidity);
    const saved = db.prepare('SELECT * FROM inbox_folders WHERE store_id = ? AND role = ?').get(storeId, role);
    const known = saved && saved.uidvalidity === validity && saved.path === path;
    let lastUid = known ? saved.last_uid : 0;

    // flags and removals for what we already hold
    const present = new Map();
    if (client.mailbox.exists) {
      for await (const m of client.fetch('1:*', { uid: true, flags: true })) present.set(m.uid, m.flags);
    }
    const update = db.prepare('UPDATE inbox_messages SET seen = ?, flagged = ?, answered = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id, uid, seen, flagged, answered FROM inbox_messages WHERE store_id = ? AND folder = ?').all(storeId, role)) {
      const flags = known ? present.get(row.uid) : null;
      if (!flags) {
        db.prepare("UPDATE inbox_messages SET folder = 'gone', uid = NULL WHERE id = ?").run(row.id);
      } else {
        const next = [flags.has('\\Seen') ? 1 : 0, flags.has('\\Flagged') ? 1 : 0, flags.has('\\Answered') ? 1 : 0];
        if (next[0] !== row.seen || next[1] !== row.flagged || next[2] !== row.answered) update.run(...next, row.id);
      }
    }

    let wanted = [...present.keys()].filter(uid => uid > lastUid);
    if (!known && wanted.length) {
      const since = new Date(Date.now() - BACKFILL_DAYS * 86400000);
      const recent = new Set(await client.search({ since }, { uid: true }));
      wanted = wanted.filter(uid => recent.has(uid));
    }
    // a changed UIDVALIDITY re-reads old mail, which must not notify again
    // (also the first read of a folder added later)
    const quiet = historical || !known;
    let added = 0;
    let retryFrom = null;
    for (const uid of wanted.sort((a, b) => a - b)) {
      try {
        const msg = await client.fetchOne(String(uid), { source: { maxLength: MAX_SOURCE_BYTES }, flags: true }, { uid: true });
        if (!msg?.source) throw new Error('the server returned no content');
        const parsed = await parseMessage(msg.source);
        if (saveMessage(storeId, role, uid, msg.flags, parsed, { historical: quiet }).isNew) added++;
        db.prepare('DELETE FROM inbox_skipped WHERE store_id = ? AND role = ? AND uid = ?').run(storeId, role, uid);
      } catch (err) {
        const attempts = recordSkip(storeId, role, uid, err.message);
        console.error(`[inbox] ${box.address} ${role} #${uid} not imported (attempt ${attempts}): ${err.message}`);
        // the cursor stays before it until it has failed five times; it stays listed after that
        if (attempts < 5) retryFrom ??= uid;
      }
    }
    lastUid = retryFrom ? retryFrom - 1 : Math.max(lastUid, (client.mailbox.uidNext || 1) - 1);
    db.prepare(`
      INSERT INTO inbox_folders (store_id, role, path, uidvalidity, last_uid) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(store_id, role) DO UPDATE SET path = excluded.path, uidvalidity = excluded.uidvalidity, last_uid = excluded.last_uid
    `).run(storeId, role, path, validity, lastUid);
    return added;
  } finally {
    lock.release();
  }
}

function recordSkip(storeId, role, uid, error) {
  return db.prepare(`
    INSERT INTO inbox_skipped (store_id, role, uid, attempts, error) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(store_id, role, uid) DO UPDATE SET attempts = attempts + 1, error = excluded.error, updated_at = datetime('now')
    RETURNING attempts
  `).get(storeId, role, uid, error).attempts;
}

function settings(storeId) {
  return db.prepare('SELECT * FROM inbox_mailboxes WHERE store_id = ?').get(storeId)
    || { store_id: storeId, signature: config.SIGNATURES[storeId] || '', notify: 1 };
}

/** Create the settings row before something is written to it. */
function ensureMailbox(storeId) {
  db.prepare('INSERT OR IGNORE INTO inbox_mailboxes (store_id, signature) VALUES (?, ?)').run(storeId, config.SIGNATURES[storeId] || '');
}

const inFlight = new Map();

/** One sync per mailbox at a time. A failing login is retried every 15 minutes, not every minute. */
function syncMailbox(storeId, { manual = false } = {}) {
  if (inFlight.has(storeId)) return inFlight.get(storeId);
  const promise = (async () => {
    const box = config.mailbox(storeId);
    ensureMailbox(storeId);
    const s = settings(storeId);
    if (!box.configured) return { skipped: 'not_configured' };
    if (!manual && s.retry_after && s.retry_after > new Date().toISOString()) return { skipped: 'backoff' };
    try {
      const added = await withClient(box, async client => {
        const paths = await folderPaths(client, box);
        let n = 0;
        for (const role of ROLES) {
          if (paths[role]) n += await syncFolder(client, box, role, paths[role], !s.backfilled_at);
        }
        return n;
      });
      db.prepare(`UPDATE inbox_mailboxes SET backfilled_at = COALESCE(backfilled_at, datetime('now')),
        last_sync_at = datetime('now'), last_error = NULL, retry_after = NULL WHERE store_id = ?`).run(storeId);
      return { added };
    } catch (err) {
      const auth = err.authenticationFailed;
      const message = auth ? 'Neteisingas pašto slaptažodis arba vartotojas' : (err.responseText || err.message);
      db.prepare('UPDATE inbox_mailboxes SET last_error = ?, retry_after = ? WHERE store_id = ?')
        .run(message, new Date(Date.now() + (auth ? 15 : 2) * 60000).toISOString(), storeId);
      console.error(`[inbox] ${box.address}: ${message}`);
      return { error: message };
    }
  })().finally(() => inFlight.delete(storeId));
  inFlight.set(storeId, promise);
  return promise;
}

// ── Actions written back to the server ───────────────────────────────────────

/** Run fn(client, path, uids) once per folder that holds some of these messages. */
async function onServer(messages, fn) {
  const groups = new Map();
  for (const m of messages) {
    if (m.uid == null || m.folder === 'gone') continue;
    const key = `${m.store_id}|${m.folder}`;
    groups.set(key, [...(groups.get(key) || []), m]);
  }
  for (const list of groups.values()) {
    const box = config.mailbox(list[0].store_id);
    if (!box.configured) throw new Error(`${box.address} neprijungta`);
    const folder = db.prepare('SELECT * FROM inbox_folders WHERE store_id = ? AND role = ?').get(list[0].store_id, list[0].folder);
    await withClient(box, async client => {
      const lock = await client.getMailboxLock(folder.path);
      try {
        // UIDs are only valid for the UIDVALIDITY they were read under
        if (String(client.mailbox.uidValidity) !== folder.uidvalidity) throw new Error('Pašto dėžutė pasikeitė — sinchronizuokite');
        await fn(client, list, box);
      } finally {
        lock.release();
      }
    });
  }
}

async function setFlag(messages, column, value) {
  const flag = { seen: '\\Seen', flagged: '\\Flagged' }[column];
  await onServer(messages, async (client, list) => {
    const uids = list.map(m => m.uid).join(',');
    if (value) await client.messageFlagsAdd(uids, [flag], { uid: true });
    else await client.messageFlagsRemove(uids, [flag], { uid: true });
  });
  const stmt = db.prepare(`UPDATE inbox_messages SET ${column} = ? WHERE id = ?`);
  for (const m of messages) stmt.run(value ? 1 : 0, m.id);
}

/** Move between Inbox and Archive on the server. */
async function move(messages, target) {
  const eligible = messages.filter(m => (target === 'archive' ? INCOMING.includes(m.folder) : m.folder === 'archive'));
  await onServer(eligible, async (client, list) => {
    const storeId = list[0].store_id;
    let path = (await folderPaths(client, config.mailbox(storeId)))[target];
    if (!path) path = (await client.mailboxCreate('Archive')).path;
    const res = await client.messageMove(list.map(m => m.uid).join(','), path, { uid: true });
    if (!res) throw new Error('Nepavyko perkelti laiško');
    for (const m of list) {
      const uid = res.uidMap?.get(m.uid) ?? null;
      // without a UID map the next sync finds it again by Message-ID
      db.prepare('UPDATE inbox_messages SET folder = ?, uid = ? WHERE id = ?').run(uid ? target : 'gone', uid, m.id);
    }
    if (!res.uidMap) db.prepare('UPDATE inbox_folders SET last_uid = 0, uidvalidity = NULL WHERE store_id = ? AND role = ?').run(storeId, target);
  });
}

/** Attachments are not stored in the database; they are read from the server on demand. */
async function fetchAttachments(message) {
  let out;
  await onServer([message], async (client, [m]) => {
    const msg = await client.fetchOne(String(m.uid), { source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true });
    out = (await simpleParser(msg.source)).attachments;
  });
  if (!out) throw new Error('Laiškas nebėra pašto serveryje');
  return out;
}

async function send(storeId, { to, cc, subject, text, attachments = [], replyTo }) {
  const box = config.mailbox(storeId);
  if (!box?.configured) throw new Error(`${box?.address || storeId} neprijungta`);
  const original = replyTo ? db.prepare('SELECT * FROM inbox_messages WHERE id = ? AND store_id = ?').get(replyTo, storeId) : null;
  const domain = box.address.split('@')[1];
  const mail = {
    from: { name: box.store.name === 'bloom.lt' ? 'Bloom' : 'Mossbloom', address: box.address },
    to, cc, subject, text, attachments,
    messageId: `<${crypto.randomUUID()}@${domain}>`,
    date: new Date(),
    ...(original && {
      inReplyTo: original.message_id,
      references: [original.refs, original.message_id].filter(Boolean).join(' '),
    }),
  };
  const raw = await new MailComposer(mail).compile().build();
  const recipients = [to, cc].filter(Boolean).join(',');
  const transport = nodemailer.createTransport({ ...box.smtp, connectionTimeout: 20000, socketTimeout: 60000 });
  // sent once, never retried: a timeout does not prove the message was not accepted
  await transport.sendMail({ envelope: { from: box.address, to: recipients }, raw });

  // SMTP does not file a copy by itself; a failure here must not look like a failed send
  let warning = null;
  try {
    await withClient(box, async client => {
      let path = (await folderPaths(client, box)).sent;
      if (!path) path = (await client.mailboxCreate('Sent')).path;
      await client.append(path, raw, ['\\Seen']);
    });
  } catch (err) {
    warning = 'Laiškas išsiųstas, bet nepavyko išsaugoti kopijos „Sent“ aplanke';
    console.error(`[inbox] append to Sent failed for ${box.address}: ${err.message}`);
  }
  if (original) {
    await onServer([original], async (client, [m]) => {
      await client.messageFlagsAdd(String(m.uid), ['\\Answered'], { uid: true });
    }).catch(() => {});
    db.prepare('UPDATE inbox_messages SET answered = 1 WHERE id = ?').run(original.id);
  }
  await syncMailbox(storeId, { manual: true });
  return { messageId: mail.messageId, warning };
}

module.exports = { syncMailbox, settings, ensureMailbox, setFlag, move, fetchAttachments, send, parseMessage, saveMessage, stripHtml };
