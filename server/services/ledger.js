'use strict';

// The only place revenue, VAT and expenses are derived. Every dashboard figure,
// list and export is built from these rows.
//   received revenue: WooCommerce completed/processing (less refunds), paid B2B
//                     rows from the sheet, won deals and manual income
//   outstanding:      WooCommerce on-hold/pending and B2B awaiting payment
const fx = require('./fx');
const STORES = require('../../public/js/stores');
const classification = require('./classification');
const margins = require('./margins');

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
  // A zero rate the shop actually applied (or a VAT-exempt buyer) is real zero VAT.
  // An order with no tax lines at all has no VAT recorded: it is estimated at 21% inclusive.
  const zeroRated = !(tax > 0) && ((order.tax_lines || []).length > 0
    || (order.meta_data || []).some(m => /is_vat_exempt$/.test(m.key) && m.value === 'yes'));
  const estimated = !zeroRated && !(tax > 0 && total > 0);
  const vat = estimated ? inclusiveVat(gross, VAT_DEFAULT) : total > 0 ? tax * (gross / total) : 0;
  return { gross, vat, estimated, vatSource: estimated ? 'estimated' : zeroRated ? 'zero' : 'shop', refunded: total - gross, items: order.line_items || [] };
}

function row(rate, base, gross, vat, currency) {
  const converted = fx.toEur(gross, currency, rate, base.entry_date);
  const amountEUR = converted ?? 0;
  const vatEUR = fx.toEur(vat, currency, rate, base.entry_date) ?? 0;
  return { ...base, amount: gross, currency, amountEUR, vatEUR, netEUR: amountEUR - vatEUR, unconverted: converted == null };
}

// Estimated direct material cost of a sale: revenue without VAT × (1 − margin)
function withCost(r, marginPct) {
  return { ...r, marginPct, cogsEUR: r.netEUR * (1 - marginPct / 100) };
}

function wcRows(db, rate, from, to, marginFor) {
  const rows = db.prepare(`
    SELECT store_id, order_id, customer_name, status, total, currency, date_created, data
    FROM orders_cache
    WHERE (hidden IS NULL OR hidden = 0) AND substr(date_created, 1, 10) BETWEEN ? AND ?
      AND status IN ('completed','processing','on-hold','pending')
  `).all(from, to);
  return rows.map(o => {
    const a = wcAmounts(o.total, o.data);
    return withCost(row(rate, {
      id: `wc-${o.store_id}-${o.order_id}`, type: 'income', source: 'woocommerce',
      store_id: o.store_id, storeKey: o.store_id, reference_id: String(o.order_id),
      description: `#${o.order_id} — ${o.customer_name || ''}`.replace(/ — $/, ''),
      category: 'Pardavimai', notes: o.status, entry_date: o.date_created.slice(0, 10),
      paid: PAID_STATUSES.includes(o.status), isOrder: true, estimatedVat: a.estimated, vatSource: a.vatSource,
    }, a.gross, a.vat, o.currency), marginFor(`wc-${o.store_id}-${o.order_id}`, a.items));
  }).filter(r => r.amount > 0 && (PAID_STATUSES.includes(r.notes) || UNPAID_STATUSES.includes(r.notes)));
}

function b2bRows(db, rate, from, to, marginFor) {
  return db.prepare(`
    SELECT * FROM b2b_orders WHERE status IN ('paid','pending') AND order_date BETWEEN ? AND ?
  `).all(from, to).map(o => withCost(row(rate, {
    id: `b2b-${o.id}`, type: 'income', source: 'b2b', store_id: 'b2b', storeKey: 'b2b',
    reference_id: String(o.id), description: o.customer_name, category: 'Pardavimai',
    notes: o.has_invoice ? 'SF išrašyta' : '', entry_date: o.order_date,
    paid: o.status === 'paid', isOrder: true,
    vatSource: o.vat_rate === 0 ? 'zero' : o.vat_rate != null && o.vat_rate !== VAT_DEFAULT ? 'shop' : 'estimated',
  }, o.amount, inclusiveVat(o.amount, o.vat_rate ?? VAT_DEFAULT), o.currency || 'EUR'), marginFor(`b2b-${o.id}`)));
}

function dealRows(db, rate, from, to, marginFor) {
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
  }).map(d => withCost(row(rate, {
    id: `deal-${d.id}`, type: 'income', source: 'sandoriai', store_id: d.store_id, storeKey: d.store_id,
    reference_id: String(d.id), description: d.description ? `${d.customer_name} — ${d.description}` : d.customer_name,
    category: 'Pardavimai', notes: '', entry_date: d.deal_date || d.created_at.slice(0, 10),
    paid: true, isOrder: true, vatSource: 'estimated',
  }, d.amount, inclusiveVat(d.amount, VAT_DEFAULT), d.currency || 'EUR'), marginFor(`deal-${d.id}`)));
}

function entryRows(db, rate, from, to, marginFor) {
  const rules = classification.loadRules(db);
  // a payment typed into the CRM that the sheet also has must count once
  const inSheet = db.prepare(`
    SELECT 1 FROM accounting_entries WHERE source = 'google_sheets' AND excluded_at IS NULL
      AND entry_date = ? AND ABS(amount - ?) < 0.005
  `);
  const inB2b = db.prepare("SELECT 1 FROM b2b_orders WHERE status = 'paid' AND order_date = ? AND ABS(amount - ?) < 0.005");
  // Older woocommerce / sandoriai / b2b / sheet-income rows are history only
  return db.prepare(`
    SELECT * FROM accounting_entries
    WHERE excluded_at IS NULL AND entry_date BETWEEN ? AND ?
      AND (type = 'expense' OR source = 'manual')
  `).all(from, to).map(e => {
    const expense = e.type === 'expense';
    const manual = e.source === 'manual';
    const duplicate = manual && !!(expense ? inSheet : inB2b).get(e.entry_date, e.amount);
    const base = { ...e, paid: true, isOrder: false, deletable: manual, duplicate };
    if (!expense) {
      return withCost(row(rate, { ...base, storeKey: e.store_id || '', vatSource: 'estimated' }, e.amount, inclusiveVat(e.amount, VAT_DEFAULT), e.currency || 'EUR'),
        marginFor(`manual-${e.id}`));
    }
    const c = classification.classify(e, rules);
    const r = row(rate, {
      ...base, biz: c.biz, share: c.share, sharePct: c.sharePct, costKind: c.kind, classifiedBy: c.by,
      sheetType: c.sheetType, sheetNote: c.sheetNote, storeKey: c.storeKey, isVatPayment: c.kind === 'vat',
    }, e.amount, 0, e.currency || 'EUR');
    r.mbEUR = duplicate ? 0 : r.amountEUR * c.share;
    return r;
  });
}

function getRows(db, rate, from, to) {
  const marginFor = margins.loader(db);
  return [wcRows, b2bRows, dealRows, entryRows]
    .flatMap(source => source(db, rate, from, to, marginFor))
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date));
}

/**
 * Two views of the same rows:
 *  estimated profit = revenue without VAT − estimated materials − operating expenses
 *  cash flow        = money received − money actually paid out for Mossbloom
 */
function summarize(rows) {
  const t = {
    incomeEUR: 0, vatEUR: 0, netIncomeEUR: 0, cogsEUR: 0, opexEUR: 0,
    cashInEUR: 0, cashOutEUR: 0, materialsPaidEUR: 0, vatPaidEUR: 0, mbVatPaidEUR: 0,
    unclassifiedEUR: 0, unclassifiedCount: 0, outstandingEUR: 0, orderCount: 0, orderIncomeEUR: 0, unconvertedCount: 0,
  };
  for (const r of rows) {
    if (r.duplicate) continue;
    // left out of every total and counted, so it cannot pass for euros
    if (r.unconverted) { t.unconvertedCount++; continue; }
    if (r.type === 'expense') {
      t.cashOutEUR += r.mbEUR;
      if (r.costKind === 'operating') t.opexEUR += r.mbEUR;
      if (r.costKind === 'material') t.materialsPaidEUR += r.mbEUR;
      // PVM is tracked for the whole company; only the Mossbloom part leaves this cash flow
      if (r.costKind === 'vat') { t.vatPaidEUR += r.amountEUR; t.mbVatPaidEUR += r.mbEUR; }
      if (r.biz === 'unclassified') { t.unclassifiedEUR += r.amountEUR; t.unclassifiedCount++; }
    } else if (!r.paid) {
      t.outstandingEUR += r.amountEUR;
    } else {
      t.incomeEUR += r.amountEUR;
      t.vatEUR += r.vatEUR;
      t.netIncomeEUR += r.netEUR;
      t.cogsEUR += r.cogsEUR;
      // a deal marked "won" is not a verified payment
      if (r.source !== 'sandoriai') t.cashInEUR += r.amountEUR;
      if (r.isOrder) { t.orderCount++; t.orderIncomeEUR += r.amountEUR; }
    }
  }
  t.grossProfitEUR = t.netIncomeEUR - t.cogsEUR;
  t.profitEUR = t.grossProfitEUR - t.opexEUR;
  t.profitMarginPct = t.netIncomeEUR > 0 ? (t.profitEUR / t.netIncomeEUR) * 100 : 0;
  t.roiPct = t.cogsEUR + t.opexEUR > 0 ? (t.profitEUR / (t.cogsEUR + t.opexEUR)) * 100 : null;
  t.cashFlowEUR = t.cashInEUR - t.cashOutEUR;
  t.avgOrderEUR = t.orderCount > 0 ? t.orderIncomeEUR / t.orderCount : 0;
  return t;
}

const SALES_KEYS = [...STORES.map(s => s.id), 'b2b'];

module.exports = { getRows, summarize, wcAmounts, STORES, SALES_KEYS };
