'use strict';

// B2B opportunities. Three things are kept apart: the sales stage (custom_deals.stage),
// production (the linked Gamyba card) and payment (paid_amount against amount).
// `status` is derived from the stage so revenue rules stay as they were: only a
// finished and fully paid opportunity is "won".
const db = require('../database');

const STAGES = [
  ['new', 'Nauja užklausa', 'lead'], ['qualified', 'Kvalifikuota užklausa', 'lead'], ['preparing', 'Ruošiamas pasiūlymas', 'lead'],
  ['sent', 'Pasiūlymas išsiųstas', 'quoted'], ['followup', 'Reikia susisiekti', 'quoted'], ['negotiating', 'Derybos', 'negotiating'],
  ['accepted', 'Pasiūlymas priimtas', 'negotiating'], ['deposit', 'Laukiama avanso', 'negotiating'], ['production', 'Gaminama', 'negotiating'],
  ['delivered', 'Pristatyta', 'negotiating'], ['final_payment', 'Laukiama galutinio apmokėjimo', 'negotiating'],
  ['done', 'Užbaigta', 'won'], ['lost', 'Prarasta', 'lost'],
].map(([id, label, status]) => ({ id, label, status }));

const BY_ID = Object.fromEntries(STAGES.map(s => [s.id, s]));
const ORDER = STAGES.map(s => s.id);
const CAN_PRODUCE = ORDER.slice(ORDER.indexOf('accepted'), ORDER.indexOf('lost'));

const text = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
const money = v => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 && n <= 1e8 ? Math.round(n * 100) / 100 : null; };
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());

const event = (dealId, kind, body) => db.prepare('INSERT INTO deal_events (deal_id, kind, body) VALUES (?, ?, ?)').run(dealId, kind, body);
const row = id => db.prepare('SELECT * FROM custom_deals WHERE id = ?').get(Number(id) || 0);
const card = id => db.prepare("SELECT id, stage, due_date FROM production_queue WHERE store_id = 'b2b' AND order_id = ?").get(`deal-${id}`);

function hydrate(d) {
  const net = d.amount / (1 + (d.vat_rate ?? 21) / 100);
  const paid = d.paid_amount || 0;
  return {
    ...d,
    stage: BY_ID[d.stage] ? d.stage : 'new',
    balance: Math.max(0, Math.round((d.amount - paid) * 100) / 100),
    payment: d.amount > 0 && paid >= d.amount - 0.005 ? 'paid' : paid > 0 ? 'deposit' : 'none',
    contribution: d.expected_cost != null && d.amount > 0 ? Math.round((net - d.expected_cost) * 100) / 100 : null,
    production: card(d.id) || null,
  };
}

/** Editable fields present in the request; absent ones are left alone. */
function read(input) {
  const out = {};
  const strings = { customer_name: 200, customer_email: 200, customer_phone: 60, company: 200, description: 1000, requirements: 4000, dimensions: 500, inquiry: 8000, notes: 4000, lost_reason: 300 };
  for (const [k, max] of Object.entries(strings)) if (input[k] !== undefined) out[k] = text(input[k], max);
  for (const k of ['amount', 'paid_amount', 'deposit_amount', 'expected_cost', 'vat_rate']) {
    if (input[k] === undefined) continue;
    const n = money(input[k]);
    if (n == null && String(input[k] ?? '').trim() !== '') return { error: 'Netinkama suma' };
    out[k] = n ?? (k === 'expected_cost' ? null : k === 'vat_rate' ? 21 : 0);
  }
  if (input.follow_up !== undefined) out.follow_up = isDate(input.follow_up) ? input.follow_up : '';
  if (input.deal_date !== undefined) out.deal_date = isDate(input.deal_date) ? input.deal_date : '';
  if (input.currency !== undefined) out.currency = ['EUR', 'DKK', 'GBP'].includes(input.currency) ? input.currency : 'EUR';
  if (input.store_id !== undefined) out.store_id = text(input.store_id, 40) || 'custom';
  if (input.stage !== undefined) {
    if (!BY_ID[input.stage]) return { error: 'Netinkamas etapas' };
    out.stage = input.stage;
  }
  return { fields: out };
}

/** A follow-up date is one open task, so the usual task reminders apply. */
function syncFollowUp(d) {
  const open = db.prepare("SELECT id, due_date FROM todos WHERE deal_id = ? AND category = 'B2B sekimas' AND status = 'pending'").get(d.id);
  const wanted = !['done', 'lost'].includes(d.stage) && d.follow_up;
  if (!wanted) {
    if (open) db.prepare("UPDATE todos SET status = 'completed', completed_at = datetime('now') WHERE id = ?").run(open.id);
  } else if (!open) {
    db.prepare(`INSERT INTO todos (title, due_date, status, category, deal_id, store_id, customer_email, remind)
      VALUES (?, ?, 'pending', 'B2B sekimas', ?, 'b2b', ?, 1)`).run(`Susisiekti: ${d.customer_name}`, d.follow_up, d.id, d.customer_email || '');
  } else if (open.due_date !== d.follow_up) {
    db.prepare('UPDATE todos SET due_date = ?, reminded_at = NULL, overdue_reminded_at = NULL WHERE id = ?').run(d.follow_up, open.id);
  }
}

const save = db.transaction((id, input) => {
  const before = id ? row(id) : null;
  const { fields, error } = read(input);
  if (error) return { error };
  const next = { stage: 'new', amount: 0, paid_amount: 0, ...before, ...fields };
  if (!next.customer_name) return { error: 'Įrašykite klientą' };
  if (!next.description) return { error: 'Trumpai aprašykite projektą' };
  if (next.stage === 'lost' && !next.lost_reason) return { error: 'Nurodykite, kodėl prarasta' };
  if (next.stage === 'done' && before?.stage !== 'done') {
    if (!(next.amount > 0 && next.paid_amount >= next.amount - 0.005)) return { error: 'Užbaigti galima tik visiškai apmokėtą: įrašykite gautą sumą' };
    fields.deal_date = input.deal_date && isDate(input.deal_date) && input.deal_date !== before?.deal_date ? input.deal_date : today();
  }
  if (fields.stage || !before) fields.status = BY_ID[next.stage].status;

  if (!before) {
    Object.assign(fields, { stage: next.stage, deal_date: fields.deal_date || today(), store_id: fields.store_id || 'custom' });
    if (input.thread_id) {
      fields.thread_id = Number(input.thread_id) || null;
      fields.inquiry ||= db.prepare("SELECT body_text FROM inbox_messages WHERE thread_id = ? AND direction = 'in' ORDER BY date LIMIT 1").get(fields.thread_id)?.body_text?.slice(0, 8000) || '';
    }
    const keys = Object.keys(fields);
    id = db.prepare(`INSERT INTO custom_deals (${keys.join(', ')}) VALUES (${keys.map(k => `@${k}`).join(', ')})`).run(fields).lastInsertRowid;
    event(id, 'created', `Sukurta: ${BY_ID[next.stage].label}`);
  } else if (Object.keys(fields).length) {
    db.prepare(`UPDATE custom_deals SET ${Object.keys(fields).map(k => `${k} = @${k}`).join(', ')}, updated_at = datetime('now') WHERE id = @id`).run({ ...fields, id });
    if (fields.stage && fields.stage !== before.stage) {
      event(id, 'stage', `${BY_ID[before.stage]?.label || before.stage} → ${BY_ID[fields.stage].label}${fields.stage === 'lost' ? ` (${next.lost_reason})` : ''}`);
      if (fields.stage === 'lost') db.prepare("UPDATE production_queue SET stage = 'atsaukta', updated_at = datetime('now') WHERE store_id = 'b2b' AND order_id = ?").run(`deal-${id}`);
    }
    for (const [k, label] of [['amount', 'Suma'], ['paid_amount', 'Gauta suma']]) {
      if (k in fields && fields[k] !== (before[k] || 0)) event(id, 'money', `${label}: ${before[k] || 0} → ${fields[k]}`);
    }
  }
  const saved = row(id);
  syncFollowUp(saved);
  return { deal: hydrate(saved) };
});

/** Move forward only; used when a linked quotation is sent or accepted. */
function advance(id, stage) {
  const d = row(id);
  if (!d || ['done', 'lost'].includes(d.stage) || ORDER.indexOf(stage) <= ORDER.indexOf(d.stage)) return;
  save(d.id, { stage });
}

/** One Gamyba card per opportunity. Creates no order and no money record. */
const toProduction = db.transaction(id => {
  const d = row(id);
  if (!d) return { error: 'Nerasta' };
  if (card(d.id)) return { card: card(d.id), existed: true };
  if (!CAN_PRODUCE.includes(d.stage)) return { error: 'Į gamybą perduodama tik priėmus pasiūlymą' };
  const due = new Date(`${today()}T12:00:00Z`);
  due.setUTCDate(due.getUTCDate() + 14);
  db.prepare(`INSERT INTO production_queue (order_id, store_id, order_number, product_name, product_size, customer_name, country, country_flag, due_date, stage)
    VALUES (?, 'b2b', ?, ?, ?, ?, 'LT', 'B2B', ?, 'gauta')`).run(`deal-${d.id}`, `B2B-D${d.id}`, d.description, d.dimensions || d.size || '', d.customer_name, due.toISOString().slice(0, 10));
  event(d.id, 'production', 'Perduota į gamybą');
  return { card: card(d.id) };
});

function detail(id) {
  const d = row(id);
  if (!d) return null;
  const email = (d.customer_email || '').toLowerCase();
  return {
    deal: hydrate(d),
    events: db.prepare('SELECT kind, body, created_at FROM deal_events WHERE deal_id = ? ORDER BY id DESC LIMIT 100').all(d.id),
    threads: db.prepare(`SELECT thread_id, store_id, subject, MAX(date) AS date FROM inbox_messages
      WHERE folder != 'gone' AND thread_id IS NOT NULL AND (thread_id = ? OR (? != '' AND (lower(from_email) = ? OR lower(to_list) LIKE ?)))
      GROUP BY thread_id ORDER BY date DESC LIMIT 15`).all(d.thread_id || -1, email, email, `%${email}%`),
    quotes: db.prepare('SELECT id, number, status, version FROM quotes WHERE deal_id = ? ORDER BY id DESC').all(d.id),
    tasks: db.prepare('SELECT id, title, due_date, status FROM todos WHERE deal_id = ? ORDER BY id DESC').all(d.id),
  };
}

/** toEur(amount, currency) converts; an amount with no rate is counted, not guessed. */
function list(toEur) {
  const deals = db.prepare('SELECT * FROM custom_deals ORDER BY COALESCE(updated_at, created_at) DESC, id DESC').all().map(hydrate);
  const open = deals.filter(d => !['done', 'lost'].includes(d.stage));
  const eur = (d, n) => toEur(n, d.currency || 'EUR') ?? 0;
  const lost = {};
  for (const d of deals) if (d.stage === 'lost') lost[d.lost_reason || 'Nenurodyta'] = (lost[d.lost_reason || 'Nenurodyta'] || 0) + 1;
  return {
    stages: STAGES.map(({ id, label }) => ({ id, label })),
    deals,
    summary: {
      openCount: open.length,
      pipelineEUR: open.reduce((n, d) => n + eur(d, d.amount), 0),
      contributionEUR: open.reduce((n, d) => n + (d.contribution == null ? 0 : eur(d, d.contribution)), 0),
      withoutCost: open.filter(d => d.contribution == null).length,
      outstandingEUR: deals.filter(d => ['accepted', 'deposit', 'production', 'delivered', 'final_payment'].includes(d.stage)).reduce((n, d) => n + eur(d, d.balance), 0),
      followUpsDue: open.filter(d => d.follow_up && d.follow_up <= today()).length,
      awaitingAnswer: open.filter(d => ['sent', 'followup'].includes(d.stage)).length,
      lost,
    },
  };
}

module.exports = { STAGES, save, advance, toProduction, detail, list, hydrate, row, event, today };
