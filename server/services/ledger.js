'use strict';

// The only place revenue, VAT and expenses are derived. Every dashboard figure,
// list and export is built from these rows.
//   received revenue: WooCommerce completed/processing (less refunds), paid B2B
//                     rows from the sheet, won deals and manual income
//   outstanding:      WooCommerce on-hold/pending and B2B awaiting payment
const fx = require('./fx');
const STORES = require('../../public/js/stores');

const VAT_DEFAULT = 21;
const PAID_STATUSES = ['completed', 'processing'];
const UNPAID_STATUSES = ['on-hold', 'pending'];

const inclusiveVat = (gross, rate) => gross * rate / (100 + rate);

function refundedTotal(order) {
  return (order.refunds || []).reduce((s, r) => s + Math.abs(parseFloat(r.total) || 0), 0);
}

/** Gross and VAT of a WooCommerce order after refunds, in the order's currency. */
function wcAmounts(totalRaw, data) {
  let order = {};
  try { order = JSON.parse(data || '{}'); } catch {}
  const total = parseFloat(totalRaw) || 0;
  const gross = Math.max(0, total - refundedTotal(order));
  const tax = parseFloat(order.total_tax) || 0;
  // Orders without recorded tax are treated as 21% VAT inclusive
  const estimated = !(tax > 0 && total > 0);
  const vat = estimated ? inclusiveVat(gross, VAT_DEFAULT) : tax * (gross / total);
  return { gross, vat, estimated, refunded: total - gross };
}

function row(rate, base, gross, vat, currency) {
  const amountEUR = fx.toEur(gross, currency, rate);
  const vatEUR = fx.toEur(vat, currency, rate);
  return { ...base, amount: gross, currency, amountEUR, vatEUR, netEUR: amountEUR - vatEUR };
}

function wcRows(db, rate, from, to) {
  const rows = db.prepare(`
    SELECT store_id, order_id, customer_name, status, total, currency, date_created, data
    FROM orders_cache
    WHERE (hidden IS NULL OR hidden = 0) AND substr(date_created, 1, 10) BETWEEN ? AND ?
      AND status IN ('completed','processing','on-hold','pending')
  `).all(from, to);
  return rows.map(o => {
    const a = wcAmounts(o.total, o.data);
    return row(rate, {
      id: `wc-${o.store_id}-${o.order_id}`, type: 'income', source: 'woocommerce',
      store_id: o.store_id, storeKey: o.store_id, reference_id: String(o.order_id),
      description: `#${o.order_id} — ${o.customer_name || ''}`.replace(/ — $/, ''),
      category: 'Pardavimai', notes: o.status, entry_date: o.date_created.slice(0, 10),
      paid: PAID_STATUSES.includes(o.status), isOrder: true, estimatedVat: a.estimated,
    }, a.gross, a.vat, o.currency);
  }).filter(r => r.amount > 0 && (PAID_STATUSES.includes(r.notes) || UNPAID_STATUSES.includes(r.notes)));
}

function b2bRows(db, rate, from, to) {
  return db.prepare(`
    SELECT * FROM b2b_orders WHERE status IN ('paid','pending') AND order_date BETWEEN ? AND ?
  `).all(from, to).map(o => row(rate, {
    id: `b2b-${o.id}`, type: 'income', source: 'b2b', store_id: 'b2b', storeKey: 'b2b',
    reference_id: String(o.id), description: o.customer_name, category: 'Pardavimai',
    notes: o.has_invoice ? 'SF išrašyta' : '', entry_date: o.order_date,
    paid: o.status === 'paid', isOrder: true,
  }, o.amount, inclusiveVat(o.amount, o.vat_rate ?? VAT_DEFAULT), o.currency || 'EUR'));
}

function dealRows(db, rate, from, to) {
  // A won deal that already appears as a B2B payment in the sheet is the same money
  const used = new Set();
  const match = db.prepare(`
    SELECT id FROM b2b_orders
    WHERE status = 'paid' AND ABS(amount - ?) < 0.005 AND ABS(julianday(order_date) - julianday(?)) <= 45
  `);
  return db.prepare(`
    SELECT * FROM custom_deals
    WHERE status = 'won' AND amount > 0 AND COALESCE(deal_date, substr(created_at, 1, 10)) BETWEEN ? AND ?
  `).all(from, to).filter(d => {
    const date = d.deal_date || d.created_at.slice(0, 10);
    const twin = match.all(d.amount, date).find(m => !used.has(m.id));
    if (twin) used.add(twin.id);
    return !twin;
  }).map(d => row(rate, {
    id: `deal-${d.id}`, type: 'income', source: 'sandoriai', store_id: d.store_id, storeKey: d.store_id,
    reference_id: String(d.id), description: d.description ? `${d.customer_name} — ${d.description}` : d.customer_name,
    category: 'Pardavimai', notes: '', entry_date: d.deal_date || d.created_at.slice(0, 10),
    paid: true, isOrder: true,
  }, d.amount, inclusiveVat(d.amount, VAT_DEFAULT), d.currency || 'EUR'));
}

function entryRows(db, rate, from, to) {
  // Older woocommerce / sandoriai / b2b / sheet-income rows are history only
  return db.prepare(`
    SELECT * FROM accounting_entries
    WHERE excluded_at IS NULL AND entry_date BETWEEN ? AND ?
      AND (type = 'expense' OR source = 'manual')
  `).all(from, to).map(e => {
    const expense = e.type === 'expense';
    const isVatPayment = expense && e.category === 'Mokesčiai' && /PVM/i.test(e.description || '');
    return row(rate, {
      ...e, storeKey: e.store_id || '', paid: true, isOrder: false, isVatPayment,
      deletable: e.source === 'manual',
    }, e.amount, expense ? 0 : inclusiveVat(e.amount, VAT_DEFAULT), e.currency || 'EUR');
  });
}

function getRows(db, rate, from, to) {
  return [
    ...wcRows(db, rate, from, to), ...b2bRows(db, rate, from, to),
    ...dealRows(db, rate, from, to), ...entryRows(db, rate, from, to),
  ].sort((a, b) => b.entry_date.localeCompare(a.entry_date));
}

function summarize(rows) {
  const t = { incomeEUR: 0, vatEUR: 0, netIncomeEUR: 0, expensesEUR: 0, vatPaidEUR: 0, outstandingEUR: 0, orderCount: 0, orderIncomeEUR: 0 };
  for (const r of rows) {
    if (r.type === 'expense') {
      // paying VAT to the state is not an operating cost: revenue is already counted without it
      if (r.isVatPayment) t.vatPaidEUR += r.amountEUR;
      else t.expensesEUR += r.amountEUR;
    } else if (!r.paid) {
      t.outstandingEUR += r.amountEUR;
    } else {
      t.incomeEUR += r.amountEUR;
      t.vatEUR += r.vatEUR;
      t.netIncomeEUR += r.netEUR;
      if (r.isOrder) { t.orderCount++; t.orderIncomeEUR += r.amountEUR; }
    }
  }
  t.profitEUR = t.netIncomeEUR - t.expensesEUR;
  t.profitMarginPct = t.netIncomeEUR > 0 ? (t.profitEUR / t.netIncomeEUR) * 100 : 0;
  t.roiPct = t.expensesEUR > 0 ? (t.profitEUR / t.expensesEUR) * 100 : null;
  t.avgOrderEUR = t.orderCount > 0 ? t.orderIncomeEUR / t.orderCount : 0;
  return t;
}

const SALES_KEYS = [...STORES.map(s => s.id), 'b2b'];

module.exports = { getRows, summarize, wcAmounts, STORES, SALES_KEYS };
