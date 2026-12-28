'use strict';

// Everything the main dashboard shows, derived from one set of ledger rows so
// that cards, charts, markets and the target can never disagree.
const fx = require('./fx');
const ledger = require('./ledger');
const margins = require('./margins');
const { fold } = require('./classification');
const { today, resolvePeriod, previousPeriod } = require('./accounting-stats');
const analytics = require('./dashboard-analytics');

const CHANNELS = [...ledger.STORES.map(s => ({ id: s.id, name: s.name, country: s.label })), { id: 'b2b', name: 'B2B', country: null }];
const DEFAULT_TARGET = 100000;

const day = s => Date.parse(`${s}T00:00:00Z`) / 86400000;
const iso = n => new Date(n * 86400000).toISOString().slice(0, 10);
const sum = (list, key) => list.reduce((s, r) => s + (r[key] || 0), 0);
const pct = (a, b) => (b ? ((a - b) / Math.abs(b)) * 100 : null);
const between = (from, to) => r => r.entry_date >= from && r.entry_date <= to;
const sale = r => r.type === 'income' && r.paid && !r.duplicate;

function prefs(db) {
  try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'ui_prefs'").get()?.value || '{}'); }
  catch { return {}; }
}

function savePrefs(db, patch) {
  const next = { ...prefs(db), ...patch };
  db.prepare("INSERT INTO settings (key, value) VALUES ('ui_prefs', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(next));
  return next;
}

/** Expense families used by the waterfall and expense charts. */
function group(r) {
  if (r.costKind === 'material') return 'materials';
  const t = fold(r.sheetType || r.category);
  if (/alga|sodra|vmi|atlygin|uzmok/.test(t)) return 'salaries';
  if (/\bads\b|reklama/.test(t)) return 'advertising';
  if (/siunt|transport/.test(t)) return 'shipping';
  if (/paslaug|services/.test(t)) return 'services';
  return 'other';
}
const GROUPS = { materials: 'Medžiagos', salaries: 'Atlyginimai ir mokesčiai', advertising: 'Reklama', shipping: 'Siuntimas', services: 'Paslaugos', other: 'Kita' };

/** Daily values; weeks, months and cumulative lines are summed in the browser. */
function daily(rows, from, to) {
  const out = [];
  const index = new Map();
  for (let d = day(from); d <= day(to); d++) {
    const row = { d: iso(d), net: 0, gross: 0, profit: 0, expenses: 0, cashIn: 0, cashOut: 0, orders: 0 };
    index.set(row.d, row);
    out.push(row);
  }
  for (const r of rows) {
    const b = index.get(r.entry_date);
    if (!b || r.duplicate) continue;
    if (sale(r)) {
      b.net += r.netEUR;
      b.gross += r.amountEUR;
      b.profit += r.netEUR - r.cogsEUR;
      if (r.source !== 'sandoriai') b.cashIn += r.amountEUR;
      if (r.isOrder) b.orders++;
    } else if (r.type === 'expense') {
      b.cashOut += r.mbEUR;
      if (r.costKind === 'operating') { b.expenses += r.mbEUR; b.profit -= r.mbEUR; }
    }
  }
  return out;
}

function monthsBack(end, count) {
  const [y, m] = end.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - count + i, 1)).toISOString().slice(0, 7));
}

function markets(all, from, to, prev, now) {
  const inRange = all.filter(between(from, to));
  const total = sum(inRange.filter(sale), 'netEUR');
  const months = monthsBack(now, 12);
  return CHANNELS.map(c => {
    const mine = all.filter(r => r.storeKey === c.id);
    const sales = inRange.filter(r => r.storeKey === c.id && sale(r));
    const before = mine.filter(between(prev.from, prev.to)).filter(sale);
    const revenue = sum(sales, 'netEUR');
    const orders = sales.filter(r => r.isOrder).length;
    const everSold = mine.filter(r => sale(r) && r.entry_date <= now);
    const lastSale = everSold.reduce((max, r) => (r.entry_date > max ? r.entry_date : max), '') || null;
    const direct = sum(inRange.filter(r => r.type === 'expense' && r.storeKey === c.id && r.costKind === 'operating'), 'mbEUR');
    const years = {};
    for (const r of everSold) years[r.entry_date.slice(0, 4)] = (years[r.entry_date.slice(0, 4)] || 0) + r.netEUR;
    return {
      ...c, revenue, orders,
      aov: orders ? sum(sales.filter(r => r.isOrder), 'amountEUR') / orders : null,
      growthPct: pct(revenue, sum(before, 'netEUR')),
      sharePct: total ? (revenue / total) * 100 : 0,
      profit: revenue - sum(sales, 'cogsEUR') - direct,
      directCosts: direct,
      lastSale, daysSince: lastSale ? day(now) - day(lastSale) : null,
      monthly: months.map(m => ({ m, v: sum(everSold.filter(r => r.entry_date.startsWith(m)), 'netEUR') })),
      years,
    };
  });
}

/**
 * Order destinations recorded by WooCommerce. bloom.lt records no country and every
 * B2B customer is Lithuanian (owner's rule), so both count as LT.
 */
function countries(db, rows) {
  const dest = new Map();
  for (const o of db.prepare('SELECT store_id, order_id, data FROM orders_cache').all()) {
    try {
      const d = JSON.parse(o.data);
      const code = (d.shipping?.country || d.billing?.country || '').trim().toUpperCase();
      if (code) dest.set(`wc-${o.store_id}-${o.order_id}`, code);
    } catch {}
  }
  const by = {};
  let unknown = 0;
  let unknownOrders = 0;
  for (const r of rows.filter(sale)) {
    const code = dest.get(r.id) || (r.storeKey === 'bloom_lt' || r.storeKey === 'b2b' ? 'LT' : '');
    if (!code) { unknown += r.netEUR; if (r.isOrder) unknownOrders++; continue; }
    by[code] ||= { code, revenue: 0, orders: 0 };
    by[code].revenue += r.netEUR;
    if (r.isOrder) by[code].orders++;
  }
  return { list: Object.values(by).sort((a, b) => b.revenue - a.revenue), unknown, unknownOrders };
}

function target(all, now, settings) {
  const year = now.slice(0, 4);
  const basis = settings.basis === 'net' ? 'net' : 'gross';
  const field = basis === 'net' ? 'netEUR' : 'amountEUR';
  const goal = Number(settings.targets?.[year]) || DEFAULT_TARGET;
  const sales = all.filter(sale);
  const ofYear = y => sales.filter(r => r.entry_date.startsWith(y));
  const achieved = sum(ofYear(year).filter(r => r.entry_date <= now), field);
  const elapsed = day(now) - day(`${year}-01-01`) + 1;
  const length = day(`${year}-12-31`) - day(`${year}-01-01`) + 1;
  const left = length - elapsed;
  const remaining = Math.max(0, goal - achieved);

  // Seasonal forecast: only when last year is complete enough to show a pattern
  const last = String(Number(year) - 1);
  const lastRows = ofYear(last);
  const lastTotal = sum(lastRows, field);
  const cutoff = `${last}${now.slice(4)}`;
  const lastShare = lastTotal ? sum(lastRows.filter(r => r.entry_date <= cutoff), field) / lastTotal : 0;
  const activeMonths = new Set(lastRows.map(r => r.entry_date.slice(0, 7))).size;
  const hasB2b = y => ofYear(y).some(r => r.storeKey === 'b2b');
  let seasonalWhy = null;
  if (activeMonths < 10) seasonalWhy = `${last} m. pardavimai žinomi tik ${activeMonths} mėn.`;
  else if (hasB2b(year) && !hasB2b(last)) seasonalWhy = `${last} m. nėra B2B pardavimų duomenų, todėl sezoniškumas būtų iškreiptas`;
  else if (lastShare < 0.05) seasonalWhy = `${last} m. iki šios datos pardavimų per mažai`;

  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  let running = 0;
  return {
    year, basis, goal, achieved, remaining,
    achievedPct: goal ? (achieved / goal) * 100 : 0,
    requiredMonthly: left > 0 ? remaining / Math.max(1, left / 30.44) : remaining,
    requiredDaily: left > 0 ? remaining / left : remaining,
    daysLeft: left,
    runRate: elapsed ? (achieved / elapsed) * length : 0,
    paceGap: achieved - goal * (elapsed / length),
    seasonal: seasonalWhy ? null : achieved / lastShare,
    seasonalWhy,
    months: months.map((m, i) => {
      const actual = sum(ofYear(year).filter(r => r.entry_date.startsWith(m)), field);
      running += actual;
      return { m, actual, cumulative: m <= now.slice(0, 7) ? running : null, targetCumulative: (goal / 12) * (i + 1) };
    }),
  };
}

function waterfall(t, expenses) {
  const by = key => sum(expenses.filter(e => e.costKind === 'operating' && group(e) === key), 'mbEUR');
  return [
    { key: 'revenue', label: 'Pajamos be PVM', value: t.netIncomeEUR, total: true },
    { key: 'cogs', label: 'Medžiagų savikaina (įvert.)', value: -t.cogsEUR },
    { key: 'gross', label: 'Bendrasis pelnas', value: t.grossProfitEUR, total: true },
    { key: 'salaries', label: 'Atlyginimai ir mokesčiai', value: -by('salaries') },
    { key: 'advertising', label: 'Reklama', value: -by('advertising') },
    { key: 'shipping', label: 'Siuntimas', value: -by('shipping') },
    { key: 'other', label: 'Kitos veiklos sąnaudos', value: -(by('services') + by('other')) },
    { key: 'profit', label: 'Veiklos pelnas (įvert.)', value: t.profitEUR, total: true },
  ];
}

function expenseInsight(all, rows, prevRows, now, totals) {
  const exp = list => list.filter(r => r.type === 'expense' && !r.duplicate && r.costKind !== 'transfer');
  const current = exp(rows);
  const before = exp(prevRows);
  const history = exp(all);
  const months = monthsBack(now, 12);
  const series = Object.keys(GROUPS).map(key => ({
    key, label: GROUPS[key],
    value: sum(current.filter(e => group(e) === key), 'mbEUR'),
    previous: sum(before.filter(e => group(e) === key), 'mbEUR'),
    monthly: months.map(m => sum(history.filter(e => group(e) === key && e.entry_date.startsWith(m)), 'mbEUR')),
  }));
  // Compare the last finished month with the three before it
  const done = months.slice(-5, -1);
  const unusual = series.map(s => {
    const m = s.monthly.slice(-5, -1);
    const base = (m[0] + m[1] + m[2]) / 3;
    return { key: s.key, label: s.label, month: done[3], value: m[3], baseline: base };
  }).filter(u => u.value - u.baseline > 200 && u.value > u.baseline * 1.5);
  const hasLastYear = history.some(e => e.entry_date < months[0]);
  const items = current.filter(e => e.mbEUR || e.biz === 'unclassified').map(e => ({
    date: e.entry_date, label: [e.sheetType || e.category, e.sheetNote].filter(Boolean).join(' — ') || e.description,
    group: group(e), kind: e.costKind, biz: e.biz, amount: e.mbEUR, full: e.amountEUR,
  }));
  return {
    months, series, unusual, hasLastYear, items,
    shared: sum(current.filter(e => e.biz === 'shared'), 'mbEUR'),
    // the ledger's own figure, so every card shows the same number
    unclassified: totals.unclassifiedEUR,
    unclassifiedCount: totals.unclassifiedCount,
  };
}

function operations(db, now, store) {
  const q = (sql, ...p) => db.prepare(sql).all(...p);
  const soon = iso(day(now) + 7);
  const forStore = list => (store ? list.filter(x => x.store_id === store) : list);

  const open = forStore(q(`SELECT store_id, CAST(order_id AS TEXT) AS order_id, customer_name, total, currency, status, date_created
    FROM orders_cache WHERE status IN ('processing','pending','on-hold') AND (hidden IS NULL OR hidden = 0) ORDER BY date_created DESC`));
  const queue = forStore(q('SELECT id, store_id, order_number, product_name, product_size, due_date, stage FROM production_queue ORDER BY due_date'));
  const active = queue.filter(x => !['issista', 'pristatyta', 'atsaukta'].includes(x.stage));

  // A conversation waits for us when its newest message came from a person. Only people
  // we already know count as customers; the rest is mostly suppliers and marketing.
  const inbound = forStore(q(`
    SELECT m.thread_id, m.store_id, m.from_name, m.from_email, m.subject, m.date,
      (lower(m.from_email) IN (SELECT lower(customer_email) FROM orders_cache WHERE customer_email != ''
         UNION SELECT lower(customer_email) FROM custom_deals WHERE customer_email != '')
       OR EXISTS (SELECT 1 FROM inbox_messages o WHERE o.thread_id = m.thread_id AND o.direction = 'out')) AS known
    FROM inbox_messages m
    WHERE m.direction = 'in' AND m.automated = '' AND m.folder IN ('inbox','inbox2') AND m.date >= ?
      AND m.id = (SELECT x.id FROM inbox_messages x WHERE x.thread_id = m.thread_id AND x.folder != 'gone' ORDER BY x.date DESC, x.id DESC LIMIT 1)
    ORDER BY m.date DESC`, iso(day(now) - 30)));

  const emails = inbound.filter(m => m.known);

  const quotes = forStore(q("SELECT id, store_id, customer_name, description, amount, currency, deal_date, created_at FROM custom_deals WHERE status IN ('quoted','negotiating') ORDER BY created_at DESC"));
  const invoices = forStore(q("SELECT id, store_id, invoice_number, buyer_name, total, due_date, status FROM invoices WHERE status IN ('draft','sent') ORDER BY due_date"));
  const tasks = forStore(q("SELECT id, store_id, title, due_date, priority FROM todos WHERE status = 'pending' AND due_date IS NOT NULL AND due_date != '' AND due_date <= ? ORDER BY due_date", soon));

  return {
    open, emails, quotes, invoices, otherEmails: inbound.length - emails.length,
    production: {
      waiting: active.filter(x => x.stage === 'gauta' || x.stage === 'laukia'),
      making: active.filter(x => x.stage === 'gaminama'),
      ready: active.filter(x => x.stage === 'paruosta'),
      upcoming: active.filter(x => x.due_date >= now && x.due_date <= soon),
      overdue: active.filter(x => x.due_date && x.due_date < now),
    },
    tasks: { overdue: tasks.filter(t => t.due_date < now), upcoming: tasks.filter(t => t.due_date >= now) },
    leads: db.prepare("SELECT COUNT(*) c FROM custom_deals WHERE status = 'lead'").get().c,
  };
}

/** Plain rules over real numbers; each says why it fired and where to look. */
function insights({ now, mk, cur, prev, exp, ops, goal, lastSale, monthSales, synced }) {
  const out = [];
  const add = (tone, title, why, link) => out.push({ tone, title, why, link });
  const eur = v => `€${Math.round(v).toLocaleString('lt-LT')}`;
  const best = [...mk].sort((a, b) => b.revenue - a.revenue)[0];

  if (!monthSales && lastSale) {
    add('warn', 'Šį mėnesį pardavimų dar nėra', `Paskutinis apmokėtas pardavimas buvo ${lastSale}. Todėl mėnesio rodikliai rodo nulį.`, { view: 'orders' });
  }
  if (goal.paceGap < 0) {
    add('bad', `Atsiliekama nuo metų tikslo ${eur(-goal.paceGap)}`, `Iki šiandien reikėjo ${eur(goal.achieved - goal.paceGap)}, pasiekta ${eur(goal.achieved)}.`, { anchor: 'w-target' });
  } else if (goal.achieved) {
    add('good', `Lenkiamas metų tikslo tempas ${eur(goal.paceGap)}`, `Pasiekta ${eur(goal.achieved)} iš ${eur(goal.goal)}.`, { anchor: 'w-target' });
  }
  if (best?.revenue > 0) {
    add('good', `${best.name} atneša daugiausia`, `${eur(best.revenue)} be PVM — ${Math.round(best.sharePct)}% pasirinkto laikotarpio pajamų.`, { store: best.id });
  }
  const aov = pct(cur.avgOrderEUR, prev.avgOrderEUR);
  if (aov != null && Math.abs(aov) >= 10 && cur.orderCount >= 3 && prev.orderCount >= 3) {
    add(aov > 0 ? 'good' : 'warn', `Vidutinis užsakymas ${aov > 0 ? 'išaugo' : 'sumažėjo'} ${Math.abs(aov).toFixed(0)}%`,
      `${eur(prev.avgOrderEUR)} → ${eur(cur.avgOrderEUR)}, lyginant su ankstesniu laikotarpiu.`, { anchor: 'w-revenue' });
  }
  for (const c of mk.filter(c => c.country && c.daysSince >= 30)) {
    add('warn', `${c.name}: ${c.daysSince} d. be užsakymų`, `Paskutinis pardavimas ${c.lastSale}.`, { store: c.id });
  }
  const never = mk.filter(c => c.country && !c.lastSale);
  const quiet = never.filter(c => synced.has(c.id));
  const unlinked = never.filter(c => !synced.has(c.id));
  if (quiet.length) add('info', `${quiet.map(c => c.name).join(', ')}: pardavimų dar nebuvo`, 'Užsakymai sinchronizuojami, bet apmokėtų dar negauta.', { view: 'orders' });
  if (unlinked.length) add('warn', `${unlinked.map(c => c.name).join(', ')}: užsakymai dar nesinchronizuoti`, 'Nė karto nepavyko gauti užsakymų, todėl pardavimai nežinomi.', { view: 'orders' });
  for (const u of exp.unusual) {
    add('warn', `Išaugo išlaidos: ${u.label.toLowerCase()}`, `${u.month}: ${eur(u.value)}, o ankstesnių 3 mėn. vidurkis ${eur(u.baseline)}.`, { anchor: 'w-expenses' });
  }
  if (exp.unclassified > 0) {
    add('bad', `Neklasifikuota išlaidų ${eur(exp.unclassified)}`, `${exp.unclassifiedCount} įrašų neįtraukta į pelną, todėl jis gali būti per didelis.`, { view: 'accounting', anchor: 'acct-review-panel' });
  }
  const stale = ops.emails.filter(e => day(now) - day(e.date.slice(0, 10)) >= 1);
  if (stale.length) add('bad', `${stale.length} klientų laiškai be atsakymo ilgiau nei 24 val.`, 'Naujausia šių pokalbių žinutė yra kliento (skaičiuojamos paskutinės 30 d.).', { view: 'mail' });
  const followUp = ops.quotes.filter(d => day(now) - day((d.deal_date || d.created_at).slice(0, 10)) > 7);
  if (followUp.length) add('warn', `${followUp.length} B2B pasiūlymai laukia priminimo`, 'Pateikti daugiau nei prieš 7 dienas ir dar neuždaryti.', { view: 'deals' });
  return out;
}

async function build(db, query) {
  const rate = await fx.getDkkPerEur();
  const now = today();
  const settings = prefs(db);
  const period = resolvePeriod(query.period === 'all' ? { period: 'this_year' } : query);
  const all = ledger.getRows(db, rate, '0000-01-01', '9999-12-31');
  let { from, to } = period;
  if (query.period === 'last_12') { from = `${monthsBack(now, 12)[0]}-01`; to = now; }
  if (query.period === 'today') { from = now; to = now; }
  const preset = query.period === 'last_12' || query.period === 'today' ? 'custom' : period.preset;
  const prev = previousPeriod(from, to, preset);
  const store = CHANNELS.some(c => c.id === query.store) ? query.store : '';

  const mine = store ? all.filter(r => r.storeKey === store) : all;
  const rows = mine.filter(between(from, to));
  const prevRows = mine.filter(between(prev.from, prev.to));
  const cur = ledger.summarize(rows);
  const old = ledger.summarize(prevRows);
  // running periods: charts stop at today, comparisons cover the same length
  const end = to > now && from <= now ? now : to;

  const mk = markets(all, from, to, prev, now);
  const goal = target(all, now, settings);
  const exp = expenseInsight(mine, rows, prevRows, now, cur);
  const ops = operations(db, now, store === 'b2b' ? '' : store);
  // Comparisons are only fair when our records reach back over the whole previous period
  const dataFrom = all.filter(sale).reduce((m, r) => (r.entry_date && r.entry_date < m ? r.entry_date : m), now);
  const lastSale = all.filter(r => sale(r) && r.entry_date <= now).reduce((m, r) => (r.entry_date > m ? r.entry_date : m), '') || null;
  const monthSales = all.some(r => sale(r) && r.entry_date >= `${now.slice(0, 7)}-01` && r.entry_date <= now);

  return {
    // required here: the route modules it reads load after this service
    actions: require('./actions').actions({ today: now, store, ledgerRows: all }),
    now, rate, period: { from, to, preset: query.period || 'this_month' }, previous: prev, dataFrom, store, lastSale, monthSales,
    marginPct: margins.globalMargin(db),
    kpi: { current: cur, previous: old },
    daily: daily(rows, from, end),
    previousDaily: daily(prevRows, prev.from, prev.to),
    markets: mk,
    countries: countries(db, rows),
    target: goal,
    waterfall: waterfall(cur, rows.filter(r => r.type === 'expense' && !r.duplicate)),
    expenses: exp,
    quality: analytics.quality(rows),
    unclassified: analytics.unclassifiedItems(mine),
    history: analytics.monthly(mine, now, margins.globalMargin(db)),
    rolling: analytics.rolling(mine, now),
    customers: analytics.customers(db, rows),
    heatmap: daily(mine, analytics.iso(analytics.day(now) - 364), now).map(d => [d.d, Math.round(d.net * 100) / 100]),
    operations: ops,
    insights: insights({ synced: new Set(db.prepare("SELECT DISTINCT store_id FROM sync_log WHERE status = 'success'").all().map(r => r.store_id)), now, mk, cur, prev: old, exp, ops, goal, lastSale, monthSales }),
    unallocated: store ? sum(all.filter(between(from, to)).filter(r => r.type === 'expense' && !r.storeKey), 'mbEUR') : 0,
    recent: rows.filter(sale).filter(r => r.isOrder).slice(0, 8)
      .map(r => ({ date: r.entry_date, label: r.description, store: r.storeKey, amount: r.amountEUR })),
  };
}

module.exports = { build, prefs, savePrefs, CHANNELS };
