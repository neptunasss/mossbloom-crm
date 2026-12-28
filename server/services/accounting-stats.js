'use strict';

const fx = require('./fx');
const ledger = require('./ledger');
const margins = require('./margins');

const { STORES } = ledger;
const STORE_NAME = Object.fromEntries(STORES.map(s => [s.id, s.name]));
const STORE_ROWS = [...STORES.map(s => ({ id: s.id, name: s.name })), { id: 'b2b', name: 'B2B' }];

const pad = n => String(n).padStart(2, '0');
const toDateStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDate = str => { const [y, m, d] = str.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (str, n) => { const d = parseDate(str); d.setDate(d.getDate() + n); return toDateStr(d); };
const daysBetween = (a, b) => Math.round((parseDate(b) - parseDate(a)) / 86400000) + 1;
/** "Today" in Lithuania, whatever time zone the server runs in */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(new Date());

function quarterRange(year, q) {
  return { from: toDateStr(new Date(year, (q - 1) * 3, 1)), to: toDateStr(new Date(year, q * 3, 0)) };
}

function resolvePeriod(query) {
  if (query.from && query.to) {
    return { from: query.from, to: query.to, label: `${query.from} – ${query.to}`, preset: 'custom' };
  }
  const now = parseDate(today());
  const year = now.getFullYear();
  const month = now.getMonth();
  const q = Math.floor(month / 3) + 1;
  const monthRange = (y, m) => ({
    from: toDateStr(new Date(y, m, 1)),
    to: toDateStr(new Date(y, m + 1, 0)),
    label: new Date(y, m, 1).toLocaleDateString('lt-LT', { month: 'long', year: 'numeric' }),
  });
  switch (query.period) {
    case 'last_month': return { ...monthRange(year, month - 1), preset: 'last_month' };
    case 'this_quarter': return { ...quarterRange(year, q), label: `Q${q} ${year}`, preset: 'this_quarter' };
    case 'last_quarter': {
      const [lq, ly] = q === 1 ? [4, year - 1] : [q - 1, year];
      return { ...quarterRange(ly, lq), label: `Q${lq} ${ly}`, preset: 'last_quarter' };
    }
    case 'this_year': return { from: `${year}-01-01`, to: `${year}-12-31`, label: String(year), preset: 'this_year' };
    default: return { ...monthRange(year, month), preset: 'this_month' };
  }
}

/** Running periods are compared with the same number of days of the one before. */
function previousPeriod(from, to, preset) {
  const now = today();
  const shift = (str, months) => {
    const d = parseDate(str);
    const last = new Date(d.getFullYear(), d.getMonth() - months + 1, 0).getDate();
    return toDateStr(new Date(d.getFullYear(), d.getMonth() - months, Math.min(d.getDate(), last)));
  };
  const months = { this_month: 1, this_quarter: 3, this_year: 12 }[preset];
  if (months) return { from: shift(from, months), to: shift(now < to ? now : to, months) };
  // finished month or quarter: the whole calendar period before it
  const back = { last_month: 1, last_quarter: 3 }[preset];
  if (back) return { from: shift(from, back), to: addDays(from, -1) };
  const prevTo = addDays(from, -1);
  return { from: addDays(prevTo, -(daysBetween(from, to) - 1)), to: prevTo };
}

function pctChange(current, previous) {
  if (current == null || previous == null) return null;
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

const statBlock = (value, previous) => ({
  value,
  changePct: pctChange(value, previous),
  changeAbs: value != null && previous != null ? value - previous : null,
  sparkline: [],
});

function matchesStoreFilter(entry, storeId) {
  return !storeId || (entry.storeKey || entry.store_id) === storeId;
}
const storeKey = e => (e.source === 'b2b' || e.source === 'b2b_import' ? 'b2b' : e.store_id || '');

const paidSales = (rows, id) => rows.filter(r => r.type === 'income' && r.paid && (!id || r.storeKey === id));
const sum = (rows, key = 'amountEUR') => rows.reduce((s, r) => s + r[key], 0);

function monthKeys(count) {
  const now = parseDate(today());
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (count - 1 - i), 1);
    return { month: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`, from: toDateStr(d), to: toDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0)) };
  });
}

function buildChartMonths(db, rate, storeId) {
  return monthKeys(12).map(({ month, from, to }) => {
    const rows = ledger.getRows(db, rate, from, to).filter(r => matchesStoreFilter(r, storeId));
    const t = ledger.summarize(rows);
    const stores = Object.fromEntries(ledger.SALES_KEYS.map(id => [id, sum(paidSales(rows, id))]));
    return {
      month, incomeEUR: t.netIncomeEUR, expensesEUR: t.cogsEUR + t.opexEUR, profitEUR: t.profitEUR,
      cashInEUR: t.cashInEUR, cashOutEUR: t.cashOutEUR, cashFlowEUR: t.cashFlowEUR, stores,
    };
  });
}

function buildStoreBreakdown(rows, prevRows) {
  const total = ledger.summarize(rows);
  const prevTotal = ledger.summarize(prevRows);
  const out = STORE_ROWS.map(({ id, name }) => {
    const sales = paidSales(rows, id);
    const incomeEUR = sum(sales);
    return {
      id, name,
      orders: sales.filter(r => r.isOrder).length,
      incomeEUR,
      pctOfTotal: total.incomeEUR > 0 ? (incomeEUR / total.incomeEUR) * 100 : 0,
      changePct: pctChange(incomeEUR, sum(paidSales(prevRows, id))),
    };
  });
  out.push({ id: 'total', name: 'TOTAL', orders: total.orderCount, incomeEUR: total.incomeEUR, pctOfTotal: 100, changePct: pctChange(total.incomeEUR, prevTotal.incomeEUR) });
  return out;
}

/**
 * Per store, only what is actually attributed to it. Shared production costs are
 * never split by percentage: they stay on their own "Mossbloom" line.
 */
function buildStoreProfitBreakdown(rows) {
  const line = (id, name, list) => {
    const t = ledger.summarize(list);
    return {
      id, name, orders: t.orderCount,
      revenueEUR: t.netIncomeEUR, costsEUR: t.cogsEUR + t.opexEUR, profitEUR: t.profitEUR, marginPct: t.profitMarginPct,
      cashInEUR: t.cashInEUR, cashOutEUR: t.cashOutEUR, cashFlowEUR: t.cashFlowEUR,
    };
  };
  const out = STORE_ROWS.map(({ id, name }) => line(id, name, rows.filter(r => r.storeKey === id)));
  const rest = rows.filter(r => !STORE_ROWS.some(s => s.id === r.storeKey));
  const other = line('overhead', 'Mossbloom — nepriskirta parduotuvei', rest);
  if (other.revenueEUR || other.costsEUR || other.cashOutEUR) out.push(other);
  out.push(line('total', 'IŠ VISO', rows));
  return out;
}

function expensesByCategory(rows) {
  const make = pick => {
    const byCategory = {};
    let total = 0;
    for (const r of rows) {
      if (r.type !== 'expense' || !pick(r) || !r.mbEUR) continue;
      byCategory[r.category || 'Kita'] = (byCategory[r.category || 'Kita'] || 0) + r.mbEUR;
      total += r.mbEUR;
    }
    return { byCategory, total };
  };
  return { estimated: make(r => r.costKind === 'operating'), cash: make(() => true) };
}

async function buildDashboard(db, query) {
  const rate = await fx.getDkkPerEur();
  const period = resolvePeriod(query);
  const prev = previousPeriod(period.from, period.to, period.preset);
  const allRows = ledger.getRows(db, rate, period.from, period.to);
  const allPrev = ledger.getRows(db, rate, prev.from, prev.to);
  // one store: its own sales and the expenses attributed directly to it
  const rows = allRows.filter(r => matchesStoreFilter(r, query.store_id));
  const prevRows = allPrev.filter(r => matchesStoreFilter(r, query.store_id));
  const cur = ledger.summarize(rows);
  const old = ledger.summarize(prevRows);
  const block = key => statBlock(cur[key], old[key]);
  const all = ledger.summarize(allRows);

  const stats = {
    income: block('incomeEUR'),
    netIncome: block('netIncomeEUR'),
    vat: block('vatEUR'),
    cogs: block('cogsEUR'),
    grossProfit: block('grossProfitEUR'),
    opex: block('opexEUR'),
    profit: block('profitEUR'),
    profitMargin: block('profitMarginPct'),
    cashIn: block('cashInEUR'),
    cashOut: block('cashOutEUR'),
    cashFlow: block('cashFlowEUR'),
    materialsPaid: block('materialsPaidEUR'),
    vatPaid: block('vatPaidEUR'),
    unclassified: { ...block('unclassifiedEUR'), count: cur.unclassifiedCount },
    orderCount: block('orderCount'),
    avgOrder: block('avgOrderEUR'),
    roi: block('roiPct'),
    outstanding: block('outstandingEUR'),
  };

  const { type, category, store_id } = query;
  let entries = allRows;
  if (type) entries = entries.filter(e => e.type === type);
  if (category) entries = entries.filter(e => e.category === category);
  if (store_id) entries = entries.filter(e => matchesStoreFilter(e, store_id));

  return {
    rate,
    period,
    previousPeriod: prev,
    stats,
    chart: { months: buildChartMonths(db, rate, query.store_id) },
    stores: buildStoreBreakdown(allRows, allPrev),
    storeProfit: buildStoreProfitBreakdown(allRows),
    marginPct: margins.globalMargin(db),
    // shown when one store is selected, so shared costs are not forgotten
    unallocatedEUR: query.store_id ? all.cashOutEUR - ledger.summarize(allRows.filter(r => r.storeKey)).cashOutEUR : 0,
    expensesByCategory: expensesByCategory(rows),
    entries,
    total: entries.length,
  };
}

module.exports = {
  STORE_NAME, STORE_ROWS, resolvePeriod, previousPeriod, storeKey, matchesStoreFilter,
  buildDashboard, buildChartMonths, today,
};
