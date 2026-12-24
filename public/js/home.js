'use strict';

// Main dashboard. All numbers come from GET /api/dashboard; this file only draws them.
const STORE_COLOR = { bloom_lt: '#3fa66b', mossbloom_dk: '#27a7bf', mossbloom_de: '#c98a1b', mossbloom_nl: '#8b6fe8', mossbloom_fr: '#d4606f', b2b: '#7fa838' };
const GROUP_COLOR = { materials: '#3fa66b', salaries: '#8b6fe8', advertising: '#27a7bf', shipping: '#c98a1b', services: '#d4606f', other: '#7f958a' };
const SERIES = [
  { key: 'net', label: 'Pajamos be PVM', color: '#8fd14f' },
  { key: 'profit', label: 'Veiklos pelnas (įvert.)', color: '#27a7bf' },
  { key: 'expenses', label: 'Veiklos sąnaudos', color: '#d99a2b' },
  { key: 'previous', label: 'Ankstesnio laikotarpio pajamos', color: '#7f958a' },
];
const GRAINS = [['day', 'Dienos'], ['week', 'Savaitės'], ['month', 'Mėnesiai'], ['quarter', 'Ketvirčiai'], ['year', 'Metai'], ['cumulative', 'Kaupiamai']];
const WIDGETS = { revenue: 'Pajamos ir pelnas', target: 'Metų tikslas', markets: 'Rinkos', map: 'Europos žemėlapis', waterfall: 'Nuo pajamų iki pelno', cashflow: 'Pinigų srautas', expenses: 'Išlaidos', insights: 'Įžvalgos', ops: 'Šiandienos darbai' };
const WIDGET_SPAN = { revenue: 'mb-s8', target: 'mb-s4', markets: '', map: 'mb-s6', waterfall: 'mb-s6', cashflow: 'mb-s6', expenses: 'mb-s6', insights: 'mb-s4', ops: 'mb-s8' };
const DEFAULT_ORDER = ['revenue', 'target', 'ops', 'insights', 'markets', 'map', 'waterfall', 'cashflow', 'expenses'];
// ISO alpha-2 → the numeric ids used by the world-atlas map
const ISO_NUM = { AT: '040', BE: '056', BG: '100', HR: '191', CY: '196', CZ: '203', DK: '208', EE: '233', FI: '246', FR: '250', DE: '276', GR: '300', HU: '348', IS: '352', IE: '372', IT: '380', LV: '428', LT: '440', LU: '442', MT: '470', NL: '528', NO: '578', PL: '616', PT: '620', RO: '642', SK: '703', SI: '705', ES: '724', SE: '752', CH: '756', GB: '826', UA: '804', BY: '112', RS: '688', BA: '070', AL: '008', MK: '807', ME: '499', MD: '498' };
const COUNTRY_STORE = Object.fromEntries(window.STORE_LIST.map(s => [s.label, s.id]));

let home = null;
let homeRun = 0;
let grain = null;
const hiddenSeries = new Set();
const charts = new Map();
let europe = null;

const money = (v, digits = 0) => `${v < 0 ? '−' : ''}€${Math.abs(v || 0).toLocaleString('lt-LT', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const short = v => (Math.abs(v) >= 1000 ? `${v < 0 ? '−' : ''}€${(Math.abs(v) / 1000).toLocaleString('lt-LT', { maximumFractionDigits: 1 })} tūkst.` : money(v));
const ltDate = s => (s ? new Date(`${s.slice(0, 10)}T12:00:00`).toLocaleDateString('lt-LT', { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
const MONTHS = ['Sau', 'Vas', 'Kov', 'Bal', 'Geg', 'Bir', 'Lie', 'Rgp', 'Rgs', 'Spa', 'Lap', 'Grd'];
const ltMonth = m => MONTHS[Number(m.slice(5, 7)) - 1];
const storeName = id => (id === 'b2b' ? 'B2B' : window.STORE_LIST.find(s => s.id === id)?.name || '—');
const countryName = code => { try { return new Intl.DisplayNames(['lt'], { type: 'region' }).of(code); } catch { return code; } };

function delta(cur, prev, { inverse = false, points = false } = {}) {
  if (cur == null || prev == null || (!points && !prev)) return '<span class="mb-delta flat" title="Ankstesniu laikotarpiu duomenų nėra">—</span>';
  const v = points ? cur - prev : ((cur - prev) / Math.abs(prev)) * 100;
  const cls = Math.abs(v) < 0.05 ? 'flat' : (v > 0) !== inverse ? 'up' : 'down';
  return `<span class="mb-delta ${cls}">${v > 0 ? '↑' : v < 0 ? '↓' : ''} ${Math.abs(v).toFixed(1)}${points ? ' p.p.' : '%'}</span>`;
}

function spark(values, color) {
  if (!values.some(v => v)) return '<svg class="spark" aria-hidden="true"></svg>';
  const w = 200, h = 38, min = Math.min(0, ...values), max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * w},${h - 3 - ((v - min) / (max - min)) * (h - 6)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,${h} ${pts} ${w},${h}" fill="${color}" opacity=".13"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/></svg>`;
}

function bucketKey(date, g) {
  if (g === 'year') return date.slice(0, 4);
  if (g === 'quarter') return `${date.slice(0, 4)} K${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
  if (g === 'month') return date.slice(0, 7);
  if (g === 'week') {
    const d = new Date(`${date}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  return date;
}

function bucket(days, g) {
  const out = new Map();
  for (const d of days) {
    const k = bucketKey(d.d, g);
    const b = out.get(k) || { k, net: 0, profit: 0, expenses: 0, gross: 0, cashIn: 0, cashOut: 0, orders: 0 };
    for (const f of ['net', 'profit', 'expenses', 'gross', 'cashIn', 'cashOut', 'orders']) b[f] += d[f];
    out.set(k, b);
  }
  return [...out.values()];
}

const bucketLabel = (k, g) => (g === 'month' ? `${ltMonth(k)} ${k.slice(2, 4)}` : g === 'week' || g === 'day' || g === 'cumulative' ? k.slice(5).replace('-', '.') : k);

// ── Charts ───────────────────────────────────────────────────────────────────
function chart(id, option, onClick) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!window.echarts) { el.innerHTML = '<div class="mb-empty">Diagramų biblioteka neįsikėlė. Patikrinkite ryšį ir perkraukite puslapį.</div>'; return; }
  charts.get(id)?.dispose();
  const c = echarts.init(el, null, { renderer: 'canvas' });
  c.setOption({
    textStyle: { fontFamily: 'Geist, system-ui, sans-serif', color: '#a3b6ab' },
    animationDuration: 500,
    aria: { enabled: true },
    ...option,
  });
  if (onClick) c.on('click', onClick);
  charts.set(id, c);
}

function resizeCharts() {
  charts.forEach(c => !c.isDisposed() && c.resize());
}

const tooltip = extra => ({ backgroundColor: '#1a2823', borderColor: 'rgba(188,240,206,.18)', textStyle: { color: '#eef6f1', fontSize: 12 }, confine: true, ...extra });
const axis = extra => ({ axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: '#7f958a', fontSize: 11 }, splitLine: { lineStyle: { color: 'rgba(188,240,206,.07)' } }, ...extra });
const valueAxis = () => axis({ type: 'value', axisLabel: { color: '#7f958a', fontSize: 11, formatter: v => (Math.abs(v) >= 1000 ? `${v / 1000}k` : v) } });
const fade = color => new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: `${color}55` }, { offset: 1, color: `${color}00` }]);

function drawRevenue() {
  const cumulative = grain === 'cumulative';
  const g = cumulative ? 'day' : grain;
  const cur = bucket(home.daily, g);
  const prev = bucket(home.previousDaily, g);
  const run = list => { let s = 0; return list.map(v => (s += v)); };
  const values = key => {
    // no records is not the same as no sales: leave the line empty before the data starts
    const raw = key === 'previous' ? cur.map((_, i) => (prev[i] && prev[i].k >= bucketKey(home.dataFrom, g) ? prev[i].net : null)) : cur.map(b => b[key]);
    return (cumulative && key !== 'previous' ? run(raw.map(v => v || 0)) : cumulative ? run(raw.map(v => v || 0)).map((v, i) => (raw[i] == null ? null : v)) : raw).map(v => (v == null ? null : Math.round(v * 100) / 100));
  };
  const series = SERIES.filter(s => !hiddenSeries.has(s.key) && !(cumulative && s.key !== 'net' && s.key !== 'previous')).map(s => ({
    name: s.label, type: 'line', data: values(s.key), smooth: 0.25, smoothMonotone: 'x', showSymbol: cur.length < 3, symbolSize: 8,
    itemStyle: { color: s.color },
    lineStyle: s.key === 'previous' ? { width: 1.5, type: 'dashed', color: s.color } : { width: 2.4, color: s.color, shadowBlur: 12, shadowColor: `${s.color}88` },
    areaStyle: s.key === 'net' ? { color: fade(s.color) } : undefined,
  }));
  if (!cur.length) return;
  chart('c-revenue', {
    grid: { left: 8, right: 12, top: 14, bottom: cur.length > 40 ? 46 : 6, containLabel: true },
    tooltip: tooltip({ trigger: 'axis', valueFormatter: v => (v == null ? '—' : money(v, 2)) }),
    xAxis: axis({ type: 'category', data: cur.map(b => bucketLabel(b.k, g)), boundaryGap: false, splitLine: { show: false } }),
    yAxis: valueAxis(),
    dataZoom: cur.length > 40 ? [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 6, borderColor: 'transparent', fillerColor: 'rgba(180,240,106,.12)', textStyle: { color: '#7f958a' } }] : [],
    series,
  });
}

function drawTarget() {
  const t = home.target;
  chart('c-target-ring', {
    series: [{
      type: 'gauge', startAngle: 220, endAngle: -40, min: 0, max: 100, radius: '96%', center: ['50%', '56%'],
      progress: { show: true, width: 14, roundCap: true, itemStyle: { color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: '#3fa66b' }, { offset: 1, color: '#b4f06a' }]), shadowBlur: 18, shadowColor: 'rgba(180,240,106,.5)' } },
      axisLine: { roundCap: true, lineStyle: { width: 14, color: [[1, 'rgba(188,240,206,.09)']] } },
      pointer: { show: false }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false },
      title: { offsetCenter: [0, '30%'], color: '#7f958a', fontSize: 12 },
      detail: { offsetCenter: [0, '-4%'], color: '#eef6f1', fontSize: 34, fontWeight: 600, formatter: v => `${v.toFixed(1)}%` },
      data: [{ value: Math.min(100, t.achievedPct), name: `${money(t.achieved)} iš ${money(t.goal)}` }],
    }],
  });
  chart('c-target-line', {
    grid: { left: 4, right: 8, top: 10, bottom: 2, containLabel: true },
    tooltip: tooltip({ trigger: 'axis', valueFormatter: v => (v == null ? '—' : money(v)) }),
    xAxis: axis({ type: 'category', data: t.months.map(m => ltMonth(m.m)), boundaryGap: false, splitLine: { show: false } }),
    yAxis: valueAxis(),
    series: [
      { name: 'Faktas', type: 'line', data: t.months.map(m => m.cumulative), showSymbol: false, itemStyle: { color: '#8fd14f' }, lineStyle: { width: 2.4, shadowBlur: 10, shadowColor: '#8fd14f88' }, areaStyle: { color: fade('#8fd14f') } },
      { name: 'Tikslas', type: 'line', data: t.months.map(m => Math.round(m.targetCumulative)), showSymbol: false, itemStyle: { color: '#7f958a' }, lineStyle: { width: 1.5, type: 'dashed' } },
    ],
  });
}

function drawMarkets() {
  const list = [...home.markets].sort((a, b) => a.revenue - b.revenue);
  chart('c-markets', {
    grid: { left: 4, right: 70, top: 6, bottom: 4, containLabel: true },
    tooltip: tooltip({ trigger: 'item', valueFormatter: v => money(v, 2) }),
    xAxis: valueAxis(),
    yAxis: axis({ type: 'category', data: list.map(m => m.name), splitLine: { show: false } }),
    series: [{ name: 'Pajamos be PVM', type: 'bar', barWidth: 14, data: list.map(m => ({ value: Math.round(m.revenue), itemStyle: { color: STORE_COLOR[m.id], borderRadius: [0, 4, 4, 0] } })), label: { show: true, position: 'right', color: '#a3b6ab', formatter: p => money(p.value) } }],
  }, p => setStoreFilter(list[p.dataIndex].id));
}

async function loadEurope() {
  if (europe) return europe;
  const world = await fetch('https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json').then(r => r.json());
  const geo = topojson.feature(world, world.objects.countries);
  const byNum = Object.fromEntries(Object.entries(ISO_NUM).map(([a, n]) => [n, a]));
  geo.features = geo.features.filter(f => byNum[f.id]);
  // drop overseas territories and Arctic islands, which would shrink mainland Europe
  const inEurope = polygon => polygon[0].some(([lon, lat]) => lon > -25 && lon < 45 && lat > 34 && lat < 72);
  geo.features.forEach(f => {
    f.properties.name = byNum[f.id];
    if (f.geometry.type === 'MultiPolygon') f.geometry.coordinates = f.geometry.coordinates.filter(inEurope);
  });
  echarts.registerMap('europe', geo);
  return (europe = true);
}

async function drawMap() {
  const el = document.getElementById('c-map');
  if (!el) return;
  try { await loadEurope(); }
  catch { el.innerHTML = '<div class="mb-empty">Žemėlapio duomenų įkelti nepavyko. Šalių sąrašas dešinėje.</div>'; return; }
  const list = home.countries.list;
  chart('c-map', {
    tooltip: tooltip({ trigger: 'item', formatter: p => {
      const c = list.find(x => x.code === p.name);
      return `<b>${countryName(p.name)}</b><br>${c ? `${money(c.revenue, 2)} · ${c.orders} užs.` : 'Užsakymų šiuo laikotarpiu nėra'}`;
    } }),
    visualMap: { show: false, min: 0, max: Math.max(1, ...list.map(c => c.revenue)), inRange: { color: ['#1d3b2c', '#3fa66b', '#b4f06a'] } },
    series: [{
      type: 'map', map: 'europe', roam: true, scaleLimit: { min: 1, max: 6 }, boundingCoords: [[-11, 71], [32, 35]], aspectScale: 0.62,
      data: list.map(c => ({ name: c.code, value: c.revenue })),
      itemStyle: { areaColor: '#15201c', borderColor: 'rgba(188,240,206,.2)', borderWidth: 0.6 },
      emphasis: { itemStyle: { areaColor: '#2c5a41', borderColor: '#b4f06a' }, label: { show: false } },
      select: { disabled: true },
    }],
  }, p => (COUNTRY_STORE[p.name] ? setStoreFilter(COUNTRY_STORE[p.name]) : toast(`${countryName(p.name)}: atskiros parduotuvės nėra`)));
}

function drawWaterfall() {
  const w = home.waterfall;
  let level = 0;
  // every bar is a [from, to] span, so steps that cross zero are drawn correctly
  const data = w.map((s, n) => {
    const from = s.total ? 0 : level;
    level = s.total ? s.value : level + s.value;
    const color = !s.total ? '#b9603f' : s.value < 0 ? '#f2766f' : s.key === 'profit' ? '#b4f06a' : '#3fa66b';
    return { value: [n, from, level], itemStyle: { color } };
  });
  const compact = v => (Math.abs(v) >= 1000 ? `${(v / 1000).toLocaleString('lt-LT', { maximumFractionDigits: 1 })}k` : `${Math.round(v)}`);
  chart('c-waterfall', {
    grid: { left: 4, right: 4, top: 24, bottom: 4, containLabel: true },
    tooltip: tooltip({ trigger: 'item', formatter: p => `${w[p.dataIndex].label}<br><b>${money(w[p.dataIndex].value, 2)}</b>` }),
    xAxis: axis({ type: 'category', data: w.map(s => s.label.replace(' (įvert.)', '')), axisLabel: { color: '#7f958a', fontSize: 10, interval: 0, width: Math.max(44, Math.floor((document.getElementById('c-waterfall')?.clientWidth || 640) / w.length) - 6), overflow: 'break' }, splitLine: { show: false } }),
    yAxis: valueAxis(),
    series: [{
      type: 'custom', data, encode: { x: 0, y: [1, 2] },
      renderItem: (params, api) => {
        const [x, top] = api.coord([api.value(0), Math.max(api.value(1), api.value(2))]);
        const bottom = api.coord([api.value(0), Math.min(api.value(1), api.value(2))])[1];
        const width = Math.min(46, api.size([1, 0])[0] * 0.6);
        return { type: 'group', children: [
          { type: 'rect', shape: { x: x - width / 2, y: top, width, height: Math.max(1, bottom - top), r: 4 }, style: { fill: api.visual('color') } },
          { type: 'text', style: { x, y: top - 5, text: compact(w[params.dataIndex].value), textAlign: 'center', textVerticalAlign: 'bottom', fill: '#eef6f1', fontSize: 11 } },
        ] };
      },
    }],
  }, p => {
    const key = w[p.dataIndex]?.key;
    if (['salaries', 'advertising', 'shipping', 'other'].includes(key)) openDrawer(w[p.dataIndex].label, e => e.kind === 'operating' && (key === 'other' ? ['services', 'other'].includes(e.group) : e.group === key));
  });
}

function drawCashflow() {
  const months = bucket(home.daily, 'month');
  chart('c-cashflow', {
    grid: { left: 4, right: 8, top: 30, bottom: 4, containLabel: true },
    legend: { top: 0, right: 0, textStyle: { color: '#a3b6ab', fontSize: 11 }, itemWidth: 10, itemHeight: 10 },
    tooltip: tooltip({ trigger: 'axis', valueFormatter: v => money(v, 2) }),
    xAxis: axis({ type: 'category', data: months.map(m => bucketLabel(m.k, 'month')), splitLine: { show: false } }),
    yAxis: valueAxis(),
    series: [
      { name: 'Įplaukos', type: 'bar', data: months.map(m => Math.round(m.cashIn)), barMaxWidth: 16, itemStyle: { color: '#3fa66b', borderRadius: [4, 4, 0, 0] } },
      { name: 'Mokėjimai', type: 'bar', data: months.map(m => Math.round(m.cashOut)), barMaxWidth: 16, itemStyle: { color: '#b9603f', borderRadius: [4, 4, 0, 0] } },
      { name: 'Grynas srautas', type: 'line', data: months.map(m => Math.round(m.cashIn - m.cashOut)), symbolSize: 8, itemStyle: { color: '#eef6f1' }, lineStyle: { width: 2 } },
    ],
  });
}

function drawExpenses() {
  const x = home.expenses;
  const used = x.series.filter(s => s.value > 0);
  if (used.length) {
    chart('c-expense-donut', {
      tooltip: tooltip({ trigger: 'item', formatter: p => `${p.name}<br><b>${money(p.value, 2)}</b> · ${p.percent}%` }),
      series: [{ type: 'pie', radius: ['62%', '88%'], itemStyle: { borderColor: '#101815', borderWidth: 2, borderRadius: 4 }, label: { show: true, position: 'center', formatter: () => `${short(used.reduce((s, r) => s + r.value, 0))}\nišlaidos`, color: '#eef6f1', fontSize: 15, lineHeight: 20 }, data: used.map(s => ({ name: s.label, value: Math.round(s.value * 100) / 100, key: s.key, itemStyle: { color: GROUP_COLOR[s.key] } })) }],
    }, p => openDrawer(p.name, e => e.group === p.data.key));
  } else document.getElementById('c-expense-donut').innerHTML = '<div class="mb-empty">Šiuo laikotarpiu Mossbloom priskirtų išlaidų nėra</div>';
  chart('c-expense-months', {
    grid: { left: 4, right: 4, top: 8, bottom: 4, containLabel: true },
    tooltip: tooltip({ trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: v => money(v) }),
    xAxis: axis({ type: 'category', data: x.months.map(ltMonth), splitLine: { show: false } }),
    yAxis: valueAxis(),
    series: x.series.map(s => ({ name: s.label, type: 'bar', stack: 'e', barMaxWidth: 22, data: s.monthly.map(v => Math.round(v)), itemStyle: { color: GROUP_COLOR[s.key], borderColor: '#101815', borderWidth: 1 } })),
  });
}

function openDrawer(title, filter) {
  const rows = home.expenses.items.filter(e => e.amount && filter(e)).sort((a, b) => b.amount - a.amount);
  const el = document.getElementById('mb-drawer');
  el.innerHTML = `<div class="mb-head"><h2>${esc(title)}</h2><span class="sub">${rows.length} įr. · ${money(rows.reduce((s, r) => s + r.amount, 0), 2)}</span>
    <div class="right"><button type="button" class="mb-chip" id="mb-drawer-close">Uždaryti</button></div></div>
    ${rows.length ? `<table class="mb-table"><thead><tr><th>Data</th><th>Išlaida</th><th class="n">Suma</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.date)}</td><td>${esc(r.label)}</td><td class="n">${money(r.amount, 2)}</td></tr>`).join('')}</tbody></table>` : '<div class="mb-empty">Sandorių nėra</div>'}
    <div class="mb-foot">Priskyrimą galite keisti puslapyje „Apskaita“.</div>`;
  el.hidden = false;
  document.getElementById('mb-drawer-close').onclick = () => { el.hidden = true; };
}

// ── Markup ───────────────────────────────────────────────────────────────────
function headCards() {
  const c = home.kpi.current, p = home.kpi.previous;
  const series = k => bucket(home.daily, home.daily.length > 92 ? 'week' : 'day').map(b => b[k]);
  const flow = bucket(home.daily, home.daily.length > 92 ? 'week' : 'day').map(b => b.cashIn - b.cashOut);
  const hero = (cls, label, value, d, note, values, color) => `<article class="mb-hero ${cls}"><div class="label">${label}</div><div class="value">${value}</div><div class="note">${d}${note}</div>${spark(values, color)}</article>`;
  const vs = 'nei ankstesnį laikotarpį';
  const small = (label, value, extra) => `<div><div class="label">${label}</div><div class="value">${value}</div>${extra}</div>`;
  return `<section class="mb-heroes">
    ${hero('lead', 'Pajamos be PVM', money(c.netIncomeEUR), delta(c.netIncomeEUR, p.netIncomeEUR), vs, series('net'), '#8fd14f')}
    ${hero('lead2', 'Veiklos pelnas (įvertinimas)', money(c.profitEUR), delta(c.profitEUR, p.profitEUR), c.unclassifiedEUR ? `be ${short(c.unclassifiedEUR)} neklasifikuotų išlaidų` : vs, series('profit'), '#27a7bf')}
    ${hero('', 'Pinigų srautas', money(c.cashFlowEUR), delta(c.cashFlowEUR, p.cashFlowEUR), vs, flow, '#9a81f0')}
    ${hero('', 'Užsakymai', c.orderCount.toLocaleString('lt-LT'), delta(c.orderCount, p.orderCount), vs, series('orders'), '#d99a2b')}
  </section>
  <section class="mb-strip" aria-label="Papildomi rodikliai">
    ${small('Pajamos su PVM', money(c.incomeEUR), delta(c.incomeEUR, p.incomeEUR))}
    ${small('Bendrasis pelnas (įvert.)', money(c.grossProfitEUR), delta(c.grossProfitEUR, p.grossProfitEUR))}
    ${small('Pelno marža (įvert.)', c.netIncomeEUR ? `${c.profitMarginPct.toFixed(1)}%` : '—', c.netIncomeEUR && p.netIncomeEUR ? delta(c.profitMarginPct, p.profitMarginPct, { points: true }) : delta(null, null))}
    ${small('Vidutinis užsakymas', c.orderCount ? money(c.avgOrderEUR) : '—', delta(c.orderCount ? c.avgOrderEUR : null, p.avgOrderEUR))}
    ${small('Faktinės išlaidos', money(c.cashOutEUR), delta(c.cashOutEUR, p.cashOutEUR, { inverse: true }))}
    ${small('Laukiama apmokėjimų', money(c.outstandingEUR), '<span class="mb-delta flat">neįskaičiuota į pajamas</span>')}
  </section>`;
}

const chips = (items, active, attr) => items.map(([v, l]) => `<button type="button" class="mb-chip${v === active ? ' on' : ''}" data-${attr}="${v}">${l}</button>`).join('');

function widgetBody(id) {
  const t = home.target, x = home.expenses, o = home.operations;
  if (id === 'revenue') return { sub: `${ltDate(home.period.from)} – ${ltDate(home.period.to)}`, right: chips(GRAINS, grain, 'grain'),
    body: `<div class="mb-head">${SERIES.map(s => `<button type="button" class="mb-chip${hiddenSeries.has(s.key) ? '' : ' on'}" data-series="${s.key}" aria-pressed="${!hiddenSeries.has(s.key)}"><span class="swatch" style="background:${s.color}"></span>${s.label}</button>`).join('')}</div>
      <div id="c-revenue" class="mb-chart tall">${home.daily.some(d => d.net || d.expenses) || home.previousDaily.some(d => d.net) ? '' : '<div class="mb-empty">Šiuo laikotarpiu pardavimų ir išlaidų nėra</div>'}</div>` };
  if (id === 'target') return { sub: `${t.year} m.`, right: `${chips([['gross', 'su PVM'], ['net', 'be PVM']], t.basis, 'basis')}<button type="button" class="mb-chip" data-action="target">Keisti tikslą</button>`,
    body: `<div id="c-target-ring" class="mb-chart short" style="height:200px"></div>
      <div class="mb-stats">
        <div class="mb-stat"><span>Liko</span><b>${money(t.remaining)}</b></div>
        <div class="mb-stat"><span>Reikia per mėnesį</span><b>${money(t.requiredMonthly)}</b><small>liko ${t.daysLeft} d.</small></div>
        <div class="mb-stat"><span>Reikia per dieną</span><b>${money(t.requiredDaily)}</b></div>
        <div class="mb-stat"><span>${t.paceGap >= 0 ? 'Lenkiame tempą' : 'Atsiliekame'}</span><b style="color:var(${t.paceGap >= 0 ? '--mb-lime' : '--mb-red'})">${money(Math.abs(t.paceGap))}</b></div>
        <div class="mb-stat"><span>Prognozė: dabartinis tempas</span><b>${money(t.runRate)}</b><small>paprasta ekstrapoliacija</small></div>
        <div class="mb-stat"><span>Prognozė: su sezoniškumu</span><b>${t.seasonal ? money(t.seasonal) : 'Nėra'}</b><small>${esc(t.seasonalWhy || 'pagal praėjusių metų pasiskirstymą')}</small></div>
      </div>
      <div id="c-target-line" class="mb-chart" style="height:170px"></div>
      <div class="mb-foot">Prognozės nėra garantija.</div>` };
  if (id === 'markets') return { sub: 'Pajamos be PVM; augimas lyginant su ankstesniu laikotarpiu. Spustelėkite, kad filtruotumėte.', right: home.store ? '<button type="button" class="mb-chip on" data-store-pick="">Rodyti visas</button>' : '',
    body: `<div class="mb-markets">${home.markets.map(m => `<button type="button" class="mb-market${home.store === m.id ? ' on' : ''}" style="--c:${STORE_COLOR[m.id]}" data-store-pick="${m.id}">
        <div class="top"><span>${esc(m.name)}</span>${delta(m.revenue, m.revenue - (m.growthPct == null ? m.revenue : m.revenue - m.revenue / (1 + m.growthPct / 100)))}</div>
        <div class="big">${money(m.revenue)}</div>
        <dl><dt>Užsakymai</dt><dd>${m.orders}</dd><dt>Vid. užsakymas</dt><dd>${m.aov == null ? '—' : money(m.aov)}</dd><dt>Dalis</dt><dd>${m.sharePct.toFixed(0)}%</dd>
          <dt title="Pajamos be PVM minus medžiagos ir tiesiogiai šiai rinkai priskirtos sąnaudos">Pelnas (įvert.)</dt><dd>${m.revenue ? money(m.profit) : '—'}</dd>
          <dt>Paskutinis</dt><dd>${m.lastSale ? (m.daysSince ? `prieš ${m.daysSince} d.` : 'šiandien') : 'dar nebuvo'}</dd></dl>
        ${spark(m.monthly.map(x => x.v), STORE_COLOR[m.id])}</button>`).join('')}</div>
      <div id="c-markets" class="mb-chart short"></div>
      <div class="mb-foot">Parduotuvės pelnas skaičiuoja tik jai tiesiogiai priskirtas sąnaudas. Bendros išlaidos neskirstomos.</div>` };
  if (id === 'map') return { sub: 'Pagal užsakymo pristatymo šalį',
    body: `<div style="display:grid;grid-template-columns:minmax(0,1fr) 190px;gap:10px"><div id="c-map" class="mb-chart tall"><div class="mb-empty">Kraunamas žemėlapis…</div></div>
      <div class="mb-scroll"><table class="mb-table"><tbody>${home.countries.list.map(c => `<tr${COUNTRY_STORE[c.code] ? ` class="click" data-store-pick="${COUNTRY_STORE[c.code]}"` : ''}><td>${esc(countryName(c.code))}</td><td class="n">${money(c.revenue)}</td></tr>`).join('') || '<tr><td class="mb-empty">Duomenų nėra</td></tr>'}</tbody></table></div></div>
      <div class="mb-foot">Šalis nežinoma: ${money(home.countries.unknown)} (B2B pardavimai ir užsakymai be adreso, ${home.countries.unknownOrders} užs.).</div>` };
  if (id === 'waterfall') return { sub: `Savikaina įvertinta pagal ${home.marginPct}% bendrąją maržą`,
    body: `<div id="c-waterfall" class="mb-chart tall"></div><div class="mb-foot">Spustelėkite sąnaudų stulpelį, kad pamatytumėte sandorius. Tai įvertinimas, ne patikrintas grynasis pelnas.</div>` };
  if (id === 'cashflow') return { sub: 'Faktiškai gauta ir sumokėta',
    body: `<div id="c-cashflow" class="mb-chart tall"></div><div class="mb-foot">PVM mokėjimai įtraukiami tik priskyrus juos Mossbloom. Sumokėta PVM laikotarpiu (visa įmonė): ${money(home.kpi.current.vatPaidEUR)}.</div>` };
  if (id === 'expenses') return { sub: 'Tik Mossbloom priskirtos', right: '<button type="button" class="mb-chip" data-goto="accounting">Klasifikuoti</button>',
    body: `<div style="display:grid;grid-template-columns:minmax(150px,200px) minmax(0,1fr);gap:14px;align-items:center"><div id="c-expense-donut" class="mb-chart" style="height:190px"></div>
      <table class="mb-table"><thead><tr><th>Grupė</th><th class="n">Suma</th><th class="n">Pokytis</th></tr></thead><tbody>${x.series.map(s => `<tr class="click" data-group="${s.key}"><td><span class="mb-dot" style="display:inline-block;background:${GROUP_COLOR[s.key]};margin-right:8px"></span>${s.label}</td><td class="n">${money(s.value)}</td><td class="n">${delta(s.value, s.previous, { inverse: true })}</td></tr>`).join('')}</tbody></table></div>
      <div id="c-expense-months" class="mb-chart" style="height:170px"></div>
      <div class="mb-foot">Bendros (priskirta dalis): ${money(x.shared)}. Neklasifikuota: ${money(x.unclassified)} (${x.unclassifiedCount} įr.), neįtraukta. Pokytis lyginamas su ankstesniu laikotarpiu${x.hasLastYear ? '' : '; senesnių nei 12 mėn. išlaidų duomenų neturime'}.</div>` };
  if (id === 'insights') return { sub: 'Taisyklės pagal jūsų duomenis',
    body: `<div class="mb-scroll" style="max-height:520px">${home.insights.map((i, n) => `<button type="button" class="mb-row" data-insight="${n}"><span class="mb-dot ${i.tone}"></span><span class="grow"><span>${esc(i.title)}</span><small>${esc(i.why)}</small></span></button>`).join('') || '<div class="mb-empty">Šiuo metu dėmesio reikalaujančių dalykų nėra</div>'}</div>` };

  const list = (title, rows, render, link, alert) => `<div class="mb-op${alert && rows.length ? ' alert' : ''}"><header><b>${rows.length}</b><span>${title}</span></header>
    ${rows.slice(0, 4).map(r => { const [a, b, l] = render(r); return `<button type="button" class="mb-row" data-link='${esc(JSON.stringify(l || link))}'><span class="grow"><span>${esc(a)}</span><small>${esc(b)}</small></span></button>`; }).join('') || '<div class="mb-empty">Nieko nėra</div>'}
    ${rows.length > 4 ? `<button type="button" class="mb-row" data-link='${esc(JSON.stringify(link))}'><small>Dar ${rows.length - 4}…</small></button>` : ''}</div>`;
  const prod = r => [`${r.order_number} ${r.product_name}`, `${storeName(r.store_id)} · terminas ${r.due_date || '—'}`];
  return { sub: 'Visos nuorodos atidaro susijusį puslapį',
    body: `<div class="mb-ops">
      ${list('nauji užsakymai', o.open, r => [`#${r.order_id} ${r.customer_name || ''}`, `${storeName(r.store_id)} · ${r.total} ${r.currency} · ${r.date_created.slice(0, 10)}`, { view: 'orders', search: String(r.order_id) }], { view: 'orders' })}
      ${list('klientų laiškai be atsakymo', o.emails, r => [r.subject || '(be temos)', `${r.from_name || r.from_email} · ${storeName(r.store_id)} · ${r.date.slice(0, 10)}`, { view: 'mail', thread: r.thread_id }], { view: 'mail' }, true)}
      ${list('laukia gamybos', o.production.waiting, prod, { view: 'production' })}
      ${list('gaminama', o.production.making, prod, { view: 'production' })}
      ${list('paruošta siųsti', o.production.ready, prod, { view: 'production' })}
      ${list('artėjantys terminai (7 d.)', o.production.upcoming, prod, { view: 'production' })}
      ${list('vėluojantys', o.production.overdue, prod, { view: 'production' }, true)}
      ${list('pateikti pasiūlymai', o.quotes, r => [r.customer_name, `${r.description} · ${r.amount} ${r.currency}`], { view: 'deals' })}
      ${list('neapmokėtos sąskaitos', o.invoices, r => [`${r.invoice_number} ${r.buyer_name || ''}`, `${money(r.total, 2)} · iki ${r.due_date || '—'}`], { view: 'invoices' })}
      ${list('vėluojančios užduotys', o.tasks.overdue, r => [r.title, `terminas ${r.due_date}`], { view: 'todos' }, true)}
      ${list('užduotys per 7 d.', o.tasks.upcoming, r => [r.title, `terminas ${r.due_date}`], { view: 'todos' })}
    </div><div class="mb-foot">Klientu laikomas tas, kas jau pirko, turi sandorį arba kam esate atsakę.${o.otherEmails ? ` Kitų neatsakytų laiškų: ${o.otherEmails} (rasite puslapyje „Laiškai“).` : ''}${o.leads ? ` ${o.leads} sandoriai yra „lead“ stadijoje ir nelaikomi pasiūlymais.` : ''}</div>` };
}

function widgetOrder() {
  const saved = mbPrefs.order.filter(id => WIDGETS[id]);
  return [...saved, ...DEFAULT_ORDER.filter(id => !saved.includes(id))];
}

function renderHome() {
  const root = document.getElementById('view-home');
  charts.forEach(c => !c.isDisposed() && c.dispose());
  charts.clear();
  const note = [
    `Palyginimas su <strong>${ltDate(home.previous.from)} – ${ltDate(home.previous.to)}</strong>`,
    home.store ? `Filtras: <strong>${esc(storeName(home.store))}</strong>${home.unallocated ? ` (neįtraukta ${money(home.unallocated)} bendrų išlaidų)` : ''}` : '',
    home.dataFrom > home.previous.from ? `Pardavimų įrašai prasideda ${ltDate(home.dataFrom)}, todėl palyginimas nepilnas` : '',
    !home.monthSales && home.lastSale ? `Šį mėnesį pardavimų nėra; paskutinis — ${ltDate(home.lastSale)}` : '',
  ].filter(Boolean).join(' · ');
  const visible = widgetOrder().filter(id => !mbPrefs.hidden.includes(id));
  root.innerHTML = `<div class="mb-banner"><span>${note}</span><span style="margin-left:auto;position:relative" class="mb-pop">
      <button type="button" class="mb-chip" id="mb-customize">Tinkinti</button>
      <div class="mb-menu" id="mb-widgets" hidden style="width:300px"></div></span></div>
    ${headCards()}
    <div class="mb-grid">${visible.map(id => {
      const w = widgetBody(id);
      const collapsed = mbPrefs.collapsed.includes(id);
      return `<section class="mb-card ${WIDGET_SPAN[id]}${collapsed ? ' collapsed' : ''}" id="w-${id}" aria-label="${WIDGETS[id]}">
        <div class="mb-head"><h2>${WIDGETS[id]}</h2><span class="sub">${w.sub || ''}</span><div class="right">${w.right || ''}
          <button type="button" class="mb-chip" data-collapse="${id}" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Išskleisti' : 'Suskleisti'}">${collapsed ? '＋' : '－'}</button></div></div>
        ${w.body}</section>`;
    }).join('')}</div>`;
  drawCharts(visible.filter(id => !mbPrefs.collapsed.includes(id)));
  renderNotifications(home.insights);
}

function drawCharts(ids) {
  if (!window.echarts) return;
  const draw = { revenue: drawRevenue, target: drawTarget, markets: drawMarkets, map: drawMap, waterfall: drawWaterfall, cashflow: drawCashflow, expenses: drawExpenses };
  for (const id of ids) draw[id]?.();
}

function renderWidgetMenu() {
  const order = widgetOrder();
  document.getElementById('mb-widgets').innerHTML = order.map((id, i) => `<div class="mb-row" style="align-items:center">
    <label class="grow"><input type="checkbox" data-show="${id}" ${mbPrefs.hidden.includes(id) ? '' : 'checked'}> ${WIDGETS[id]}</label>
    <button type="button" class="mb-chip" data-move="${id}:-1" ${i ? '' : 'disabled'} aria-label="Perkelti aukščiau">↑</button>
    <button type="button" class="mb-chip" data-move="${id}:1" ${i < order.length - 1 ? '' : 'disabled'} aria-label="Perkelti žemiau">↓</button></div>`).join('');
}

function onHomeClick(e) {
  const el = e.target.closest('button, tr, input');
  if (!el) return;
  const d = el.dataset;
  if (el.id === 'mb-customize') { const m = document.getElementById('mb-widgets'); renderWidgetMenu(); m.hidden = !m.hidden; return; }
  if (d.show) { savePrefs({ hidden: el.checked ? mbPrefs.hidden.filter(x => x !== d.show) : [...mbPrefs.hidden, d.show] }); renderHome(); renderWidgetMenu(); document.getElementById('mb-widgets').hidden = false; return; }
  if (d.move) {
    const [id, step] = d.move.split(':');
    const order = widgetOrder();
    const i = order.indexOf(id);
    order.splice(i, 1);
    order.splice(i + Number(step), 0, id);
    savePrefs({ order });
    renderHome(); renderWidgetMenu(); document.getElementById('mb-widgets').hidden = false; return;
  }
  if (d.collapse) { savePrefs({ collapsed: mbPrefs.collapsed.includes(d.collapse) ? mbPrefs.collapsed.filter(x => x !== d.collapse) : [...mbPrefs.collapsed, d.collapse] }); return renderHome(); }
  if (d.grain) { grain = d.grain; el.parentElement.querySelectorAll('[data-grain]').forEach(b => b.classList.toggle('on', b === el)); return drawRevenue(); }
  if (d.series) { hiddenSeries.has(d.series) ? hiddenSeries.delete(d.series) : hiddenSeries.add(d.series); el.classList.toggle('on'); el.setAttribute('aria-pressed', !hiddenSeries.has(d.series)); return drawRevenue(); }
  if (d.basis) { savePrefs({ basis: d.basis }).then(loadHome); return; }
  if (d.action === 'target') {
    const v = prompt(`${home.target.year} m. pajamų tikslas, € (${home.target.basis === 'net' ? 'be PVM' : 'su PVM'}):`, home.target.goal);
    const goal = Number(String(v || '').replace(/[\s€]/g, '').replace(',', '.'));
    if (v !== null && goal > 0) savePrefs({ targets: { ...mbPrefs.targets, [home.target.year]: goal } }).then(loadHome);
    return;
  }
  if (d.storePick !== undefined) return setStoreFilter(d.storePick === home.store ? '' : d.storePick);
  if (d.group) return openDrawer(home.expenses.series.find(s => s.key === d.group).label, x => x.group === d.group);
  if (d.insight) return goTo(home.insights[d.insight].link);
  if (d.link) return goTo(JSON.parse(d.link));
  if (d.goto) return goTo({ view: d.goto, anchor: 'acct-review-panel' });
}

async function loadHome() {
  const root = document.getElementById('view-home');
  const run = ++homeRun;
  if (!home) root.innerHTML = '<div class="mb-skeleton"></div><div class="mb-skeleton" style="height:420px"></div><div class="mb-skeleton"></div>';
  else root.style.opacity = '.55';
  const p = new URLSearchParams({ period: mbPrefs.period, store: mbPrefs.store });
  if (mbPrefs.period === 'custom' && mbPrefs.from && mbPrefs.to) { p.set('from', mbPrefs.from); p.set('to', mbPrefs.to); }
  try {
    const data = await api(`/api/dashboard?${p}`);
    if (run !== homeRun) return;
    home = data;
    const days = home.daily.length;
    grain = days <= 31 ? 'day' : days <= 120 ? 'week' : days <= 900 ? 'month' : 'quarter';
    renderHome();
  } catch (err) {
    if (run !== homeRun) return;
    root.innerHTML = `<div class="mb-error"><strong>Apžvalgos įkelti nepavyko.</strong><div class="mb-foot">${esc(err.message)}</div><p><button type="button" class="mb-btn" onclick="home=null;loadHome()">Bandyti dar kartą</button></p></div>`;
  } finally {
    if (run === homeRun) root.style.opacity = '';
  }
}

function initHome() {
  const root = document.getElementById('view-home');
  root.addEventListener('click', onHomeClick);
  const period = document.getElementById('mb-period');
  const store = document.getElementById('mb-store');
  const range = document.getElementById('mb-range');
  const from = document.getElementById('mb-from');
  const to = document.getElementById('mb-to');
  store.innerHTML = '<option value="">Visi kanalai</option>' + [...window.STORE_LIST.map(s => [s.id, s.name]), ['b2b', 'B2B']].map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  period.value = mbPrefs.period;
  store.value = mbPrefs.store;
  from.value = mbPrefs.from;
  to.value = mbPrefs.to;
  range.hidden = mbPrefs.period !== 'custom';
  period.onchange = () => {
    range.hidden = period.value !== 'custom';
    savePrefs({ period: period.value });
    if (period.value !== 'custom' || (from.value && to.value)) loadHome();
  };
  store.onchange = () => setStoreFilter(store.value);
  const apply = () => {
    if (!from.value || !to.value) return;
    if (from.value > to.value) return toast('Pradžios data vėlesnė už pabaigos', 'error');
    savePrefs({ from: from.value, to: to.value });
    loadHome();
  };
  from.onchange = apply;
  to.onchange = apply;
  window.addEventListener('resize', resizeCharts);
}
