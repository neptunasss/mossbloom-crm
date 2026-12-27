'use strict';

const express = require('express');
const multer = require('multer');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const db = require('../database');
const config = require('../services/mail-config');
const inbox = require('../services/inbox');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 10 } });
router.use(requireAuth);

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(err => {
  console.error(`[inbox] ${req.method} ${req.path}: ${err.message}`);
  res.status(502).json({ error: err.responseText || err.message });
});
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const threadMessages = id => db.prepare('SELECT * FROM inbox_messages WHERE thread_id = ? ORDER BY date').all(Number(id));

router.get('/mailboxes', (req, res) => {
  const unread = db.prepare("SELECT COUNT(*) c FROM inbox_messages WHERE store_id = ? AND folder IN ('inbox','inbox2') AND direction = 'in' AND seen = 0");
  res.json({
    mailboxes: config.all().map(b => {
      const s = inbox.settings(b.store.id);
      return {
        store_id: b.store.id, address: b.address, configured: b.configured, passwordVar: b.passwordVar,
        unread: unread.get(b.store.id).c, signature: s.signature, notify: !!s.notify,
        lastSync: s.last_sync_at, error: s.last_error,
      };
    }),
    telegram: {
      configured: require('../services/telegram').configured,
      hideAutomated: db.prepare("SELECT value FROM settings WHERE key = 'mail_notify_hide_automated'").get()?.value !== 'false',
    },
  });
});

router.patch('/mailboxes/:store', (req, res) => {
  if (!config.mailbox(req.params.store)) return res.status(404).json({ error: 'Nežinoma dėžutė' });
  inbox.ensureMailbox(req.params.store);
  const { signature, notify } = req.body;
  if (signature !== undefined) db.prepare('UPDATE inbox_mailboxes SET signature = ? WHERE store_id = ?').run(String(signature), req.params.store);
  if (notify !== undefined) db.prepare('UPDATE inbox_mailboxes SET notify = ? WHERE store_id = ?').run(notify ? 1 : 0, req.params.store);
  res.json({ ok: true });
});

router.patch('/settings', (req, res) => {
  db.prepare("INSERT INTO settings (key, value) VALUES ('mail_notify_hide_automated', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(req.body.hideAutomated ? 'true' : 'false');
  res.json({ ok: true });
});

router.post('/sync', wrap(async (req, res) => {
  const results = await Promise.all(config.all().map(b => inbox.syncMailbox(b.store.id, { manual: true })));
  res.json({ results });
}));

// GET /api/inbox/threads?store=&view=inbox|unread|starred|sent|archive&search=&offset=
router.get('/threads', (req, res) => {
  const { store, view = 'inbox', search, offset = 0 } = req.query;
  const where = ["folder != 'gone'"];
  const args = [];
  where.push({
    inbox: "folder IN ('inbox','inbox2')", unread: "folder IN ('inbox','inbox2') AND seen = 0", starred: 'flagged = 1',
    sent: "direction = 'out'", archive: "folder = 'archive'",
  }[view] || "folder IN ('inbox','inbox2')");
  if (store && store !== 'all') { where.push('store_id = ?'); args.push(store); }
  if (search) {
    // SQLite LIKE only folds ASCII, so also try the other common capitalisations (Å, Ž, É …)
    const variants = [...new Set([search, search.toLowerCase(), search.toUpperCase(), search.charAt(0).toUpperCase() + search.slice(1).toLowerCase()])];
    const cols = ['subject', 'from_email', 'from_name', 'to_list', 'body_text'];
    where.push(`(${variants.flatMap(() => cols.map(c => `${c} LIKE ? ESCAPE '\\'`)).join(' OR ')})`);
    for (const v of variants) args.push(...cols.map(() => `%${v.replace(/[\\%_]/g, '\\$&')}%`));
  }
  const rows = db.prepare(`
    SELECT thread_id, MAX(date) AS date FROM inbox_messages WHERE ${where.join(' AND ')}
    GROUP BY thread_id ORDER BY date DESC LIMIT 51 OFFSET ?
  `).all(...args, Number(offset) || 0);
  const threads = rows.slice(0, 50).map(({ thread_id }) => {
    const msgs = db.prepare(`
      SELECT store_id, direction, from_name, from_email, to_list, subject, date, snippet, seen, flagged, folder, attachments
      FROM inbox_messages WHERE thread_id = ? AND folder != 'gone' ORDER BY date
    `).all(thread_id);
    const last = msgs[msgs.length - 1];
    const person = msgs.find(m => m.direction === 'in') || null;
    const to = JSON.parse(last.to_list)[0];
    return {
      id: thread_id, store_id: last.store_id, subject: msgs[0].subject, date: last.date, snippet: last.snippet,
      who: person ? person.from_name || person.from_email : to?.name || to?.email || '',
      count: msgs.length,
      unread: msgs.some(m => !m.seen && m.direction === 'in'),
      flagged: msgs.some(m => m.flagged),
      attachments: msgs.some(m => JSON.parse(m.attachments).some(a => !a.inline)),
    };
  });
  res.json({ threads, more: rows.length > 50 });
});

router.get('/threads/:id', (req, res) => {
  const messages = threadMessages(req.params.id).filter(m => m.folder !== 'gone');
  if (!messages.length) return res.status(404).json({ error: 'Pokalbis nerastas' });
  const email = messages.map(m => (m.direction === 'in' ? m.reply_to || m.from_email : JSON.parse(m.to_list)[0]?.email)).find(Boolean) || '';
  res.json({
    store_id: messages[0].store_id,
    contact: {
      email,
      client: db.prepare('SELECT id, name, company, type FROM clients WHERE lower(email) = ?').get(email) || null,
      orders: db.prepare(`
        SELECT store_id, order_id, status, total, currency, date_created FROM orders_cache
        WHERE lower(customer_email) = ? ORDER BY date_created DESC LIMIT 10
      `).all(email),
      b2b: db.prepare("SELECT id, amount, status, order_date, customer_name FROM b2b_orders WHERE lower(customer_email) = ? AND status != 'cancelled'").all(email),
    },
    messages: messages.map(({ refs, notify_state, notify_attempts, ...m }) => ({
      ...m, to_list: JSON.parse(m.to_list), cc_list: JSON.parse(m.cc_list), attachments: JSON.parse(m.attachments),
    })),
  });
});

// POST /api/inbox/threads/:id/action  { action: read|unread|star|unstar|archive|unarchive }
router.post('/threads/:id/action', wrap(async (req, res) => {
  const messages = threadMessages(req.params.id).filter(m => m.folder !== 'gone');
  if (!messages.length) return res.status(404).json({ error: 'Pokalbis nerastas' });
  const incoming = messages.filter(m => m.direction === 'in');
  switch (req.body.action) {
    case 'read': await inbox.setFlag(incoming.filter(m => !m.seen), 'seen', true); break;
    case 'unread': await inbox.setFlag(incoming.slice(-1), 'seen', false); break;
    case 'star': await inbox.setFlag(messages.slice(-1), 'flagged', true); break;
    case 'unstar': await inbox.setFlag(messages.filter(m => m.flagged), 'flagged', false); break;
    case 'archive': await inbox.move(messages, 'archive'); break;
    case 'unarchive': await inbox.move(messages, 'inbox'); break;
    default: return res.status(400).json({ error: 'Nežinomas veiksmas' });
  }
  res.json({ ok: true });
}));

router.get('/messages/:id/attachments/:index', wrap(async (req, res) => {
  const message = db.prepare('SELECT * FROM inbox_messages WHERE id = ?').get(Number(req.params.id));
  const file = message && (await inbox.fetchAttachments(message))[Number(req.params.index)];
  if (!file) return res.status(404).json({ error: 'Priedas nerastas' });
  // always a download: an HTML or SVG attachment must never run on the CRM's origin
  res.attachment(file.filename || 'priedas');
  res.set({ 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
  res.send(file.content);
}));

router.post('/send', (req, res, next) => upload.array('files')(req, res, err => (err ? res.status(400).json({ error: 'Priedai per dideli (iki 20 MB)' }) : next())), wrap(async (req, res) => {
  const { store_id, subject = '', text = '', reply_to, forward_of } = req.body;
  const split = v => String(v || '').split(/[,;]/).map(s => s.trim()).filter(Boolean);
  const to = split(req.body.to);
  const cc = split(req.body.cc);
  if (!config.mailbox(store_id)) return res.status(400).json({ error: 'Pasirinkite siuntėją' });
  if (!to.length || ![...to, ...cc].every(a => EMAIL.test(a))) return res.status(400).json({ error: 'Patikrinkite gavėjų adresus' });
  const attachments = (req.files || []).map(f => ({
    // multer reads names as latin1; restore ą, ø, ü, é …
    filename: Buffer.from(f.originalname, 'latin1').toString('utf8'), content: f.buffer, contentType: f.mimetype,
  }));
  if (forward_of) {
    const original = db.prepare('SELECT * FROM inbox_messages WHERE id = ? AND store_id = ?').get(Number(forward_of), store_id);
    if (!original) return res.status(400).json({ error: 'Persiunčiamas laiškas nerastas (siųskite iš tos pačios dėžutės)' });
    if (JSON.parse(original.attachments).length) {
      for (const a of await inbox.fetchAttachments(original)) {
        attachments.push({ filename: a.filename, content: a.content, contentType: a.contentType, cid: a.cid });
      }
    }
  }
  res.json(await inbox.send(store_id, { to: to.join(', '), cc: cc.join(', '), subject, text, attachments, replyTo: Number(reply_to) || null }));
}));

module.exports = router;
