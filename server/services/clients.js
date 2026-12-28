'use strict';

// Client profiles built from the records already held: shop orders, B2B payments,
// pipeline work, quotations, email and tasks. Nothing is copied into the client row.
const db = require('../database');

const VOID = ['cancelled', 'refunded', 'failed'];
const OWING_STAGES = ['accepted', 'deposit', 'production', 'delivered', 'final_payment'];
const lower = v => String(v || '').trim().toLowerCase();
const emailsOf = c => [...new Set([c.email, ...String(c.alt_emails || '').split(',')].map(lower).filter(Boolean))];
const round = n => Math.round(n * 100) / 100;
const holes = list => list.map(() => '?').join(',');

/** Everything bought or owed, per address. */
function moneyByEmail(toEur) {
  const map = new Map();
  const at = email => {
    if (!map.has(email)) map.set(email, { orders: 0, paid: 0, spent: 0, outstanding: 0, last: null });
    return map.get(email);
  };
  const add = (email, { amount, currency, date, paid, owed = amount }) => {
    const m = at(email);
    m.orders++;
    if (paid) { m.paid++; m.spent += toEur(amount, currency) ?? 0; }
    else m.outstanding += toEur(owed, currency) ?? 0;
    if (date && (!m.last || date > m.last)) m.last = date;
  };
  for (const o of db.prepare(`SELECT customer_email, status, total, currency, date_created,
      CASE WHEN json_valid(data) THEN json_extract(data, '$.date_paid') END AS date_paid
      FROM orders_cache WHERE (hidden IS NULL OR hidden = 0) AND customer_email != ''`).all()) {
    if (VOID.includes(o.status)) continue;
    add(lower(o.customer_email), { amount: Number(o.total) || 0, currency: o.currency, date: o.date_created, paid: !!o.date_paid || o.status === 'completed' });
  }
  const sheet = db.prepare("SELECT customer_email, amount, currency, order_date, status FROM b2b_orders WHERE status != 'cancelled' AND COALESCE(customer_email, '') != ''").all();
  for (const o of sheet) add(lower(o.customer_email), { amount: o.amount, currency: o.currency, date: o.order_date, paid: o.status === 'paid' });
  // a finished opportunity whose payment is already in b2b_orders is counted once
  const used = new Set();
  for (const d of db.prepare("SELECT customer_email, amount, paid_amount, currency, deal_date, stage FROM custom_deals WHERE COALESCE(customer_email, '') != ''").all()) {
    const email = lower(d.customer_email);
    if (d.stage === 'done' && d.amount > 0) {
      const twin = sheet.findIndex((o, i) => !used.has(i) && lower(o.customer_email) === email && Math.abs(o.amount - d.amount) < 0.01
        && Math.abs(Date.parse(o.order_date) - Date.parse(d.deal_date)) <= 45 * 86400000);
      if (twin >= 0) used.add(twin);
      else add(email, { amount: d.amount, currency: d.currency, date: d.deal_date, paid: true });
    } else if (OWING_STAGES.includes(d.stage)) {
      at(email).outstanding += toEur(Math.max(0, d.amount - (d.paid_amount || 0)), d.currency || 'EUR') ?? 0;
    }
  }
  return map;
}

function summarise(client, money) {
  const total = { order_count: 0, paid_count: 0, total_spent: 0, outstanding: 0, last_order: null };
  for (const email of emailsOf(client)) {
    const m = money.get(email);
    if (!m) continue;
    total.order_count += m.orders;
    total.paid_count += m.paid;
    total.total_spent += m.spent;
    total.outstanding += m.outstanding;
    if (m.last && (!total.last_order || m.last > total.last_order)) total.last_order = m.last;
  }
  total.total_spent = round(total.total_spent);
  total.outstanding = round(total.outstanding);
  return total;
}

const SEGMENTS = {
  repeat: c => c.paid_count >= 2,
  single: c => c.paid_count === 1,
  none: c => c.paid_count === 0,
  owing: c => c.outstanding > 0,
  inactive: (c, yearAgo) => !!c.last_order && c.last_order.slice(0, 10) < yearAgo,
};

function list({ type, search, country, segment } = {}, toEur) {
  const all = db.prepare('SELECT * FROM clients ORDER BY name COLLATE NOCASE').all();
  const money = moneyByEmail(toEur);
  const yearAgo = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const q = lower(search);
  const clients = all
    .filter(c => (!type || type === 'all' || c.type === type) && (!country || c.country === country)
      && (!q || lower([c.name, c.company, c.email, c.alt_emails, c.phone].join(' ')).includes(q)))
    .map(c => ({ ...c, ...summarise(c, money) }))
    .filter(c => !SEGMENTS[segment] || SEGMENTS[segment](c, yearAgo));
  return {
    clients,
    countries: [...new Set(all.map(c => c.country).filter(Boolean))].sort(),
    stats: { total: all.length, b2b: all.filter(c => c.type === 'b2b').length, b2c: all.filter(c => c.type === 'b2c').length },
  };
}

/** By client id, or by address for someone who has no client row yet. */
function profile({ id, email }, toEur) {
  const wanted = lower(email);
  const client = id ? db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(id))
    : wanted ? db.prepare("SELECT * FROM clients WHERE lower(email) = ? OR instr(',' || alt_emails || ',', ?) > 0").get(wanted, `,${wanted},`) : null;
  if (!client && !wanted) return null;
  const who = client || { email: wanted, name: '' };
  const emails = emailsOf(who);
  const q = (sql, ...args) => (emails.length ? db.prepare(sql.replace('??', holes(emails))).all(...emails, ...args) : []);
  const orders = q(`SELECT store_id, order_id, customer_name, status, total, currency, date_created FROM orders_cache
    WHERE (hidden IS NULL OR hidden = 0) AND lower(customer_email) IN (??) ORDER BY date_created DESC LIMIT 100`);
  const b2bOrders = q("SELECT id, description, amount, currency, order_date, status FROM b2b_orders WHERE status != 'cancelled' AND lower(customer_email) IN (??) ORDER BY order_date DESC");
  const deals = q('SELECT id, description, stage, amount, paid_amount, currency FROM custom_deals WHERE lower(customer_email) IN (??) ORDER BY id DESC');
  const quotes = emails.length || deals.length ? db.prepare('SELECT id, number, status, deal_id, data FROM quotes ORDER BY id DESC').all()
    .filter(r => deals.some(d => d.id === r.deal_id) || emails.includes(lower(JSON.parse(r.data).customer_email)))
    .map(({ data, ...r }) => r) : [];
  if (!client) who.name = orders[0]?.customer_name || wanted;
  return {
    client: { ...who, ...summarise(who, moneyByEmail(toEur)) },
    orders, b2bOrders, deals, quotes,
    threads: q(`SELECT thread_id, subject, MAX(date) AS date FROM inbox_messages
      WHERE folder != 'gone' AND thread_id IS NOT NULL AND lower(from_email) IN (??) GROUP BY thread_id ORDER BY date DESC LIMIT 20`),
    tasks: q('SELECT id, title, due_date, status FROM todos WHERE lower(customer_email) IN (??) ORDER BY id DESC LIMIT 30'),
  };
}

// ── duplicates ──────────────────────────────────────────────────────────────
const KEYS = [
  ['Tas pats telefonas', c => { const d = String(c.phone || '').replace(/\D/g, ''); return d.length >= 7 ? d.slice(-8) : ''; }],
  ['Tas pats vardas ir pavardė', c => { const n = lower(c.name).replace(/\s+/g, ' '); return n.includes(' ') ? n : ''; }],
  ['Ta pati įmonė', c => lower(c.company)],
  ['Tas pats el. paštas', c => lower(c.email)],
];

/** Possible duplicates for a person to judge; nothing is merged by itself. */
function duplicates() {
  const all = db.prepare('SELECT * FROM clients ORDER BY id').all();
  const dismissed = new Set(db.prepare('SELECT a, b FROM client_not_duplicates').all().map(r => `${r.a}:${r.b}`));
  const seen = new Set();
  const pairs = [];
  for (const [reason, key] of KEYS) {
    const groups = new Map();
    for (const c of all) {
      const k = key(c);
      if (k) groups.set(k, [...(groups.get(k) || []), c]);
    }
    for (const g of groups.values()) {
      for (let i = 1; i < g.length; i++) {
        const id = `${g[0].id}:${g[i].id}`;
        if (seen.has(id) || dismissed.has(id)) continue;
        seen.add(id);
        pairs.push({ reason, a: g[0], b: g[i] });
      }
    }
  }
  return pairs;
}

const dismiss = (a, b) => db.prepare('INSERT OR IGNORE INTO client_not_duplicates (a, b) VALUES (?, ?)')
  .run(Math.min(a, b), Math.max(a, b));

/** Keep one record; the other is stored in client_merges and its address stays linked. */
const merge = db.transaction((keepId, removeId) => {
  const get = id => db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(id));
  const keep = get(keepId);
  const gone = get(removeId);
  if (!keep || !gone || keep.id === gone.id) return { error: 'Klientai nerasti' };
  db.prepare('INSERT INTO client_merges (kept_id, removed) VALUES (?, ?)').run(keep.id, JSON.stringify(gone));
  db.prepare('DELETE FROM clients WHERE id = ?').run(gone.id);
  const next = {};
  for (const f of ['name', 'company', 'email', 'phone', 'address', 'country', 'company_code', 'vat_code']) next[f] = keep[f] || gone[f];
  next.type = keep.type === 'b2b' || gone.type === 'b2b' ? 'b2b' : keep.type;
  next.notes = [keep.notes, gone.notes].filter(Boolean).join('\n');
  next.alt_emails = [...new Set([...emailsOf(keep), ...emailsOf(gone)])].filter(e => e !== lower(next.email)).join(',');
  db.prepare(`UPDATE clients SET ${Object.keys(next).map(k => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...next, id: keep.id });
  return { id: keep.id };
});

module.exports = { list, profile, duplicates, dismiss, merge };
