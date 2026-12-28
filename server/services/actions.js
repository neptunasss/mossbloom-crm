'use strict';

// The dashboard's to-do list: what needs a person today, each item with a link to
// the record and each group with a link to its filtered page. Not tied to the period filter.
const db = require('../database');
const monitor = require('./monitor');
const jobs = require('./jobs');
const inbox = require('../routes/inbox');
const STORES = require('../../public/js/stores');

const SHOWN = 30;
const storeName = id => STORES.find(s => s.id === id)?.name || (id === 'b2b' ? 'B2B' : id || '');
const lower = v => String(v || '').toLowerCase();
const eur = (n, currency = 'EUR') => new Intl.NumberFormat('lt-LT', { style: 'currency', currency: currency || 'EUR' }).format(Number(n) || 0);
const join = (...parts) => parts.filter(Boolean).join(' · ');
const addDays = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);

const CHECK_LABEL = { website: 'svetainė', api: 'WooCommerce API', orders: 'užsakymų sinchronizavimas', email: 'el. paštas', mail_sync: 'laiškų sinchronizavimas' };
const JOB_LABEL = { 'sheets-sync': 'Google Sheets sinchronizavimas', 'database-backup': 'Atsarginė kopija', 'exchange-rates': 'Valiutų kursai', 'catalog-sync': 'Produktų sinchronizavimas' };

/** ledgerRows are all-time, so unclassified spending matches the accounting page's full list. */
function actions({ today, store = '', ledgerRows }) {
  const q = (sql, ...args) => db.prepare(sql).all(...args);
  const mine = list => (store ? list.filter(x => x.store_id === store) : list);
  const out = [];
  const add = (id, label, tone, all, list, map) => out.push({ id, label, tone, all, count: list.length, items: list.slice(0, SHOWN).map(map) });

  const awaiting = inbox.awaiting(store);
  const mailItem = t => ({ title: t.subject || '(be temos)', sub: join(t.who, storeName(t.store_id), t.date.slice(0, 10)), link: { view: 'mail', thread: t.id } });
  add('replies', 'Klientai laukia atsakymo', 'bad', { view: 'mail', mailView: 'awaiting' }, awaiting, mailItem);

  const deals = q('SELECT id, store_id, customer_name, customer_email, company, description, stage, amount, paid_amount, currency, follow_up, thread_id, created_at FROM custom_deals ORDER BY id DESC');
  const dealItem = d => ({
    title: d.company || d.customer_name, sub: join(d.description, d.amount ? eur(d.amount, d.currency) : ''), link: { view: 'deals', deal: d.id },
  });
  const known = new Set(deals.flatMap(d => [d.thread_id && `t${d.thread_id}`, lower(d.customer_email)]).filter(Boolean));
  const fresh = [
    ...(!store || store === 'b2b' ? deals.filter(d => d.stage === 'new') : []).map(dealItem),
    ...awaiting.filter(t => ['b2b', 'custom'].includes(t.category) && !known.has(`t${t.id}`) && !known.has(lower(t.from))).map(mailItem),
  ];
  add('inquiries', 'Naujos verslo užklausos', 'warn', { view: 'deals', dealFilter: 'new' }, fresh, x => x);

  const b2b = !store || store === 'b2b' ? deals : [];
  add('quotes', 'Laukia atsakymo į pasiūlymą', 'warn', { view: 'deals', dealFilter: 'awaiting' },
    b2b.filter(d => ['sent', 'followup', 'negotiating'].includes(d.stage)), dealItem);

  const tasks = mine(q("SELECT id, store_id, title, due_date, assignee FROM todos WHERE status = 'pending' AND due_date != '' AND due_date <= ? ORDER BY due_date", today));
  add('followups', 'Priminimai ir užduotys', 'bad', { view: 'todos', todoStatus: 'active' }, tasks,
    t => ({ title: t.title, sub: join(`terminas ${t.due_date}`, t.assignee), link: { view: 'todos', todo: t.id } }));

  const cards = mine(q("SELECT id, store_id, order_number, product_name, customer_name, due_date, stage FROM production_queue WHERE stage IN ('gauta', 'laukia', 'gaminama', 'paruosta') ORDER BY COALESCE(NULLIF(due_date, ''), '9999'), id"));
  const cardItem = c => ({
    title: join(c.order_number, c.product_name), sub: join(c.customer_name, storeName(c.store_id), c.due_date ? `terminas ${c.due_date}` : 'be termino'),
    link: { view: 'production', card: c.id },
  });
  add('waiting', 'Laukia gamybos', '', { view: 'production', productionFlag: 'waiting' }, cards.filter(c => c.stage === 'gauta' || c.stage === 'laukia'), cardItem);
  const soon = addDays(today, 7);
  const due = cards.filter(c => c.due_date && c.due_date <= soon);
  const late = due.filter(c => c.due_date < today).length;
  add('deadlines', late ? `Gamybos terminai (vėluoja ${late})` : 'Gamybos terminai per 7 d.', late ? 'bad' : 'warn',
    { view: 'production', ...(late ? { productionFlag: 'late' } : {}) }, due, cardItem);

  const owing = [
    ...b2b.filter(d => ['accepted', 'deposit', 'production', 'delivered', 'final_payment'].includes(d.stage) && d.amount - (d.paid_amount || 0) > 0.004)
      .map(d => ({ title: d.company || d.customer_name, sub: join('B2B', `liko ${eur(d.amount - (d.paid_amount || 0), d.currency)}`), link: { view: 'deals', deal: d.id } })),
    ...mine(q("SELECT store_id, order_id, customer_name, total, currency FROM orders_cache WHERE status = 'on-hold' AND (hidden IS NULL OR hidden = 0) ORDER BY date_created DESC"))
      .map(o => ({ title: `#${o.order_id} ${o.customer_name || ''}`, sub: join(storeName(o.store_id), eur(o.total, o.currency)), link: { view: 'orders', search: String(o.order_id) } })),
    ...mine(q("SELECT store_id, invoice_number, buyer_name, total, due_date FROM invoices WHERE status = 'sent' ORDER BY due_date"))
      .map(i => ({ title: join(i.invoice_number, i.buyer_name), sub: join('Sąskaita', eur(i.total), i.due_date && `iki ${i.due_date}`), link: { view: 'invoices' } })),
  ];
  add('payments', 'Laukiami mokėjimai', 'warn', { view: 'orders', payment: 'unpaid' }, owing, x => x);

  const loose = ledgerRows.filter(r => r.type === 'expense' && r.biz === 'unclassified' && (!store || r.storeKey === store))
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date));
  add('expenses', 'Neklasifikuotos išlaidos', 'warn', { view: 'accounting', accountingTab: 'unclassified' }, loose,
    r => ({ title: r.sheetType || r.description || r.category || 'Išlaida', sub: join(r.entry_date, eur(r.amountEUR)), link: { view: 'accounting', accountingTab: 'unclassified' } }));

  const broken = monitor.overview().filter(s => !store || s.id === store).flatMap(s => Object.entries(CHECK_LABEL)
    .filter(([key]) => ['failed', 'stale'].includes(s.checks[key].state))
    .map(([key, label]) => ({ title: `${s.name}: ${label}`, sub: s.checks[key].note || 'Duomenys pasenę', link: { view: 'stores' } })));
  for (const j of jobs.status()) {
    if (!j.ok && JOB_LABEL[j.job]) broken.push({ title: JOB_LABEL[j.job], sub: j.detail, link: { view: 'stores' } });
  }
  add('failures', 'Integracijų gedimai', 'bad', { view: 'stores' }, broken, x => x);

  return out;
}

module.exports = { actions };
