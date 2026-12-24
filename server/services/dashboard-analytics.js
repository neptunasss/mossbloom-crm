'use strict';

// Longer views over the same ledger rows: data completeness, history, concentration
// and the biggest customers. Nothing here derives money on its own.
const day = s => Date.parse(`${s}T00:00:00Z`) / 86400000;
const iso = n => new Date(n * 86400000).toISOString().slice(0, 10);
const sum = (list, key) => list.reduce((s, r) => s + (r[key] || 0), 0);
const sale = r => r.type === 'income' && r.paid && !r.duplicate;
const expense = r => r.type === 'expense' && !r.duplicate;

/** How much of the period's spending has an owner, and what the rest could change. */
function quality(rows) {
  const all = rows.filter(expense);
  const open = all.filter(r => r.biz === 'unclassified');
  const total = sum(all, 'amountEUR');
  const unclassified = sum(open, 'amountEUR');
  return {
    total, unclassified,
    count: open.length, totalCount: all.length,
    pct: total ? ((total - unclassified) / total) * 100 : 100,
    // only running costs lower profit; materials are inside the margin, VAT and transfers are cash only
    profitAtRisk: sum(open.filter(r => r.costKind === 'operating'), 'amountEUR'),
    cashAtRisk: unclassified,
  };
}

const unclassifiedItems = rows => rows.filter(expense).filter(r => r.biz === 'unclassified').map(r => ({
  id: r.id, date: r.entry_date, type: r.sheetType || r.category || 'Be tipo', note: r.sheetNote || '', amount: r.amountEUR, kind: r.costKind,
}));

function months(now, count) {
  const [y, m] = now.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - count + i, 1)).toISOString().slice(0, 7));
}

/** One line per calendar month; the running month is marked as incomplete. */
function monthly(all, now, marginPct, count = 24) {
  const byMonth = new Map(months(now, count).map(m => [m, []]));
  for (const r of all) byMonth.get(r.entry_date.slice(0, 7))?.push(r);
  return [...byMonth].map(([m, rows]) => {
    const sales = rows.filter(sale).filter(r => r.entry_date <= now);
    const costs = rows.filter(expense);
    const net = sum(sales, 'netEUR');
    const cogs = sum(sales, 'cogsEUR');
    const opex = sum(costs.filter(r => r.costKind === 'operating'), 'mbEUR');
    const orders = sales.filter(r => r.isOrder);
    const b2b = sum(sales.filter(r => r.storeKey === 'b2b'), 'netEUR');
    return {
      m, net, b2b, b2c: net - b2b, gross: sum(sales, 'amountEUR'), cogs, opex,
      profit: net - cogs - opex,
      margin: net ? ((net - cogs - opex) / net) * 100 : null,
      // revenue without VAT at which the estimated gross profit covers running costs
      breakEven: opex && marginPct ? opex / (marginPct / 100) : null,
      orders: orders.length,
      aov: orders.length ? sum(orders, 'amountEUR') / orders.length : null,
      unclassified: sum(costs.filter(r => r.biz === 'unclassified' && r.costKind === 'operating'), 'amountEUR'),
      incomplete: m === now.slice(0, 7),
      empty: !sales.length && !costs.length,
    };
  });
}

/** Revenue of the trailing 30 and 90 days, for every day of the last year. */
function rolling(all, now) {
  const end = day(now);
  const per = new Map();
  for (const r of all.filter(sale)) per.set(r.entry_date, (per.get(r.entry_date) || 0) + r.netEUR);
  const at = (d, size) => {
    let s = 0;
    for (let i = d - size + 1; i <= d; i++) s += per.get(iso(i)) || 0;
    return s;
  };
  const series = [];
  for (let d = end - 364; d <= end; d++) series.push({ d: iso(d), r30: at(d, 30), r90: at(d, 90) });
  return { series, r30: at(end, 30), p30: at(end - 30, 30), r90: at(end, 90), p90: at(end - 90, 90) };
}

/** Largest online customers (by e-mail) and largest single B2B payments. */
function customers(db, rows) {
  const email = new Map();
  for (const o of db.prepare("SELECT store_id, order_id, customer_email, customer_name FROM orders_cache WHERE customer_email != ''").all()) {
    email.set(`wc-${o.store_id}-${o.order_id}`, [o.customer_email.toLowerCase(), o.customer_name || o.customer_email]);
  }
  const by = new Map();
  const sales = rows.filter(sale);
  for (const r of sales) {
    const who = email.get(r.id);
    if (!who) continue;
    const c = by.get(who[0]) || { name: who[1], revenue: 0, orders: 0, store: r.storeKey };
    c.revenue += r.netEUR;
    c.orders++;
    by.set(who[0], c);
  }
  const b2b = sales.filter(r => r.storeKey === 'b2b').sort((a, b) => b.netEUR - a.netEUR);
  const total = sum(sales, 'netEUR');
  const online = [...by.values()].sort((a, b) => b.revenue - a.revenue);
  return {
    online: online.slice(0, 8),
    projects: b2b.slice(0, 8).map(r => ({ name: r.description, date: r.entry_date, revenue: r.netEUR })),
    top5B2bShare: total ? (sum(b2b.slice(0, 5), 'netEUR') / total) * 100 : 0,
    b2bShare: total ? (sum(b2b, 'netEUR') / total) * 100 : 0,
  };
}

module.exports = { quality, unclassifiedItems, monthly, rolling, customers, iso, day };
