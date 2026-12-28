'use strict';

const express = require('express');
const multer = require('multer');
const router = express.Router();
const requireAuth = require('../middleware/auth');
const db = require('../database');
const config = require('../services/mail-config');
const inbox = require('../services/inbox');
const triage = require('../services/inbox-triage');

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

const INBOXED = t => t.inbox > 0;
const OPEN = t => !t.resolved_at && !t.snoozed;
const SELLING = ['customer', 'b2b', 'custom'];
const shown = t => !['spam', 'warmup'].includes(t.category);
const awaitingUs = t => INBOXED(t) && OPEN(t) && triage.HUMAN.includes(t.category) && t.last_dir === 'in' && !t.answered && t.last_auto !== 'auto';

/** The sections of the inbox; a conversation can belong to several. */
const VIEWS = {
  important: t => INBOXED(t) && OPEN(t) && shown(t) && (SELLING.includes(t.category) || t.priority === 'high'),
  all:       t => INBOXED(t) && !t.snoozed && shown(t),
  awaiting:  awaitingUs,
  waiting:   t => OPEN(t) && shown(t) && t.category !== 'auto' && t.last_dir === 'out',
  b2b:       t => t.category === 'b2b' && !t.snoozed,
  custom:    t => t.category === 'custom' && !t.snoozed,
  supplier:  t => t.category === 'supplier' && !t.snoozed,
  order:     t => t.category === 'order' && !t.snoozed,
  auto:      t => INBOXED(t) && ['auto', 'warmup'].includes(t.category),
  spam:      t => t.category === 'spam',
  snoozed:   t => !!t.snoozed,
  starred:   t => t.starred > 0,
  sent:      t => t.sent > 0 && t.category !== 'warmup',
  archive:   t => !INBOXED(t) && t.archived > 0,
};
VIEWS.inbox = VIEWS.all; // older links

/** One row per conversation. With a single MAX(), SQLite takes the other columns from the newest message. */
function summaries(store) {
  const now = new Date().toISOString();
  return db.prepare(`
    SELECT t.*, COALESCE(s.category, 'customer') AS category, s.reason, COALESCE(s.priority, 'normal') AS priority,
      s.resolved_at, s.snoozed_until
    FROM (
      SELECT thread_id, store_id, MAX(date) AS date, direction AS last_dir, answered, automated AS last_auto,
        SUM(folder IN ('inbox','inbox2')) AS inbox, SUM(folder = 'archive') AS archived,
        SUM(direction = 'out') AS sent, SUM(flagged) AS starred, SUM(direction = 'in' AND seen = 0) AS unread
      FROM inbox_messages WHERE folder != 'gone' GROUP BY thread_id
    ) t LEFT JOIN inbox_threads s ON s.thread_id = t.thread_id
    ${store ? 'WHERE t.store_id = ?' : ''}
    ORDER BY t.date DESC
  `).all(...(store ? [store] : [])).map(t => ({ ...t, snoozed: !!t.snoozed_until && t.snoozed_until > now }));
}

function matching(search) {
  // SQLite LIKE only folds ASCII, so also try the other common capitalisations (Å, Ž, É …)
  const variants = [...new Set([search, search.toLowerCase(), search.toUpperCase(), search.charAt(0).toUpperCase() + search.slice(1).toLowerCase()])];
  const cols = ['subject', 'from_email', 'from_name', 'to_list', 'body_text'];
  const where = variants.flatMap(() => cols.map(c => `${c} LIKE ? ESCAPE '\\'`)).join(' OR ');
  const args = variants.flatMap(v => cols.map(() => `%${v.replace(/[\\%_]/g, '\\$&')}%`));
  return new Set(db.prepare(`SELECT DISTINCT thread_id FROM inbox_messages WHERE folder != 'gone' AND (${where})`).all(...args).map(r => r.thread_id));
}

function describe(t) {
  const msgs = db.prepare(`
    SELECT direction, from_name, from_email, reply_to, to_list, subject, snippet, attachments
    FROM inbox_messages WHERE thread_id = ? AND folder != 'gone' ORDER BY date
  `).all(t.thread_id);
  const last = msgs[msgs.length - 1];
  const person = msgs.find(m => m.direction === 'in');
  const to = JSON.parse(last.to_list)[0];
  return {
    id: t.thread_id, store_id: t.store_id, subject: msgs[0].subject, date: t.date, snippet: last.snippet,
    who: person ? person.from_name || triage.senderOf(person) : to?.name || to?.email || '',
    count: msgs.length, unread: t.unread > 0, flagged: t.starred > 0,
    category: t.category, reason: t.reason, priority: t.priority, resolved: !!t.resolved_at, snoozedUntil: t.snoozed ? t.snoozed_until : null,
    awaiting: awaitingUs(t),
    attachments: msgs.some(m => JSON.parse(m.attachments).some(a => !a.inline)),
  };
}

// GET /api/inbox/threads?store=&view=&search=&offset=
router.get('/threads', (req, res) => {
  const { store, view = 'all', search, offset = 0 } = req.query;
  let rows = summaries(store && store !== 'all' ? store : '');
  if (search) {
    const ids = matching(String(search));
    rows = rows.filter(t => ids.has(t.thread_id));
  }
  // a search looks everywhere, otherwise a hit filed elsewhere would seem lost
  const inView = search ? rows : rows.filter(VIEWS[view] || VIEWS.all);
  const from = Number(offset) || 0;
  res.json({ threads: inView.slice(from, from + 50).map(describe), more: inView.length > from + 50, total: inView.length });
});

// GET /api/inbox/counts?store= — unread per section, unanswered for the reply queue
router.get('/counts', (req, res) => {
  const rows = summaries(req.query.store && req.query.store !== 'all' ? req.query.store : '');
  const counts = {};
  for (const [name, test] of Object.entries(VIEWS)) {
    const list = rows.filter(test);
    counts[name] = ['awaiting', 'waiting', 'snoozed'].includes(name) ? list.length : list.filter(t => t.unread > 0).length;
  }
  res.json(counts);
});

const threadExists = id => db.prepare('SELECT 1 FROM inbox_messages WHERE thread_id = ? LIMIT 1').get(id);
const ensureState = id => db.prepare('INSERT OR IGNORE INTO inbox_threads (thread_id) VALUES (?)').run(id);
const setState = (id, column, value) => { ensureState(id); db.prepare(`UPDATE inbox_threads SET ${column} = ? WHERE thread_id = ?`).run(value, id); };

/** The last sender from outside, whom a block or allow rule is about. */
function threadSender(id) {
  const m = db.prepare("SELECT from_email, reply_to FROM inbox_messages WHERE thread_id = ? AND direction = 'in' ORDER BY date DESC LIMIT 1").get(id);
  return m ? triage.senderOf(m) : '';
}

/** Filing by hand sticks to this conversation and teaches what to do with the sender next time. */
function fileAs(id, category) {
  if (!triage.CATEGORIES.includes(category)) throw new Error('Nežinoma kategorija');
  ensureState(id);
  db.prepare("UPDATE inbox_threads SET category = ?, manual = 1, reason = 'Priskirta rankiniu būdu' WHERE thread_id = ?").run(category, id);
  const sender = threadSender(id);
  if (!sender) return;
  try {
    if (category === 'spam') triage.setRule('block', sender);
    else if (!['auto', 'warmup'].includes(category)) triage.setRule('allow', sender, { category: ['supplier', 'b2b'].includes(category) ? category : null });
  } catch {} // our own address: the choice for this conversation is enough
}

async function apply(id, action, value) {
  const messages = threadMessages(id).filter(m => m.folder !== 'gone');
  if (!messages.length) return;
  const incoming = messages.filter(m => m.direction === 'in');
  switch (action) {
    case 'read': await inbox.setFlag(incoming.filter(m => !m.seen), 'seen', true); break;
    case 'unread': await inbox.setFlag(incoming.slice(-1), 'seen', false); break;
    case 'star': await inbox.setFlag(messages.slice(-1), 'flagged', true); break;
    case 'unstar': await inbox.setFlag(messages.filter(m => m.flagged), 'flagged', false); break;
    case 'archive': await inbox.move(messages, 'archive'); break;
    case 'unarchive': await inbox.move(messages, 'inbox'); break;
    case 'category': fileAs(id, value); break;
    case 'spam': fileAs(id, 'spam'); break;
    case 'notspam': {
      const sender = threadSender(id);
      if (sender) try { triage.setRule('allow', sender); } catch {}
      setState(id, 'manual', 0);
      triage.refresh(id);
      break;
    }
    case 'priority': setState(id, 'priority', value === 'high' ? 'high' : 'normal'); break;
    case 'resolve': setState(id, 'resolved_at', new Date().toISOString()); break;
    case 'reopen': setState(id, 'resolved_at', null); break;
    case 'snooze': {
      const until = new Date(value);
      if (!value || !(until > new Date())) throw new Error('Pasirinkite laiką ateityje');
      setState(id, 'snoozed_until', until.toISOString());
      break;
    }
    case 'unsnooze': setState(id, 'snoozed_until', null); break;
    case 'link-order': setState(id, 'order_ref', String(value || '').slice(0, 60) || null); break;
    default: throw new Error('Nežinomas veiksmas');
  }
}

const ACTIONS = ['read', 'unread', 'star', 'unstar', 'archive', 'unarchive', 'category', 'spam', 'notspam', 'priority', 'resolve', 'reopen', 'snooze', 'unsnooze', 'link-order'];

// POST /api/inbox/bulk  { ids: [thread], action, value }
router.post('/bulk', wrap(async (req, res) => {
  const ids = [...new Set([].concat(req.body.ids || []).map(Number))].filter(Boolean).slice(0, 200);
  if (!ACTIONS.includes(req.body.action)) return res.status(400).json({ error: 'Nežinomas veiksmas' });
  let done = 0;
  for (const id of ids) {
    await apply(id, req.body.action, req.body.value);
    done++;
  }
  // a new rule also applies to everything else from that sender
  if (['spam', 'notspam', 'category'].includes(req.body.action)) triage.reclassifyAll();
  res.json({ done });
}));

// ── Sender rules, notes, reply templates ─────────────────────────────────────

router.get('/rules', (req, res) => res.json({ rules: db.prepare('SELECT * FROM inbox_rules ORDER BY created_at DESC').all() }));

router.post('/rules', (req, res) => {
  try {
    const rule = triage.setRule(req.body.kind === 'allow' ? 'allow' : 'block', req.body.value);
    triage.reclassifyAll();
    res.status(201).json(rule);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/rules/:id', (req, res) => {
  db.prepare('DELETE FROM inbox_rules WHERE id = ?').run(Number(req.params.id));
  triage.reclassifyAll();
  res.json({ ok: true });
});

router.post('/threads/:id/notes', (req, res) => {
  const id = Number(req.params.id);
  const text = String(req.body.text || '').trim().slice(0, 4000);
  if (!text || !threadExists(id)) return res.status(400).json({ error: 'Įrašykite pastabą' });
  db.prepare('INSERT INTO inbox_notes (thread_id, text) VALUES (?, ?)').run(id, text);
  res.status(201).json({ ok: true });
});

router.delete('/notes/:id', (req, res) => {
  db.prepare('DELETE FROM inbox_notes WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

router.get('/templates', (req, res) => res.json({ templates: db.prepare('SELECT * FROM inbox_templates ORDER BY name').all() }));

router.post('/templates', (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const body = String(req.body.body || '').trim().slice(0, 8000);
  if (!name || !body) return res.status(400).json({ error: 'Reikia pavadinimo ir teksto' });
  db.prepare('INSERT INTO inbox_templates (name, body) VALUES (?, ?)').run(name, body);
  res.status(201).json({ ok: true });
});

router.delete('/templates/:id', (req, res) => {
  db.prepare('DELETE FROM inbox_templates WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

router.get('/threads/:id', (req, res) => {
  const messages = threadMessages(req.params.id).filter(m => m.folder !== 'gone');
  if (!messages.length) return res.status(404).json({ error: 'Pokalbis nerastas' });
  const email = messages.map(m => (m.direction === 'in' ? triage.senderOf(m) : JSON.parse(m.to_list)[0]?.email?.toLowerCase())).find(Boolean) || '';
  const id = Number(req.params.id);
  const state = db.prepare('SELECT * FROM inbox_threads WHERE thread_id = ?').get(id) || { category: 'customer', priority: 'normal' };
  res.json({
    store_id: messages[0].store_id,
    state: { ...state, snoozed_until: state.snoozed_until > new Date().toISOString() ? state.snoozed_until : null },
    notes: db.prepare('SELECT * FROM inbox_notes WHERE thread_id = ? ORDER BY id').all(id),
    tasks: db.prepare('SELECT id, title, due_date, status FROM todos WHERE thread_id = ? ORDER BY id DESC').all(id),
    contact: {
      email,
      name: messages.find(m => m.direction === 'in')?.from_name || '',
      deals: db.prepare('SELECT id, description, status, amount, currency FROM custom_deals WHERE lower(customer_email) = ? ORDER BY id DESC LIMIT 10').all(email),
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

// POST /api/inbox/threads/:id/action  { action, value }
router.post('/threads/:id/action', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!threadExists(id)) return res.status(404).json({ error: 'Pokalbis nerastas' });
  if (!ACTIONS.includes(req.body.action)) return res.status(400).json({ error: 'Nežinomas veiksmas' });
  await apply(id, req.body.action, req.body.value);
  if (['spam', 'notspam', 'category'].includes(req.body.action)) triage.reclassifyAll();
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

// the dashboard lists the same conversations as the "Laukia atsakymo" section
router.awaiting = store => summaries(store).filter(awaitingUs)
  .map(t => ({ ...describe(t), from: db.prepare("SELECT lower(from_email) AS e FROM inbox_messages WHERE thread_id = ? AND direction = 'in' LIMIT 1").get(t.thread_id)?.e }));

module.exports = router;
