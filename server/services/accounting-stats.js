'use strict';

const fx = require('./fx');
const ledger = require('./ledger');
const margins = require('./margins');

const { STORES } = ledger;
const STORE_NAME = Object.fromEntries(STORES.map(s => [s.id, s.name]));
const STORE_ROWS = [...STORES.map(s => ({ id: s.id, name: s.name })), { id: 'b2b', name: 'B2B' }];
const ANNUAL_TARGET = 100000;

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

function buildForecast(db, rate) {
  const now = today();
  const d = parseDate(now);
  const monthFrom = `${now.slice(0, 7)}-01`;
  const month = ledger.summarize(ledger.getRows(db, rate, monthFrom, now));
  const year = ledger.summarize(ledger.getRows(db, rate, `${now.slice(0, 4)}-01-01`, now));
  const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const daysPassed = d.getDate();
  const projected = (month.incomeEUR / daysPassed) * daysInMonth;
  // the same yearly target the dashboard uses
  let annualTarget = ANNUAL_TARGET;
  try { annualTarget = Number(JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'ui_prefs'").get()?.value || '{}').targets?.[now.slice(0, 4)]) || ANNUAL_TARGET; } catch {}
  const targetMonthly = annualTarget / 12;
  const gapToTarget = projected - targetMonthly;
  let action = 'Tikslas pasiektas!';
  if (gapToTarget < -3000) action = 'Reikia didelio B2B užsakymo';
  else if (gapToTarget < -1000) action = 'Reikia 2-3 papildomų užsakymų';
  else if (gapToTarget < 0) action = 'Arti tikslo, dar vienas užsakymas';
  return {
    month,
    revenueNow: month.incomeEUR, daysPassed, daysInMonth,
    daysPct: Math.round((daysPassed / daysInMonth) * 100),
    projected, yearlyPace: projected * 12, targetMonthly, gapToTarget, action,
    annualTarget, yearRevenue: year.incomeEUR,
  };
}

const LT_MONTH_GEN = ['sausio', 'vasario', 'kovo', 'balandžio', 'gegužės', 'birželio', 'liepos', 'rugpjūčio', 'rugsėjo', 'spalio', 'lapkričio', 'gruodžio'];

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

  const forecast = buildForecast(db, rate);
  const nextMonth = (parseDate(today()).getMonth() + 1) % 12;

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
    // VAT on this month's sales; input VAT on purchases is not recorded
    pvm: {
      surinktinas: forecast.month.vatEUR,
      sumoketas: forecast.month.vatPaidEUR,
      moketi: forecast.month.vatEUR,
      dueLabel: `Mokėti iki ${LT_MONTH_GEN[nextMonth]} 15`,
    },
  };
  forecast.avgOrder = cur.avgOrderEUR;
  delete forecast.month;

  const { type, category, store_id } = query;
  let entries = allRows;
  if (type) entries = entries.filter(e => e.type === type);
  if (category) entries = entries.filter(e => e.category === category);
  if (store_id) entries = entries.filter(e => matchesStoreFilter(e, store_id));

  const pipelineDeals = db.prepare(`
    SELECT id, customer_name, description, amount, currency, status FROM custom_deals
    WHERE status NOT IN ('won', 'lost') ORDER BY amount DESC LIMIT 5
  `).all();

  const recentOrders = [
    ...db.prepare(`
      SELECT store_id, CAST(order_id AS TEXT) AS order_id, customer_name, customer_email, total, currency, date_created
      FROM orders_cache WHERE (hidden IS NULL OR hidden = 0) ORDER BY date_created DESC LIMIT 5
    `).all(),
    ...db.prepare(`
      SELECT 'b2b' AS store_id, CAST(id AS TEXT) AS order_id, customer_name, customer_email,
             CAST(amount AS TEXT) AS total, currency, order_date AS date_created
      FROM b2b_orders WHERE status IN ('paid','pending') ORDER BY order_date DESC LIMIT 5
    `).all(),
  ].sort((a, b) => b.date_created.localeCompare(a.date_created)).slice(0, 5)
    .map(o => ({ ...o, is_b2b: o.store_id === 'b2b', amountEUR: fx.toEur(parseFloat(o.total) || 0, o.currency, rate, o.date_created) ?? 0 }));

  const validOrders = `FROM orders_cache oc WHERE substr(oc.date_created, 1, 10) BETWEEN ? AND ?
    AND oc.status NOT IN ('cancelled','refunded','failed') AND (oc.hidden IS NULL OR oc.hidden = 0)`;
  const sourcesRows = db.prepare(`
    SELECT os.source, COUNT(*) AS count FROM order_sources os
    JOIN orders_cache oc ON oc.store_id = os.store_id AND CAST(oc.order_id AS TEXT) = os.order_id
    WHERE substr(oc.date_created, 1, 10) BETWEEN ? AND ? AND oc.status NOT IN ('cancelled','refunded','failed')
    GROUP BY os.source ORDER BY count DESC
  `).all(period.from, period.to);

  return {
    rate,
    period,
    previousPeriod: prev,
    stats,
    forecast,
    chart: { months: buildChartMonths(db, rate, query.store_id) },
    stores: buildStoreBreakdown(allRows, allPrev),
    storeProfit: buildStoreProfitBreakdown(allRows),
    marginPct: margins.globalMargin(db),
    // shown when one store is selected, so shared costs are not forgotten
    unallocatedEUR: query.store_id ? all.cashOutEUR - ledger.summarize(allRows.filter(r => r.storeKey)).cashOutEUR : 0,
    expensesByCategory: expensesByCategory(rows),
    entries,
    total: entries.length,
    pipelineDeals,
    pipelineTotal: pipelineDeals.reduce((s, d) => s + fx.toEur(d.amount, d.currency, rate), 0),
    recentOrders,
    sources: {
      rows: sourcesRows,
      totalTagged: sourcesRows.reduce((s, r) => s + r.count, 0),
      totalOrders: db.prepare(`SELECT COUNT(*) AS c ${validOrders}`).get(period.from, period.to).c,
    },
  };
}

async function buildTodayData(db) {
  const rate = await fx.getDkkPerEur();
  const now = today();
  const d = parseDate(now);
  const todayTotals = ledger.summarize(ledger.getRows(db, rate, now, now));
  const alerts = [];

  const lastOrder = db.prepare(`
    SELECT MAX(substr(date_created,1,10)) AS d FROM orders_cache
    WHERE store_id = ? AND status NOT IN ('cancelled','refunded','failed')
  `);
  for (const s of STORES) {
    const last = lastOrder.get(s.id).d;
    if (!last) continue; // a store that has never sold is not "silent"
    const days = daysBetween(last, now) - 1;
    if (days >= 30) alerts.push({ icon: 'alert-triangle', color: '#ff9500', bg: '#fff5e6', text: `${s.name} — ${days} dienų be užsakymų` });
  }

  const thisRows = ledger.getRows(db, rate, `${now.slice(0, 7)}-01`, now);
  const before = previousPeriod(`${now.slice(0, 7)}-01`, now, 'this_month');
  const lastRows = ledger.getRows(db, rate, before.from, before.to);
  const best = STORES.map(s => ({ s, cur: sum(paidSales(thisRows, s.id)), old: sum(paidSales(lastRows, s.id)) }))
    .filter(x => x.cur > 0 && x.old > 0 && x.cur > x.old)
    .sort((a, b) => b.cur / b.old - a.cur / a.old)[0];
  if (best) alerts.push({ icon: 'trending-up', color: '#34c759', bg: '#e8faf0', text: `${best.s.name} +${((best.cur / best.old - 1) * 100).toFixed(0)}% šį mėnesį` });

  const forecast = buildForecast(db, rate);
  if (d.getDate() <= 15) {
    const last = previousPeriod(`${now.slice(0, 7)}-01`, toDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0)), 'last_month');
    const vat = ledger.summarize(ledger.getRows(db, rate, last.from, last.to)).vatEUR;
    alerts.push({ icon: 'clock', color: '#007aff', bg: '#e8f2ff', text: `PVM mokėtinas iki ${LT_MONTH_GEN[d.getMonth()]} 15 — €${Math.round(vat).toLocaleString('lt-LT')}` });
  }
  if (-forecast.gapToTarget > 500) {
    alerts.push({ icon: 'target', color: '#ff3b30', bg: '#fff0ef', text: `Tikslo tempui reikia dar €${Math.round(-forecast.gapToTarget).toLocaleString('lt-LT')}` });
  }

  return { todayOrders: todayTotals.orderCount, todayRevenue: todayTotals.incomeEUR, alerts: alerts.slice(0, 4) };
}

module.exports = {
  STORE_NAME, STORE_ROWS, resolvePeriod, previousPeriod, storeKey, matchesStoreFilter,
  buildDashboard, buildTodayData, buildChartMonths, today,
};
