'use strict';

// Main dashboard. All numbers come from GET /api/dashboard; this file only draws them.
const STORE_COLOR = { bloom_lt: '#46b877', mossbloom_dk: '#2bb3cc', mossbloom_de: '#e0a030', mossbloom_nl: '#9a81f0', mossbloom_fr: '#e0697d', b2b: '#a6d94f' };
const GROUP_COLOR = { materials: '#46b877', salaries: '#9a81f0', advertising: '#2bb3cc', shipping: '#e0a030', services: '#e0697d', other: '#8ba399' };
const SERIES = [
  { key: 'net', label: 'Pajamos be PVM', color: '#b4f06a' },
  { key: 'profit', label: 'Veiklos pelnas (įvert.)', color: '#2bb3cc' },
  { key: 'expenses', label: 'Veiklos sąnaudos', color: '#e0a030' },
  { key: 'previous', label: 'Ankstesnio laikotarpio pajamos', color: '#8ba399' },
];
const GRAINS = [['day', 'Dienos'], ['week', 'Savaitės'], ['month', 'Mėnesiai'], ['quarter', 'Ketvirčiai'], ['year', 'Metai'], ['cumulative', 'Kaupiamai']];
const TABS = [['overview', 'Apžvalga', 'layout-dashboard'], ['markets', 'Rinkos ir klientai', 'globe-2'], ['trends', 'Tendencijos', 'trending-up'], ['profit', 'Pelningumas', 'pie-chart']];
// id: [tab, title, grid span, icon]
const WIDGETS = {
  revenue: ['overview', 'Pajamos ir pelnas', 'mb-s8', 'area-chart'],
  target: ['overview', 'Metų tikslas', 'mb-s4', 'target'],
  ops: ['overview', 'Šiandienos darbai', 'mb-s7', 'list-checks'],
  insights: ['overview', 'Įžvalgos', 'mb-s5', 'sparkles'],
  markets: ['overview', 'Rinkos', '', 'store'],
  map: ['markets', 'Europos pardavimų žemėlapis', '', 'map'],
  contribution: ['markets', 'Indėlis pagal kanalą ir šalį', 'mb-s5', 'chart-pie'],
  b2bc: ['markets', 'B2B ir B2C', 'mb-s7', 'building-2'],
  concentration: ['markets', 'Priklausomybė nuo rinkų', 'mb-s4', 'crosshair'],
  customers: ['markets', 'Didžiausi klientai ir B2B projektai', 'mb-s8', 'crown'],
  rolling: ['trends', 'Slenkančios 30 ir 90 dienų pajamos', 'mb-s8', 'activity'],
  best: ['trends', 'Geriausi mėnesiai', 'mb-s4', 'trophy'],
  heatmap: ['trends', 'Pajamų kalendorius', '', 'calendar-days'],
  growth: ['trends', 'Pajamų augimas', 'mb-s6', 'trending-up'],
  aov: ['trends', 'Vidutinis užsakymas', 'mb-s6', 'shopping-cart'],
  yoy: ['trends', 'Palyginimas su praėjusiais metais', '', 'git-compare'],
  waterfall: ['profit', 'Nuo pajamų iki pelno', 'mb-s7', 'bar-chart-3'],
  calculator: ['profit', 'Pelningumo scenarijus', 'mb-s5', 'calculator'],
  margin: ['profit', 'Mėnesio pelno marža', 'mb-s6', 'percent'],
  breakeven: ['profit', 'Lūžio taškas', 'mb-s6', 'scale'],
  cashflow: ['profit', 'Pinigų srautas', 'mb-s6', 'arrow-left-right'],
  expenses: ['profit', 'Išlaidos', 'mb-s6', 'receipt'],
};
const BIZ_LABELS = { mossbloom: 'Mossbloom (bendrai)', b2b: 'Mossbloom B2B', ...Object.fromEntries(window.STORE_LIST.map(s => [s.id, s.name])), shared: 'Bendra (dalis Mossbloom)', other: 'Kitas verslas' };
// ISO alpha-2 → the numeric ids used by the world-atlas map
const ISO_NUM = { AT: '040', BE: '056', BG: '100', HR: '191', CY: '196', CZ: '203', DK: '208', EE: '233', FI: '246', FR: '250', DE: '276', GR: '300', HU: '348', IS: '352', IE: '372', IT: '380', LV: '428', LT: '440', LU: '442', MT: '470', NL: '528', NO: '578', PL: '616', PT: '620', RO: '642', SK: '703', SI: '705', ES: '724', SE: '752', CH: '756', GB: '826', UA: '804', BY: '112', RS: '688', BA: '070', AL: '008', MK: '807', ME: '499', MD: '498' };
const COUNTRY_STORE = Object.fromEntries(window.STORE_LIST.map(s => [s.label, s.id]));
const MONTHS = ['Sau', 'Vas', 'Kov', 'Bal', 'Geg', 'Bir', 'Lie', 'Rgp', 'Rgs', 'Spa', 'Lap', 'Grd'];

let home = null;
let homeRun = 0;
let grain = null;
let scenario = null;
let drawerAllTime = false;
const hiddenSeries = new Set();
const charts = new Map();
let europe = null;

const money = (v, digits = 0) => `${v < 0 ? '−' : ''}€${Math.abs(v || 0).toLocaleString('lt-LT', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const compact = v => (Math.abs(v) >= 1000 ? `${(v / 1000).toLocaleString('lt-LT', { maximumFractionDigits: 1 })}k` : `${Math.round(v)}`);
const short = v => (Math.abs(v) >= 1000 ? `${v < 0 ? '−' : ''}€${compact(Math.abs(v))}` : money(v));
const ltDate = s => (s ? new Date(`${s.slice(0, 10)}T12:00:00`).toLocaleDateString('lt-LT', { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
const ltMonth = m => MONTHS[Number(m.slice(5, 7)) - 1];
const monthName = m => `${ltMonth(m)} ${m.slice(0, 4)}`;
const storeName = id => (id === 'b2b' ? 'B2B' : window.STORE_LIST.find(s => s.id === id)?.name || '—');
const countryName = code => { try { return new Intl.DisplayNames(['lt'], { type: 'region' }).of(code); } catch { return code; } };
const badge = (text, color) => `<span class="mb-cc" style="--c:${color}">${text}</span>`;
const channelCode = id => (id === 'b2b' ? 'B2B' : window.STORE_LIST.find(s => s.id === id)?.label || '—');
const chips = (items, active, attr) => items.map(([v, l]) => `<button type="button" class="mb-chip${v === active ? ' on' : ''}" data-${attr}="${v}">${l}</button>`).join('');
const empty = text => `<div class="mb-empty"><i data-lucide="circle-dashed"></i><div>${text}</div></div>`;

function delta(cur, prev, { inverse = false, points = false } = {}) {
  if (cur == null || prev == null || (!points && !prev)) return '<span class="mb-delta flat" title="Ankstesniu laikotarpiu duomenų nėra">—</span>';
  const v = points ? cur - prev : ((cur - prev) / Math.abs(prev)) * 100;
  const cls = Math.abs(v) < 0.05 ? 'flat' : (v > 0) !== inverse ? 'up' : 'down';
  return `<span class="mb-delta ${cls}">${v > 0 ? '↑' : v < 0 ? '↓' : ''} ${Math.abs(v).toLocaleString('lt-LT', { maximumFractionDigits: 1 })}${points ? ' p.p.' : '%'}</span>`;
}

function spark(values, color, cls = 'spark') {
  if (!values.some(v => v)) return `<svg class="${cls}" aria-hidden="true"></svg>`;
  const w = 200, h = 44, min = Math.min(0, ...values), max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * w},${h - 4 - ((v - min) / (max - min)) * (h - 8)}`).join(' ');
  const gid = `g${color.slice(1)}`;
  return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".35"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><polygon points="0,${h} ${pts} ${w},${h}" fill="url(#${gid})"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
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
const running = () => home.now.slice(0, 7);

// ── Charts ───────────────────────────────────────────────────────────────────
function chart(id, option, onClick) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!window.echarts) { el.innerHTML = empty('Diagramų biblioteka neįsikėlė. Patikrinkite ryšį ir perkraukite puslapį.'); return; }
  charts.get(id)?.dispose();
  el.innerHTML = '';
  const c = echarts.init(el, null, { renderer: 'canvas' });
  c.setOption({
    textStyle: { fontFamily: 'Geist, system-ui, sans-serif', color: '#b4c8bd' },
    animationDuration: 900,
    animationEasing: 'cubicOut',
    aria: { enabled: true },
    ...option,
  });
  if (onClick) c.on('click', onClick);
  charts.set(id, c);
}

function resizeCharts() {
  charts.forEach(c => !c.isDisposed() && c.resize());
}

const tipRow = (color, label, value) => `<div class="mb-tip-row"><i style="background:${color}"></i><span>${label}</span><b>${value}</b></div>`;
const tooltip = extra => ({ className: 'mb-tip', backgroundColor: 'rgba(20,34,28,.96)', borderColor: 'rgba(180,240,106,.28)', borderWidth: 1, padding: [11, 14], textStyle: { color: '#eef6f1', fontSize: 13 }, confine: true, ...extra });
/** Shared tooltip for category charts; `title` turns the axis value into a heading. */
const axisTip = (format, title) => tooltip({
  trigger: 'axis',
  axisPointer: { type: 'line', lineStyle: { color: 'rgba(180,240,106,.45)', width: 1 } },
  formatter: list => `<div class="mb-tip-h">${title ? title(list[0]) : list[0].axisValueLabel}</div>${list.filter(p => p.value != null)
    .map(p => tipRow(p.color?.colorStops ? p.color.colorStops[0].color : p.color, p.seriesName, format(p.value))).join('')}`,
});
const axis = extra => ({ axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: '#8ba399', fontSize: 12.5, margin: 12 }, splitLine: { lineStyle: { color: 'rgba(188,240,206,.08)', type: [3, 5] } }, ...extra });
const catAxis = (data, extra) => axis({ type: 'category', data, splitLine: { show: false }, ...extra });
const valueAxis = extra => axis({ type: 'value', axisLabel: { color: '#8ba399', fontSize: 12.5, formatter: v => (v === 0 ? '0' : `€${compact(v)}`) }, ...extra });
const legend = () => ({ top: 0, right: 0, icon: 'roundRect', itemWidth: 11, itemHeight: 11, itemGap: 18, textStyle: { color: '#b4c8bd', fontSize: 13 }, inactiveColor: '#4d6258' });
const vertical = (from, to) => new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: from }, { offset: 1, color: to }]);
const fade = color => vertical(`${color}66`, `${color}00`);
const barStyle = color => ({ color: vertical(color, `${color}55`), borderRadius: [6, 6, 0, 0] });
// straight segments only: a smoothed line would invent values between the points
const line = (name, data, color, extra) => ({ name, type: 'line', data, symbol: 'circle', symbolSize: 7, showSymbol: data.length <= 31, itemStyle: { color }, lineStyle: { width: 2.6, color, shadowBlur: 14, shadowColor: `${color}77` }, emphasis: { focus: 'series', scale: 1.6 }, ...extra });

const draw = {
  revenue() {
    const cumulative = grain === 'cumulative';
    const g = cumulative ? 'day' : grain;
    const cur = bucket(home.daily, g);
    const prev = bucket(home.previousDaily, g);
    if (!cur.length || !home.daily.some(d => d.net || d.expenses)) return;
    const run = list => { let s = 0; return list.map(v => (s += v || 0)); };
    const values = key => {
      // no records is not the same as no sales: leave the line empty before the data starts
      const raw = key === 'previous' ? cur.map((_, i) => (prev[i] && prev[i].k >= bucketKey(home.dataFrom, g) ? prev[i].net : null)) : cur.map(b => b[key]);
      const out = cumulative ? run(raw).map((v, i) => (raw[i] == null ? null : v)) : raw;
      return out.map(v => (v == null ? null : Math.round(v * 100) / 100));
    };
    const labels = cur.map(b => bucketLabel(b.k, g));
    // the last bucket is still running when it contains today
    const open = !cumulative && g !== 'day' && cur.length > 1 && cur.at(-1).k === bucketKey(home.now, g) && home.period.to >= home.now;
    const series = SERIES.filter(s => !hiddenSeries.has(s.key) && !(cumulative && s.key !== 'net' && s.key !== 'previous')).map(s => line(s.label, values(s.key), s.color, {
      showSymbol: cur.length <= 31,
      lineStyle: s.key === 'previous' ? { width: 1.6, type: 'dashed', color: s.color } : { width: s.key === 'net' ? 3.2 : 2.2, color: s.color, shadowBlur: 16, shadowColor: `${s.color}88` },
      areaStyle: s.key === 'net' ? { color: fade(s.color) } : undefined,
    }));
    if (open && series.length) series[0].markArea = { silent: true, itemStyle: { color: 'rgba(224,160,48,.09)' }, label: { color: '#e0a030', fontSize: 12, position: 'insideTopRight', formatter: 'Nebaigtas' }, data: [[{ xAxis: labels.at(-2) }, { xAxis: labels.at(-1) }]] };
    chart('c-revenue', {
      grid: { left: 6, right: 30, top: 18, bottom: cur.length > 40 ? 50 : 6, containLabel: true },
      tooltip: axisTip(v => money(v, 2), p => `${p.axisValueLabel}${open && p.dataIndex === cur.length - 1 ? ' · nebaigtas laikotarpis' : ''}`),
      xAxis: catAxis(labels, { boundaryGap: false }),
      yAxis: valueAxis(),
      dataZoom: cur.length > 40 ? [{ type: 'inside' }, { type: 'slider', height: 20, bottom: 6, borderColor: 'transparent', backgroundColor: 'rgba(188,240,206,.04)', fillerColor: 'rgba(180,240,106,.14)', textStyle: { color: '#8ba399' } }] : [],
      series,
    });
  },
  target() {
    const t = home.target;
    chart('c-target-line', {
      grid: { left: 4, right: 10, top: 10, bottom: 2, containLabel: true },
      tooltip: axisTip(v => money(v)),
      xAxis: catAxis(t.months.map(m => ltMonth(m.m)), { boundaryGap: false }),
      yAxis: valueAxis(),
      series: [
        line('Faktas', t.months.map(m => m.cumulative), '#b4f06a', { showSymbol: false, areaStyle: { color: fade('#b4f06a') } }),
        line('Tikslas', t.months.map(m => Math.round(m.targetCumulative)), '#8ba399', { showSymbol: false, lineStyle: { width: 1.6, type: 'dashed', color: '#8ba399' } }),
      ],
    });
  },
  async map() {
    const el = document.getElementById('c-map');
    if (!el) return;
    try { await loadEurope(); }
    catch { el.innerHTML = empty('Žemėlapio duomenų įkelti nepavyko. Šalių sąrašas dešinėje.'); return; }
    const list = home.countries.list;
    const max = Math.max(1, ...list.map(c => c.revenue));
    chart('c-map', {
      tooltip: tooltip({ trigger: 'item', formatter: p => {
        const c = list.find(x => x.code === p.name);
        return `<div class="mb-tip-h">${countryName(p.name)}</div>${c ? tipRow('#b4f06a', 'Pajamos be PVM', money(c.revenue, 2)) + tipRow('#2bb3cc', 'Užsakymai', c.orders) : 'Užsakymų šiuo laikotarpiu nėra'}`;
      } }),
      series: [{
        type: 'map', map: 'europe', roam: true, scaleLimit: { min: 0.6, max: 7 }, aspectScale: 0.58, left: 0, right: 0, top: 0, bottom: 0, boundingCoords: [[-9, 66], [31, 43]],
        itemStyle: { areaColor: '#17261f', borderColor: 'rgba(188,240,206,.26)', borderWidth: 0.8 },
        emphasis: { itemStyle: { areaColor: '#3a7a55', borderColor: '#d9ffb0', borderWidth: 1.6, shadowBlur: 22, shadowColor: 'rgba(180,240,106,.6)' }, label: { show: false } },
        select: { disabled: true },
        data: list.map(c => {
          // square-root scale, so a small market is still clearly lit
          const k = Math.sqrt(c.revenue / max);
          return {
            name: c.code, value: c.revenue,
            itemStyle: { areaColor: `rgb(${Math.round(46 + 134 * k)}, ${Math.round(110 + 130 * k)}, ${Math.round(78 + 28 * k)})`, borderColor: '#d9ffb0', borderWidth: 1.2, shadowBlur: 18, shadowColor: 'rgba(180,240,106,.45)' },
            label: { show: true, formatter: `{n|${countryName(c.code)}}\n{v|${short(c.revenue)}}`, backgroundColor: 'rgba(9,16,13,.9)', borderColor: 'rgba(180,240,106,.4)', borderWidth: 1, borderRadius: 8, padding: [6, 9], rich: { n: { color: '#b4c8bd', fontSize: 11, lineHeight: 15 }, v: { color: '#eef6f1', fontSize: 14, fontWeight: 700, lineHeight: 18 } } },
          };
        }),
      }],
    }, p => (COUNTRY_STORE[p.name] ? setStoreFilter(COUNTRY_STORE[p.name]) : toast(`${countryName(p.name)}: atskiros parduotuvės nėra`)));
  },
  contribution() {
    const donut = (id, data, title) => chart(id, {
      tooltip: tooltip({ trigger: 'item', formatter: p => `<div class="mb-tip-h">${p.name}</div>${tipRow(p.color, 'Pajamos', money(p.value, 2))}${tipRow(p.color, 'Dalis', `${p.percent}%`)}` }),
      legend: { bottom: 0, icon: 'circle', itemWidth: 9, textStyle: { color: '#b4c8bd', fontSize: 12 } },
      title: { text: title, left: 'center', top: '35%', textStyle: { color: '#8ba399', fontSize: 13, fontWeight: 500 } },
      series: [{ type: 'pie', radius: ['50%', '74%'], center: ['50%', '39%'], padAngle: 2, itemStyle: { borderRadius: 8 }, label: { show: false }, emphasis: { scaleSize: 9, itemStyle: { shadowBlur: 24, shadowColor: 'rgba(180,240,106,.45)' } }, data }],
    });
    const channels = home.markets.filter(m => m.revenue > 0).map(m => ({ name: m.name, value: Math.round(m.revenue * 100) / 100, itemStyle: { color: STORE_COLOR[m.id] } }));
    const palette = ['#46b877', '#2bb3cc', '#e0a030', '#9a81f0', '#e0697d', '#a6d94f', '#8ba399'];
    const countries = [...home.countries.list.map((c, i) => ({ name: countryName(c.code), value: Math.round(c.revenue * 100) / 100, itemStyle: { color: palette[i % palette.length] } })),
      ...(home.countries.unknown > 0 ? [{ name: 'Nežinoma', value: Math.round(home.countries.unknown * 100) / 100, itemStyle: { color: '#4d6258' } }] : [])];
    if (channels.length) donut('c-channel', channels, 'Kanalai');
    if (countries.length) donut('c-country', countries, 'Šalys');
  },
  b2bc() {
    const h = home.history.slice(-12);
    chart('c-b2bc', {
      grid: { left: 4, right: 6, top: 38, bottom: 4, containLabel: true },
      legend: legend(),
      tooltip: axisTip(v => money(v), p => `${p.axisValueLabel}${p.dataIndex === h.length - 1 ? ' · nebaigtas mėnuo' : ''}`),
      xAxis: catAxis(h.map(m => `${ltMonth(m.m)} ${m.m.slice(2, 4)}`)),
      yAxis: valueAxis(),
      series: [
        { name: 'B2B', type: 'bar', stack: 's', barMaxWidth: 34, data: h.map(m => Math.round(m.b2b)), itemStyle: { color: vertical('#a6d94f', '#5f8f2e') } },
        { name: 'B2C (internetinės parduotuvės)', type: 'bar', stack: 's', barMaxWidth: 34, data: h.map(m => Math.round(m.b2c)), itemStyle: barStyle('#2bb3cc') },
      ],
    });
  },
  rolling() {
    const s = home.rolling.series;
    chart('c-rolling', {
      grid: { left: 4, right: 10, top: 38, bottom: 4, containLabel: true },
      legend: legend(),
      tooltip: axisTip(v => money(v), p => ltDate(s[p.dataIndex].d)),
      xAxis: catAxis(s.map(x => `${ltMonth(x.d)} ${x.d.slice(2, 4)}`), { boundaryGap: false, axisLabel: { color: '#8ba399', fontSize: 12.5, interval: i => s[i].d.endsWith('-01') } }),
      yAxis: valueAxis(),
      series: [
        line('Paskutinės 90 d.', s.map(x => Math.round(x.r90)), '#2bb3cc', { showSymbol: false, areaStyle: { color: fade('#2bb3cc') } }),
        line('Paskutinės 30 d.', s.map(x => Math.round(x.r30)), '#b4f06a', { showSymbol: false }),
      ],
    });
  },
  heatmap() {
    const days = home.heatmap;
    const values = days.map(d => d[1]).filter(v => v > 0).sort((a, b) => a - b);
    // one huge B2B day must not wash out every other day
    const top = values[Math.floor(values.length * 0.92)] || values.at(-1) || 1;
    chart('c-heatmap', {
      tooltip: tooltip({ trigger: 'item', formatter: p => `<div class="mb-tip-h">${ltDate(p.value[0])}</div>${tipRow('#b4f06a', 'Pajamos be PVM', money(p.value[1], 2))}` }),
      visualMap: { min: 0, max: top, orient: 'horizontal', right: 0, bottom: 0, text: [`${short(top)}+`, '€0'], textStyle: { color: '#8ba399' }, inRange: { color: ['#15231d', '#1f4a33', '#2f7d4f', '#63b85a', '#d4ff8f'] } },
      calendar: { top: 28, left: 44, right: 8, bottom: 40, range: [days[0][0], days.at(-1)[0]], cellSize: ['auto', 'auto'], splitLine: { show: false }, itemStyle: { color: '#121d18', borderColor: '#0d1511', borderWidth: 4 },
        dayLabel: { firstDay: 1, nameMap: ['S', 'P', 'A', 'T', 'K', 'Pn', 'Š'], color: '#8ba399' }, monthLabel: { nameMap: MONTHS, color: '#b4c8bd', fontSize: 12 }, yearLabel: { show: false } },
      series: [{ type: 'heatmap', coordinateSystem: 'calendar', data: days, itemStyle: { borderRadius: 4 }, emphasis: { itemStyle: { borderColor: '#eef6f1', borderWidth: 1 } } }],
    });
  },
  growth() {
    const h = home.history.slice(-13);
    const data = h.slice(1).map((m, i) => ({ m: m.m, v: !m.incomplete && h[i].net ? ((m.net - h[i].net) / h[i].net) * 100 : null }));
    chart('c-growth', {
      grid: { left: 4, right: 6, top: 14, bottom: 4, containLabel: true },
      tooltip: axisTip(v => `${v > 0 ? '+' : ''}${v}%`),
      xAxis: catAxis(data.map(d => `${ltMonth(d.m)}${d.m === running() ? '*' : ''}`)),
      yAxis: valueAxis({ axisLabel: { color: '#8ba399', fontSize: 12.5, formatter: '{value}%' }, max: v => Math.min(Math.ceil(v.max / 50) * 50, 300) }),
      series: [{ name: 'Pokytis nuo ankstesnio mėnesio', type: 'bar', barMaxWidth: 30, data: data.map(d => (d.v == null ? null : { value: Math.round(d.v), itemStyle: d.v >= 0 ? barStyle('#8fd14f') : { color: vertical('#e0697d55', '#e0697d'), borderRadius: [0, 0, 6, 6] } })) }],
    });
  },
  aov() {
    const h = home.history.slice(-12);
    chart('c-aov', {
      grid: { left: 4, right: 12, top: 14, bottom: 4, containLabel: true },
      tooltip: axisTip(v => money(v)),
      xAxis: catAxis(h.map(m => `${ltMonth(m.m)}${m.incomplete ? '*' : ''}`), { boundaryGap: false }),
      yAxis: valueAxis(),
      series: [line('Vidutinis užsakymas su PVM', h.map(m => (m.aov == null ? null : Math.round(m.aov))), '#9a81f0', { showSymbol: true, areaStyle: { color: fade('#9a81f0') } })],
    });
  },
  yoy() {
    const year = Number(home.now.slice(0, 4));
    const get = (y, key) => MONTHS.map((_, i) => {
      const h = home.history.find(x => x.m === `${y}-${String(i + 1).padStart(2, '0')}`);
      return !h || h.empty || h.m < home.dataFrom.slice(0, 7) ? null : Math.round(h[key]);
    });
    chart('c-yoy', {
      grid: { left: 4, right: 6, top: 38, bottom: 4, containLabel: true },
      legend: legend(),
      tooltip: axisTip(v => money(v)),
      xAxis: catAxis(MONTHS),
      yAxis: valueAxis(),
      series: [
        { name: `${year - 1} B2C`, type: 'bar', barMaxWidth: 22, data: get(year - 1, 'b2c'), itemStyle: barStyle('#66807a') },
        { name: `${year} B2C`, type: 'bar', barMaxWidth: 22, data: get(year, 'b2c'), itemStyle: barStyle('#2bb3cc') },
        line(`${year} iš viso su B2B`, get(year, 'net'), '#b4f06a', { showSymbol: true }),
      ],
    });
  },
  waterfall() {
    const w = home.waterfall;
    let level = 0;
    // every bar is a [from, to] span, so steps that cross zero are drawn correctly
    const data = w.map((s, n) => {
      const from = s.total ? 0 : level;
      level = s.total ? s.value : level + s.value;
      const color = !s.total ? '#d0714a' : s.value < 0 ? '#f2766f' : s.key === 'profit' ? '#b4f06a' : '#46b877';
      return { value: [n, from, level], itemStyle: { color } };
    });
    chart('c-waterfall', {
      grid: { left: 4, right: 4, top: 30, bottom: 4, containLabel: true },
      tooltip: tooltip({ trigger: 'item', formatter: p => `<div class="mb-tip-h">${w[p.dataIndex].label}</div>${tipRow('#b4f06a', 'Suma', money(w[p.dataIndex].value, 2))}` }),
      xAxis: catAxis(w.map(s => s.label.replace(' (įvert.)', '')), { axisLabel: { color: '#8ba399', fontSize: 11.5, interval: 0, width: Math.max(48, Math.floor((document.getElementById('c-waterfall')?.clientWidth || 640) / w.length) - 6), overflow: 'break' } }),
      yAxis: valueAxis(),
      series: [{
        type: 'custom', data, encode: { x: 0, y: [1, 2] },
        renderItem: (params, api) => {
          const [x, top] = api.coord([api.value(0), Math.max(api.value(1), api.value(2))]);
          const bottom = api.coord([api.value(0), Math.min(api.value(1), api.value(2))])[1];
          const width = Math.min(52, api.size([1, 0])[0] * 0.64);
          const color = api.visual('color');
          return { type: 'group', children: [
            { type: 'rect', shape: { x: x - width / 2, y: top, width, height: Math.max(2, bottom - top), r: 6 }, style: { fill: color, shadowBlur: 16, shadowColor: `${color}55` } },
            { type: 'text', style: { x, y: top - 6, text: compact(w[params.dataIndex].value), textAlign: 'center', textVerticalAlign: 'bottom', fill: '#eef6f1', fontSize: 13, fontWeight: 600 } },
          ] };
        },
      }],
    }, p => {
      const key = w[p.dataIndex]?.key;
      if (['salaries', 'advertising', 'shipping', 'other'].includes(key)) openDrawer(w[p.dataIndex].label, e => e.kind === 'operating' && (key === 'other' ? ['services', 'other'].includes(e.group) : e.group === key));
    });
  },
  margin() {
    const h = home.history.slice(-12);
    chart('c-margin', {
      grid: { left: 4, right: 8, top: 14, bottom: 4, containLabel: true },
      tooltip: axisTip(v => `${v}%`, p => `${monthName(h[p.dataIndex].m)}${h[p.dataIndex].unclassified ? ` · neįtraukta ${money(h[p.dataIndex].unclassified)}` : ''}`),
      xAxis: catAxis(h.map(m => `${ltMonth(m.m)}${m.incomplete ? '*' : ''}`)),
      yAxis: valueAxis({ axisLabel: { color: '#8ba399', fontSize: 12.5, formatter: '{value}%' }, min: v => Math.max(-100, Math.floor(Math.min(0, v.min) / 20) * 20) }),
      series: [{ name: 'Veiklos pelno marža', type: 'bar', barMaxWidth: 30, data: h.map(m => (m.margin == null || m.incomplete ? null : { value: Math.round(m.margin), itemStyle: m.margin < 0 ? { color: '#f2766f', borderRadius: 6 } : m.unclassified ? { color: 'rgba(224,160,48,.55)', borderColor: '#e0a030', borderWidth: 1.5, borderType: 'dashed', borderRadius: [6, 6, 0, 0] } : barStyle('#46b877') })) }],
    });
  },
  breakeven() {
    const h = home.history.slice(-12);
    chart('c-breakeven', {
      grid: { left: 4, right: 8, top: 38, bottom: 4, containLabel: true },
      legend: legend(),
      tooltip: axisTip(v => money(v), p => `${monthName(h[p.dataIndex].m)}${h[p.dataIndex].incomplete ? ' · nebaigtas' : ''}`),
      xAxis: catAxis(h.map(m => `${ltMonth(m.m)}${m.incomplete ? '*' : ''}`)),
      yAxis: valueAxis(),
      series: [
        { name: 'Pajamos be PVM', type: 'bar', barMaxWidth: 28, data: h.map(m => Math.round(m.net)), itemStyle: barStyle('#46b877') },
        line('Lūžio taškas', h.map(m => (m.breakEven == null ? null : Math.round(m.breakEven))), '#e0a030', { showSymbol: true }),
      ],
    });
  },
  cashflow() {
    const months = bucket(home.daily, 'month');
    chart('c-cashflow', {
      grid: { left: 4, right: 8, top: 38, bottom: 4, containLabel: true },
      legend: legend(),
      tooltip: axisTip(v => money(v, 2), p => `${p.axisValueLabel}${months[p.dataIndex].k === running() ? ' · nebaigtas mėnuo' : ''}`),
      xAxis: catAxis(months.map(m => `${bucketLabel(m.k, 'month')}${m.k === running() ? '*' : ''}`)),
      yAxis: valueAxis(),
      series: [
        { name: 'Gauta', type: 'bar', data: months.map(m => Math.round(m.cashIn)), barMaxWidth: 18, itemStyle: barStyle('#46b877') },
        { name: 'Sumokėta', type: 'bar', data: months.map(m => Math.round(m.cashOut)), barMaxWidth: 18, itemStyle: barStyle('#d0714a') },
        line('Grynas srautas', months.map(m => Math.round(m.cashIn - m.cashOut)), '#eef6f1', { showSymbol: true }),
      ],
    });
  },
  expenses() {
    const x = home.expenses;
    const used = x.series.filter(s => s.value > 0);
    if (used.length) chart('c-expense-donut', {
      tooltip: tooltip({ trigger: 'item', formatter: p => `<div class="mb-tip-h">${p.name}</div>${tipRow(p.color, 'Suma', money(p.value, 2))}${tipRow(p.color, 'Dalis', `${p.percent}%`)}` }),
      series: [{ type: 'pie', radius: ['64%', '90%'], padAngle: 2, itemStyle: { borderRadius: 7 }, label: { show: true, position: 'center', formatter: () => `{a|${short(used.reduce((s, r) => s + r.value, 0))}}\n{b|priskirta}`, rich: { a: { color: '#eef6f1', fontSize: 22, fontWeight: 700, lineHeight: 28 }, b: { color: '#8ba399', fontSize: 12 } } }, data: used.map(s => ({ name: s.label, value: Math.round(s.value * 100) / 100, key: s.key, itemStyle: { color: GROUP_COLOR[s.key] } })) }],
    }, p => openDrawer(p.name, e => e.group === p.data.key));
    chart('c-expense-months', {
      grid: { left: 4, right: 4, top: 10, bottom: 4, containLabel: true },
      tooltip: axisTip(v => money(v)),
      xAxis: catAxis(x.months.map(m => `${ltMonth(m)}${m === running() ? '*' : ''}`)),
      yAxis: valueAxis(),
      series: x.series.map(s => ({ name: s.label, type: 'bar', stack: 'e', barMaxWidth: 26, data: s.monthly.map(v => Math.round(v)), itemStyle: { color: GROUP_COLOR[s.key], borderColor: '#101815', borderWidth: 1 }, emphasis: { focus: 'series' } })),
    });
  },
};

async function loadEurope() {
  if (europe) return europe;
  const world = await fetch('https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json').then(r => r.json());
  const geo = topojson.feature(world, world.objects.countries);
  const byNum = Object.fromEntries(Object.entries(ISO_NUM).map(([a, n]) => [n, a]));
  geo.features = geo.features.filter(f => byNum[f.id] && byNum[f.id] !== 'IS');
  // drop overseas territories and Arctic islands, which would shrink mainland Europe
  const inEurope = polygon => polygon[0].some(([lon, lat]) => lon > -12 && lon < 42 && lat > 35 && lat < 71.5);
  geo.features.forEach(f => {
    f.properties.name = byNum[f.id];
    if (f.geometry.type === 'MultiPolygon') f.geometry.coordinates = f.geometry.coordinates.filter(inEurope);
  });
  echarts.registerMap('europe', geo);
  return (europe = true);
}

// ── Drawers ──────────────────────────────────────────────────────────────────
function showDrawer(html) {
  const el = document.getElementById('mb-drawer');
  el.innerHTML = html;
  el.hidden = false;
  document.getElementById('mb-drawer-close').onclick = () => { el.hidden = true; };
  return el;
}
const drawerHead = (title, sub) => `<div class="mb-head"><div class="titles"><h2>${esc(title)}</h2><span class="sub">${sub}</span></div><div class="right"><button type="button" class="mb-chip" id="mb-drawer-close">Uždaryti</button></div></div>`;

function openDrawer(title, filter) {
  const rows = home.expenses.items.filter(e => e.amount && filter(e)).sort((a, b) => b.amount - a.amount);
  const el = showDrawer(`${drawerHead(title, `${rows.length} įr. · ${money(rows.reduce((s, r) => s + r.amount, 0), 2)}`)}
    ${rows.length ? `<table class="mb-table"><thead><tr><th>Data</th><th>Išlaida</th><th class="n">Suma</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.date)}</td><td>${esc(r.label)}</td><td class="n">${money(r.amount, 2)}</td></tr>`).join('')}</tbody></table>` : empty('Sandorių nėra. Jei tikėjotės jų čia, jie tikriausiai dar neklasifikuoti.')}`);
  el.onclick = el.onchange = null;
}

/** Unclassified spending grouped by the sheet's own type, with bulk assignment. */
function openUnclassified(openType) {
  const items = home.unclassified.filter(i => drawerAllTime || (i.date >= home.period.from && i.date <= home.period.to));
  const groups = new Map();
  for (const i of items) {
    const g = groups.get(i.type) || { type: i.type, rows: [], sum: 0 };
    g.rows.push(i);
    g.sum += i.amount;
    groups.set(i.type, g);
  }
  const kindNote = rows => {
    const kinds = new Set(rows.map(r => r.kind));
    if (kinds.size > 1) return 'mišrios';
    return { operating: 'mažina pelną', material: 'medžiagos (maržoje)', vat: 'PVM — tik pinigų srautui', transfer: 'pervedimai — tik pinigų srautui', profit_tax: 'pelno mokestis' }[[...kinds][0]];
  };
  const select = `<select class="mb-control" data-biz aria-label="Priskirti"><option value="">Pasirinkite, kam priskirti…</option>${Object.entries(BIZ_LABELS).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
    <input type="number" class="mb-control" data-share min="0" max="100" value="50" title="Mossbloom dalis %, tik bendroms išlaidoms" style="width:76px" hidden>`;
  const el = showDrawer(`${drawerHead('Neklasifikuotos išlaidos', `${items.length} įr. · ${money(items.reduce((s, r) => s + r.amount, 0), 2)}`)}
    <div class="mb-head">${chips([['period', 'Pasirinktas laikotarpis'], ['all', 'Visas laikas']], drawerAllTime ? 'all' : 'period', 'scope')}</div>
    <p class="mb-foot">Pasirinkite, kam priklauso visa grupė, arba išskleiskite ir pažymėkite atskirus įrašus. „Google Sheets“ lentelė nekeičiama.</p>
    ${[...groups.values()].sort((a, b) => b.sum - a.sum).map(g => `<details class="mb-group warn" data-type="${esc(g.type)}"${g.type === openType ? ' open' : ''}>
      <summary><span><b>${esc(g.type)}</b><small>${g.rows.length} įr. · ${kindNote(g.rows)}</small></span><strong>${money(g.sum)}</strong></summary>
      <div class="mb-assign">${select}<button type="button" class="mb-btn" data-assign="rule">Visai grupei (ir ateityje)</button><button type="button" class="mb-btn ghost" data-assign="ids">Tik pažymėtiems</button></div>
      <table class="mb-table"><tbody>${g.rows.sort((a, b) => b.date.localeCompare(a.date)).map(r => `<tr><td><input type="checkbox" value="${r.id}" aria-label="Pažymėti"></td><td>${r.date}</td><td>${esc(r.note || '—')}</td><td class="n">${money(r.amount, 2)}</td></tr>`).join('')}</tbody></table>
    </details>`).join('') || empty('Viskas priskirta.')}`);

  el.onchange = e => {
    if (e.target.matches('[data-biz]')) e.target.parentElement.querySelector('[data-share]').hidden = e.target.value !== 'shared';
  };
  el.onclick = async e => {
    if (e.target.closest('#mb-drawer-close')) return;
    const scope = e.target.closest('[data-scope]');
    if (scope) { drawerAllTime = scope.dataset.scope === 'all'; return openUnclassified(openType); }
    const btn = e.target.closest('[data-assign]');
    if (!btn) return;
    const box = btn.closest('.mb-group');
    const type = box.dataset.type;
    const biz = box.querySelector('[data-biz]').value;
    const body = { biz, share_pct: box.querySelector('[data-share]').value };
    const ids = [...box.querySelectorAll('tbody input:checked')].map(i => Number(i.value));
    if (!biz) return toast('Pirma pasirinkite, kam priskirti', 'error');
    if (btn.dataset.assign === 'ids' && !ids.length) return toast('Nepažymėtas nė vienas įrašas', 'error');
    if (btn.dataset.assign === 'rule' && type === 'Be tipo') return toast('Šiems įrašams taisyklės sukurti negalima, pažymėkite juos', 'error');
    if (btn.dataset.assign === 'rule' && !confirm(`Priskirti visas „${type}“ išlaidas (ir būsimas) → ${BIZ_LABELS[biz]}?\nTaisyklę vėliau galėsite ištrinti puslapyje „Apskaita“.`)) return;
    btn.disabled = true;
    try {
      if (btn.dataset.assign === 'rule') await api('/api/accounting/rules', { method: 'POST', body: JSON.stringify({ category: type, ...body }) });
      else await api('/api/accounting/classify', { method: 'POST', body: JSON.stringify({ ids, ...body }) });
      await loadHome();
      // a rule never overrides a manual choice, so say when something stayed behind
      const left = btn.dataset.assign === 'rule' && biz ? home.unclassified.filter(i => i.type === type).length : 0;
      toast(left ? `Taisyklė sukurta, bet ${left} įr. pažymėti rankiniu būdu. Pažymėkite juos ir spauskite „Tik pažymėtiems“.` : 'Priskirta', left ? 'error' : 'success');
      openUnclassified(type);
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 'error');
    }
  };
}

// ── Header cards ─────────────────────────────────────────────────────────────
const counted = (value, kind = 'money') => `<span data-count="${value}" data-kind="${kind}">${kind === 'money' ? money(value) : value.toLocaleString('lt-LT')}</span>`;

function animateCounts(root) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) return;
  const start = performance.now();
  const nodes = [...root.querySelectorAll('[data-count]')];
  const step = t => {
    const k = 1 - Math.pow(1 - Math.min(1, Math.max(0, t - start) / 900), 3);
    for (const n of nodes) {
      const v = Math.round(Number(n.dataset.count) * k);
      n.textContent = n.dataset.kind === 'money' ? money(v) : v.toLocaleString('lt-LT');
    }
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function headCards() {
  const c = home.kpi.current, p = home.kpi.previous, q = home.quality;
  const series = bucket(home.daily, home.daily.length > 92 ? 'week' : 'day');
  const flag = q.count ? '<span class="mb-flag" title="Neįtrauktos neklasifikuotos išlaidos">Nepilna</span>' : '';
  const hero = (cls, icon, label, value, d, note, values, color) => `<article class="mb-hero ${cls}">
    <div class="label"><span class="mb-ico" style="--c:${color}"><i data-lucide="${icon}"></i></span>${label}</div>
    <div class="value">${value}</div><div class="note">${d}<span>${note}</span></div>${spark(values, color)}</article>`;
  const vs = 'nei ankstesnį laikotarpį';
  const small = (icon, label, value, extra) => `<div><div class="label"><i data-lucide="${icon}"></i>${label}</div><div class="value">${value}</div>${extra}</div>`;
  return `<section class="mb-heroes">
    ${hero('lead', 'euro', 'Pajamos be PVM', counted(c.netIncomeEUR), delta(c.netIncomeEUR, p.netIncomeEUR), vs, series.map(b => b.net), '#b4f06a')}
    ${hero('teal', 'trending-up', `Veiklos pelnas (įvert.)${flag}`, counted(c.profitEUR), delta(c.profitEUR, p.profitEUR), q.profitAtRisk ? `gali būti mažesnis iki ${short(q.profitAtRisk)}` : vs, series.map(b => b.profit), '#2bb3cc')}
    ${hero('violet', 'wallet', `Pinigų srautas${flag}`, counted(c.cashFlowEUR), delta(c.cashFlowEUR, p.cashFlowEUR), 'gauta minus sumokėta', series.map(b => b.cashIn - b.cashOut), '#9a81f0')}
    ${hero('amber', 'shopping-bag', 'Užsakymai', counted(c.orderCount, 'count'), delta(c.orderCount, p.orderCount), vs, series.map(b => b.orders), '#e0a030')}
  </section>
  <section class="mb-strip" aria-label="Papildomi rodikliai">
    ${small('receipt', 'Pajamos su PVM', money(c.incomeEUR), delta(c.incomeEUR, p.incomeEUR))}
    ${small('layers', 'Bendrasis pelnas (įvert.)', money(c.grossProfitEUR), delta(c.grossProfitEUR, p.grossProfitEUR))}
    ${small('percent', 'Pelno marža (įvert.)', c.netIncomeEUR ? `${c.profitMarginPct.toLocaleString('lt-LT', { maximumFractionDigits: 1 })}%` : '—', c.netIncomeEUR && p.netIncomeEUR ? delta(c.profitMarginPct, p.profitMarginPct, { points: true }) : delta(null, null))}
    ${small('shopping-cart', 'Vidutinis užsakymas', c.orderCount ? money(c.avgOrderEUR) : '—', delta(c.orderCount ? c.avgOrderEUR : null, p.avgOrderEUR))}
    ${small('banknote', 'Faktinės išlaidos', money(c.cashOutEUR), delta(c.cashOutEUR, p.cashOutEUR, { inverse: true }))}
    ${small('clock', 'Laukiama apmokėjimų', money(c.outstandingEUR), '<span class="mb-delta flat">neįskaičiuota</span>')}
  </section>`;
}

function qualityBanner() {
  const q = home.quality;
  if (!q.count) return '';
  return `<section class="mb-quality" role="status">
    <div class="ring" style="--p:${q.pct.toFixed(1)}"><b>${Math.round(q.pct)}%</b></div>
    <div class="text"><strong>Pelno ir pinigų srauto skaičiai nepilni</strong>
      <span>Priskirta ${Math.round(q.pct)}% išlaidų sumos. Neįtraukta ${money(q.unclassified)} (${q.count} įr.): pelnas gali būti mažesnis iki <b>${money(q.profitAtRisk)}</b>, pinigų srautas — iki <b>${money(q.cashAtRisk)}</b>.</span></div>
    <button type="button" class="mb-btn" data-action="classify">Priskirti išlaidas</button></section>`;
}

// ── Widgets ──────────────────────────────────────────────────────────────────
const chartBox = (id, cls = '') => `<div id="${id}" class="mb-chart ${cls}"></div>`;
const foot = text => `<div class="mb-foot">${text}</div>`;
const HISTORY = 'Paskutiniai 12 mėn., nepriklauso nuo laikotarpio filtro';

const body = {
  revenue: () => ({ sub: `${ltDate(home.period.from)} – ${ltDate(home.period.to)}`, right: chips(GRAINS, grain, 'grain'),
    html: `<div class="mb-legend">${SERIES.map(s => `<button type="button" class="mb-chip${hiddenSeries.has(s.key) ? '' : ' on'}" data-series="${s.key}" aria-pressed="${!hiddenSeries.has(s.key)}"><span class="swatch" style="background:${s.color}"></span>${s.label}</button>`).join('')}</div>
      <div id="c-revenue" class="mb-chart grow">${home.daily.some(d => d.net || d.expenses) ? '' : empty('Šiuo laikotarpiu pardavimų ir išlaidų nėra')}</div>` }),
  target() {
    const t = home.target;
    const pace = ((t.achieved - t.paceGap) / t.goal) * 100;
    return { sub: `${t.year} m.`, right: `${chips([['gross', 'su PVM'], ['net', 'be PVM']], t.basis, 'basis')}<button type="button" class="mb-chip" data-action="target">Keisti</button>`,
      html: `<div class="mb-target-big">${counted(t.achieved)}<small>iš ${money(t.goal)}</small></div>
      <div class="mb-progress" role="progressbar" aria-valuenow="${Math.round(t.achievedPct)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${Math.min(100, t.achievedPct)}%"></span><i style="left:${Math.min(100, pace)}%" title="Kiek turėjo būti pasiekta šiandien"></i></div>
      <div class="mb-progress-labels"><b>${t.achievedPct.toLocaleString('lt-LT', { maximumFractionDigits: 1 })}%</b><span class="${t.paceGap >= 0 ? 'good' : 'bad'}">${t.paceGap >= 0 ? 'Lenkiame tempą' : 'Atsiliekame'} ${money(Math.abs(t.paceGap))}</span></div>
      <dl class="mb-facts">
        <div><dt>Liko</dt><dd>${money(t.remaining)}</dd></div>
        <div><dt>Reikia per mėnesį</dt><dd>${money(t.requiredMonthly)}</dd></div>
        <div><dt>Reikia per dieną</dt><dd>${money(t.requiredDaily)}</dd></div>
        <div><dt>Liko dienų</dt><dd>${t.daysLeft}</dd></div>
        <div><dt>Prognozė pagal tempą</dt><dd>${money(t.runRate)}</dd></div>
        <div><dt>Su sezoniškumu</dt><dd>${t.seasonal ? money(t.seasonal) : 'Nėra'}</dd></div>
      </dl>
      ${chartBox('c-target-line', 'mini')}
      ${foot(`${t.seasonalWhy ? `Sezoninės prognozės nėra: ${esc(t.seasonalWhy)}. ` : ''}Prognozės nėra garantija.`)}` };
  },
  ops() {
    const o = home.operations;
    const prod = r => [`${r.order_number} ${r.product_name}`, `${storeName(r.store_id)} · terminas ${r.due_date || '—'}`];
    const all = [
      ['alert-triangle', 'Vėluojanti gamyba', o.production.overdue, prod, { view: 'production' }, 'bad'],
      ['mail', 'Klientai laukia atsakymo', o.emails, r => [r.subject || '(be temos)', `${r.from_name || r.from_email} · ${storeName(r.store_id)} · ${r.date.slice(0, 10)}`, { view: 'mail', thread: r.thread_id }], { view: 'mail' }, 'bad'],
      ['alarm-clock', 'Vėluojančios užduotys', o.tasks.overdue, r => [r.title, `terminas ${r.due_date}`], { view: 'todos' }, 'bad'],
      ['shopping-bag', 'Nauji užsakymai', o.open, r => [`#${r.order_id} ${r.customer_name || ''}`, `${storeName(r.store_id)} · ${r.total} ${r.currency} · ${r.date_created.slice(0, 10)}`, { view: 'orders', search: String(r.order_id) }], { view: 'orders' }, 'good'],
      ['inbox', 'Laukia gamybos', o.production.waiting, prod, { view: 'production' }, ''],
      ['hammer', 'Gaminama', o.production.making, prod, { view: 'production' }, ''],
      ['package-check', 'Paruošta siųsti', o.production.ready, prod, { view: 'production' }, 'good'],
      ['calendar-clock', 'Terminai per 7 d.', o.production.upcoming, prod, { view: 'production' }, 'warn'],
      ['file-text', 'Pateikti pasiūlymai', o.quotes, r => [r.customer_name, `${r.description} · ${r.amount} ${r.currency}`], { view: 'deals' }, ''],
      ['receipt', 'Neapmokėtos sąskaitos', o.invoices, r => [`${r.invoice_number} ${r.buyer_name || ''}`, `${money(r.total, 2)} · iki ${r.due_date || '—'}`], { view: 'invoices' }, 'warn'],
      ['check-square', 'Užduotys per 7 d.', o.tasks.upcoming, r => [r.title, `terminas ${r.due_date}`], { view: 'todos' }, ''],
    ];
    const busy = all.filter(a => a[2].length);
    const idle = all.filter(a => !a[2].length).map(a => a[1].toLowerCase());
    const link = l => `data-link='${esc(JSON.stringify(l))}'`;
    return { sub: 'Spustelėkite eilutę, kad išskleistumėte', html: `<div class="mb-todo">${busy.map(([icon, title, rows, render, to, tone], i) => `<details class="mb-group ${tone}"${i === 0 ? ' open' : ''}>
        <summary><span class="mb-ico" style="--c:var(--mb-text-2)"><i data-lucide="${icon}"></i></span><span><b>${title}</b><small>${esc(render(rows[0])[0])}</small></span><strong>${rows.length}</strong></summary>
        ${rows.slice(0, 5).map(r => { const [a, b, l] = render(r); return `<button type="button" class="mb-row" ${link(l || to)}><span class="grow"><span>${esc(a)}</span><small>${esc(b)}</small></span></button>`; }).join('')}
        <button type="button" class="mb-row more" ${link(to)}>${rows.length > 5 ? `Visi ${rows.length} →` : 'Atidaryti →'}</button></details>`).join('') || empty('Šiandien nieko neatidėliotino')}</div>
      ${foot(`${idle.length ? `Tuščia: ${idle.join(', ')}. ` : ''}Klientu laikomas tas, kas pirko, turi sandorį arba gavo atsakymą.${o.otherEmails ? ` Kitų neatsakytų laiškų: ${o.otherEmails}.` : ''}`)}` };
  },
  insights() {
    const rank = { bad: 0, warn: 1, good: 2, info: 3 };
    const [first, ...rest] = home.insights.map((i, n) => ({ ...i, n })).sort((a, b) => rank[a.tone] - rank[b.tone]);
    const icon = { bad: 'alert-octagon', warn: 'alert-triangle', good: 'check-circle-2', info: 'info' };
    const card = (i, cls) => `<button type="button" class="mb-insight ${i.tone} ${cls}" data-insight="${i.n}"><span class="mb-ico" style="--c:inherit"><i data-lucide="${icon[i.tone]}"></i></span><span><b>${esc(i.title)}</b><small>${esc(i.why)}</small></span></button>`;
    return { sub: 'Taisyklės pagal jūsų duomenis', html: first ? `${card(first, 'first')}<div class="mb-scroll" style="max-height:460px">${rest.map(i => card(i, '')).join('')}</div>` : empty('Šiuo metu dėmesio reikalaujančių dalykų nėra') };
  },
  markets: () => ({ sub: `Pajamos be PVM · ${ltDate(home.period.from)} – ${ltDate(home.period.to)}`, right: home.store ? '<button type="button" class="mb-chip on" data-store-pick="">Rodyti visas</button>' : '',
    html: `<div class="mb-markets">${home.markets.map(m => `<button type="button" class="mb-market${home.store === m.id ? ' on' : ''}${m.lastSale ? '' : ' idle'}" style="--c:${STORE_COLOR[m.id]}" data-store-pick="${m.id}">
      <div class="top">${badge(channelCode(m.id), STORE_COLOR[m.id])}<span>${esc(m.name)}</span>${delta(m.revenue, m.growthPct == null ? null : m.revenue / (1 + m.growthPct / 100))}</div>
      ${m.lastSale ? `<div class="big">${money(m.revenue)}</div>${spark(m.monthly.map(x => x.v), STORE_COLOR[m.id], 'trend')}
      <div class="axis"><span>${ltMonth(m.monthly[0].m)}</span><span>12 mėn.</span><span>${ltMonth(m.monthly.at(-1).m)}</span></div>
      <dl><div><dt>Užsakymai</dt><dd>${m.orders}</dd></div><div><dt>Vidutinis</dt><dd>${m.aov == null ? '—' : money(m.aov)}</dd></div>
        <div><dt>Dalis</dt><dd>${m.sharePct.toFixed(0)}%</dd></div><div><dt title="Pajamos be PVM minus medžiagos ir tiesiogiai šiai rinkai priskirtos sąnaudos">Pelnas (įvert.)</dt><dd>${m.revenue ? money(m.profit) : '—'}</dd></div></dl>
      <div class="last">Paskutinis pardavimas ${m.daysSince ? `prieš ${m.daysSince} d.` : 'šiandien'}</div>` : '<div class="big muted">—</div><div class="last">Pardavimų dar nebuvo</div>'}</button>`).join('')}</div>
    ${foot('Parduotuvės pelnas skaičiuoja tik jai tiesiogiai priskirtas sąnaudas. Bendros išlaidos neskirstomos.')}` }),
  map() {
    const max = Math.max(1, ...home.countries.list.map(c => c.revenue));
    const total = home.countries.list.reduce((s, c) => s + c.revenue, 0) + home.countries.unknown;
    return { sub: 'Pagal pristatymo šalį. Tempkite ir priartinkite.', html: `<div class="mb-mapwrap"><div id="c-map" class="mb-chart map">${empty('Kraunamas žemėlapis…')}</div>
      <ol class="mb-countries">${home.countries.list.map(c => `<li${COUNTRY_STORE[c.code] ? ` class="click" data-store-pick="${COUNTRY_STORE[c.code]}"` : ''}>${badge(c.code, '#46b877')}<span>${esc(countryName(c.code))}<small>${c.orders} užs. · ${total ? Math.round((c.revenue / total) * 100) : 0}%</small></span><b>${money(c.revenue)}</b><i style="width:${(c.revenue / max) * 100}%"></i></li>`).join('') || `<li>${empty('Šiuo laikotarpiu pardavimų nėra')}</li>`}</ol></div>
      ${foot(`bloom.lt užsakymai be šalies ir visi B2B pardavimai priskiriami Lietuvai.${home.countries.unknown > 0 ? ` Šalis nežinoma: ${money(home.countries.unknown)} (${home.countries.unknownOrders} užs.).` : ''}`)}` };
  },
  contribution: () => ({ sub: 'Pajamos be PVM, pasirinktas laikotarpis', html: `<div class="mb-two"><div id="c-channel" class="mb-chart">${empty('Pardavimų nėra')}</div><div id="c-country" class="mb-chart">${empty('Pardavimų nėra')}</div></div>` }),
  b2bc: () => ({ sub: HISTORY, html: chartBox('c-b2bc') }),
  concentration() {
    const active = home.markets.filter(m => m.revenue > 0).sort((a, b) => b.revenue - a.revenue);
    const top = active[0];
    const c = home.customers;
    return { sub: 'Kiek pajamų priklauso nuo vieno šaltinio', html: top ? `<div class="mb-target-big">${Math.round(top.sharePct)}%<small>iš ${esc(top.name)}</small></div>
      <div class="mb-stack">${active.map(m => `<span style="width:${m.sharePct}%;background:${STORE_COLOR[m.id]}" title="${esc(m.name)} ${m.sharePct.toFixed(0)}%"></span>`).join('')}</div>
      <ul class="mb-shares">${active.map(m => `<li>${badge(channelCode(m.id), STORE_COLOR[m.id])}<span>${esc(m.name)}</span><b>${m.sharePct.toFixed(0)}%</b></li>`).join('')}</ul>
      <dl class="mb-facts"><div><dt>B2B dalis</dt><dd>${Math.round(c.b2bShare)}%</dd></div><div><dt>5 didžiausi B2B mokėjimai</dt><dd>${Math.round(c.top5B2bShare)}%</dd></div></dl>` : empty('Šiuo laikotarpiu pardavimų nėra') };
  },
  customers() {
    const c = home.customers;
    const table = (title, rows, sub) => `<div><h3>${title}</h3>${rows.length ? `<table class="mb-table"><tbody>${rows.map((r, i) => `<tr><td class="rank">${i + 1}</td><td>${esc(r.name)}<small>${sub(r)}</small></td><td class="n">${money(r.revenue)}</td></tr>`).join('')}</tbody></table>` : empty('Duomenų nėra')}</div>`;
    return { sub: 'Pajamos be PVM, pasirinktas laikotarpis', html: `<div class="mb-two top">${table('Didžiausi B2B mokėjimai', c.projects, r => ltDate(r.date))}${table('Didžiausi internetiniai pirkėjai', c.online, r => `${storeName(r.store)} · ${r.orders} užs.`)}</div>
      ${foot('B2B įrašai rodomi po vieną, kaip „Google Sheets“: panašūs pavadinimai nesujungiami. Pirkėjai sujungiami tik pagal el. paštą.')}` };
  },
  rolling() {
    const r = home.rolling;
    return { sub: 'Pajamos be PVM per paskutines dienas', html: `<div class="mb-bignums"><div><span>30 dienų</span><b>${money(r.r30)}</b>${delta(r.r30, r.p30)}</div><div><span>90 dienų</span><b>${money(r.r90)}</b>${delta(r.r90, r.p90)}</div></div>${chartBox('c-rolling')}` };
  },
  best() {
    const top = home.history.filter(h => h.net > 0 && !h.incomplete).sort((a, b) => b.net - a.net).slice(0, 6);
    return { sub: 'Baigti mėnesiai, paskutiniai 24', html: top.length ? `<ol class="mb-best">${top.map((h, i) => `<li><em>${i + 1}</em><span>${monthName(h.m)}<small>${h.orders} užs. · B2B ${Math.round((h.b2b / h.net) * 100)}%</small></span><b>${money(h.net)}</b><i style="width:${(h.net / top[0].net) * 100}%"></i></li>`).join('')}</ol>` : empty('Dar nėra baigtų mėnesių su pardavimais') };
  },
  heatmap: () => ({ sub: 'Kiekviena diena per paskutinius metus', html: chartBox('c-heatmap', 'short') }),
  growth: () => ({ sub: 'Mėnuo su mėnesiu', html: chartBox('c-growth') + foot('* Einamasis mėnuo nebaigtas, todėl jo pokytis nerodomas. Ašis apribota 300%.') }),
  aov: () => ({ sub: HISTORY, html: chartBox('c-aov') + foot('* Nebaigtas mėnuo.') }),
  yoy: () => ({ sub: 'Po mėnesį, pajamos be PVM', html: chartBox('c-yoy') + foot(`Praėjusių metų B2B pardavimų įrašų neturime, todėl sąžiningai lyginti galima tik B2C. Pardavimų įrašai prasideda ${ltDate(home.dataFrom)}.`) }),
  waterfall: () => ({ sub: `Savikaina įvertinta pagal ${home.marginPct}% bendrąją maržą`, html: chartBox('c-waterfall', 'tall') +
    foot(`${home.quality.profitAtRisk ? `<b class="warn">Neįtraukta iki ${money(home.quality.profitAtRisk)} neklasifikuotų veiklos sąnaudų.</b> ` : ''}Spustelėkite sąnaudų stulpelį, kad pamatytumėte sandorius. Tai įvertinimas, ne apskaitos grynasis pelnas.`) }),
  calculator: () => ({ sub: 'Simuliacija, ne prognozė', right: '<button type="button" class="mb-chip" data-action="reset-scenario">Grąžinti faktą</button>', html: calculatorHtml() }),
  margin: () => ({ sub: HISTORY, html: chartBox('c-margin') + foot('Geltoni brūkšniuoti stulpeliai: tą mėnesį yra neklasifikuotų sąnaudų, tikroji marža gali būti mažesnė. Nebaigtas mėnuo nerodomas.') }),
  breakeven: () => ({ sub: HISTORY, html: chartBox('c-breakeven') + foot(`Pajamos be PVM, kurių reikia priskirtoms veiklos sąnaudoms padengti, esant ${home.marginPct}% bendrajai maržai. Neklasifikuotos sąnaudos tašką pakeltų.`) }),
  cashflow: () => ({ sub: 'Tik faktiškai gauti ir sumokėti pinigai', html: chartBox('c-cashflow') +
    foot(`Gauta: apmokėti užsakymai ir „Google Sheets“ B2B mokėjimai. Neapmokėtos sąskaitos ir „laimėti“ sandoriai neskaičiuojami.${home.quality.count ? ` <b class="warn">Neįtraukta iki ${money(home.quality.cashAtRisk)} neklasifikuotų mokėjimų.</b>` : ''}`) }),
  expenses() {
    const x = home.expenses, q = home.quality;
    return { sub: 'Tik Mossbloom priskirtos', right: '<button type="button" class="mb-chip on" data-action="classify">Priskirti</button>',
      html: `<div class="mb-expense"><div id="c-expense-donut" class="mb-chart donut">${empty('Priskirtų išlaidų nėra')}</div>
      <table class="mb-table"><thead><tr><th>Grupė</th><th class="n">Suma</th><th class="n">Pokytis</th></tr></thead><tbody>${x.series.map(s => `<tr class="click" data-group="${s.key}"><td><span class="mb-dot" style="background:${GROUP_COLOR[s.key]}"></span>${s.label}</td><td class="n">${!s.value && q.count ? '<span class="mb-flag">nepriskirta</span>' : money(s.value)}</td><td class="n">${s.value ? delta(s.value, s.previous, { inverse: true }) : ''}</td></tr>`).join('')}</tbody></table></div>
      ${chartBox('c-expense-months', 'mini')}
      ${foot(`Apačioje — paskutiniai 12 mėn. Neklasifikuota pasirinktu laikotarpiu: ${money(q.unclassified)} (${q.count} įr.).`)}` };
  },
};

// ── Scenario calculator ──────────────────────────────────────────────────────
/** Averages of the last three finished months, so the sliders start from reality. */
function actualScenario() {
  const h = home.history.filter(m => !m.incomplete).slice(-3);
  const avg = key => h.reduce((s, m) => s + m[key], 0) / (h.length || 1);
  const orders = avg('orders');
  return { orders: Math.round(orders), aov: orders ? Math.round(avg('net') / orders) : 0, margin: home.marginPct, opex: Math.round(avg('opex')) };
}

function calculatorHtml() {
  scenario ||= actualScenario();
  const slider = (key, label, max, unit) => `<label class="mb-slider"><span>${label}<output id="o-${key}">${scenario[key].toLocaleString('lt-LT')}${unit}</output></span><input type="range" min="0" max="${Math.max(max, scenario[key])}" step="1" value="${scenario[key]}" data-scenario="${key}" data-unit="${unit}"></label>`;
  return `${slider('orders', 'Užsakymų per mėnesį', 80, '')}${slider('aov', 'Vidutinis užsakymas be PVM', 3000, ' €')}${slider('margin', 'Bendroji marža', 90, '%')}${slider('opex', 'Veiklos sąnaudos per mėnesį', 15000, ' €')}
    <div class="mb-result" id="mb-result">${scenarioResult()}</div>${foot('Pradinės reikšmės — trijų paskutinių baigtų mėnesių vidurkis. Priskirtos sąnaudos gali būti nepilnos.')}`;
}

function scenarioResult() {
  const s = scenario;
  const revenue = s.orders * s.aov;
  const profit = revenue * (s.margin / 100) - s.opex;
  const breakEven = s.margin ? s.opex / (s.margin / 100) : null;
  return `<div class="main ${profit >= 0 ? 'good' : 'bad'}"><span>Veiklos pelnas per mėnesį</span><b>${money(profit)}</b></div>
    <dl class="mb-facts"><div><dt>Pajamos per mėnesį</dt><dd>${money(revenue)}</dd></div><div><dt>Pelnas per metus</dt><dd>${money(profit * 12)}</dd></div>
    <div><dt>Lūžio taškas</dt><dd>${breakEven == null ? '—' : money(breakEven)}</dd></div><div><dt>Užsakymų lūžio taškui</dt><dd>${breakEven == null || !s.aov ? '—' : Math.ceil(breakEven / s.aov)}</dd></div></dl>`;
}

// ── Page ─────────────────────────────────────────────────────────────────────
const tab = () => (TABS.some(t => t[0] === mbPrefs.tab) ? mbPrefs.tab : 'overview');

function widgetOrder() {
  const ids = Object.keys(WIDGETS);
  const saved = mbPrefs.order.filter(id => WIDGETS[id]);
  return [...saved, ...ids.filter(id => !saved.includes(id))].filter(id => WIDGETS[id][0] === tab());
}

function renderHome() {
  const root = document.getElementById('view-home');
  charts.forEach(c => !c.isDisposed() && c.dispose());
  charts.clear();
  const current = tab();
  const note = [
    `Palyginimas su <strong>${ltDate(home.previous.from)} – ${ltDate(home.previous.to)}</strong>`,
    home.store ? `Filtras: <strong>${esc(storeName(home.store))}</strong>${home.unallocated ? ` (neįtraukta ${money(home.unallocated)} bendrų išlaidų)` : ''}` : '',
    home.dataFrom > home.previous.from ? `Pardavimų įrašai prasideda ${ltDate(home.dataFrom)}, todėl palyginimas nepilnas` : '',
    !home.monthSales && home.lastSale ? `Šį mėnesį apmokėtų Mossbloom pardavimų nėra; paskutinis — ${ltDate(home.lastSale)}` : '',
  ].filter(Boolean).join(' · ');
  const visible = widgetOrder().filter(id => !mbPrefs.hidden.includes(id));
  root.innerHTML = `<div class="mb-bar"><nav class="mb-tabs" role="tablist">${TABS.map(([id, label, icon]) => `<button type="button" role="tab" aria-selected="${id === current}" class="${id === current ? 'on' : ''}" data-tab="${id}"><i data-lucide="${icon}"></i>${label}</button>`).join('')}</nav>
      <span class="mb-pop"><button type="button" class="mb-chip" id="mb-customize"><i data-lucide="sliders-horizontal"></i>Tinkinti</button><div class="mb-menu" id="mb-widgets" hidden style="width:330px"></div></span></div>
    <div class="mb-banner">${note}</div>
    ${current === 'overview' ? headCards() : ''}
    ${current === 'overview' || current === 'profit' ? qualityBanner() : ''}
    <div class="mb-grid">${visible.map((id, i) => {
      const [, title, span, icon] = WIDGETS[id];
      const w = body[id]();
      const collapsed = mbPrefs.collapsed.includes(id);
      return `<section class="mb-card ${span}${collapsed ? ' collapsed' : ''}" id="w-${id}" style="animation-delay:${i * 60}ms" aria-label="${title}">
        <div class="mb-head"><span class="mb-ico"><i data-lucide="${icon}"></i></span><div class="titles"><h2>${title}</h2><span class="sub">${w.sub || ''}</span></div><div class="right">${w.right || ''}
          <button type="button" class="mb-chip icon" data-collapse="${id}" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Išskleisti' : 'Suskleisti'}">${collapsed ? '＋' : '－'}</button></div></div>
        ${w.html}</section>`;
    }).join('')}</div>`;
  if (window.lucide) lucide.createIcons();
  if (window.echarts) visible.filter(id => !mbPrefs.collapsed.includes(id)).forEach(id => draw[id]?.());
  animateCounts(root);
  renderNotifications(home.insights);
}

function renderWidgetMenu() {
  const order = widgetOrder();
  document.getElementById('mb-widgets').innerHTML = order.map((id, i) => `<div class="mb-row" style="align-items:center">
    <label class="grow"><input type="checkbox" data-show="${id}" ${mbPrefs.hidden.includes(id) ? '' : 'checked'}> ${WIDGETS[id][1]}</label>
    <button type="button" class="mb-chip icon" data-move="${id}:-1" ${i ? '' : 'disabled'} aria-label="Perkelti aukščiau">↑</button>
    <button type="button" class="mb-chip icon" data-move="${id}:1" ${i < order.length - 1 ? '' : 'disabled'} aria-label="Perkelti žemiau">↓</button></div>`).join('');
}

function reopenWidgetMenu() {
  renderHome();
  renderWidgetMenu();
  document.getElementById('mb-widgets').hidden = false;
}

function onHomeClick(e) {
  const el = e.target.closest('button, tr, li, input');
  if (!el) return;
  const d = el.dataset;
  if (el.id === 'mb-customize') { const m = document.getElementById('mb-widgets'); renderWidgetMenu(); m.hidden = !m.hidden; return; }
  if (d.tab) { savePrefs({ tab: d.tab }); renderHome(); document.getElementById('view-home').scrollTop = 0; return; }
  if (d.show) { savePrefs({ hidden: el.checked ? mbPrefs.hidden.filter(x => x !== d.show) : [...mbPrefs.hidden, d.show] }); return reopenWidgetMenu(); }
  if (d.move) {
    const [id, step] = d.move.split(':');
    const order = widgetOrder();
    const i = order.indexOf(id);
    order.splice(i, 1);
    order.splice(i + Number(step), 0, id);
    savePrefs({ order: [...order, ...mbPrefs.order.filter(x => !order.includes(x))] });
    return reopenWidgetMenu();
  }
  if (d.collapse) { savePrefs({ collapsed: mbPrefs.collapsed.includes(d.collapse) ? mbPrefs.collapsed.filter(x => x !== d.collapse) : [...mbPrefs.collapsed, d.collapse] }); return renderHome(); }
  if (d.grain) { grain = d.grain; el.parentElement.querySelectorAll('[data-grain]').forEach(b => b.classList.toggle('on', b === el)); return draw.revenue(); }
  if (d.series) { hiddenSeries.has(d.series) ? hiddenSeries.delete(d.series) : hiddenSeries.add(d.series); el.classList.toggle('on'); el.setAttribute('aria-pressed', !hiddenSeries.has(d.series)); return draw.revenue(); }
  if (d.basis) { savePrefs({ basis: d.basis }).then(loadHome); return; }
  if (d.action === 'classify') return openUnclassified();
  if (d.action === 'reset-scenario') { scenario = null; return renderHome(); }
  if (d.action === 'target') {
    const v = prompt(`${home.target.year} m. pajamų tikslas, € (${home.target.basis === 'net' ? 'be PVM' : 'su PVM'}):`, home.target.goal);
    const goal = Number(String(v || '').replace(/[\s€]/g, '').replace(',', '.'));
    if (v !== null && goal > 0) savePrefs({ targets: { ...mbPrefs.targets, [home.target.year]: goal } }).then(loadHome);
    return;
  }
  if (d.storePick !== undefined) return setStoreFilter(d.storePick === home.store ? '' : d.storePick);
  if (d.group) return openDrawer(home.expenses.series.find(s => s.key === d.group).label, x => x.group === d.group);
  if (d.insight) {
    const i = home.insights[d.insight];
    if (i.link.anchor === 'acct-review-panel') return openUnclassified();
    const id = i.link.anchor?.replace('w-', '');
    if (WIDGETS[id] && WIDGETS[id][0] !== tab()) { savePrefs({ tab: WIDGETS[id][0] }); renderHome(); }
    return goTo(i.link);
  }
  if (d.link) return goTo(JSON.parse(d.link));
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
    scenario = null;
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
  root.addEventListener('input', e => {
    const key = e.target.dataset.scenario;
    if (!key) return;
    scenario[key] = Number(e.target.value);
    document.getElementById(`o-${key}`).textContent = `${scenario[key].toLocaleString('lt-LT')}${e.target.dataset.unit}`;
    document.getElementById('mb-result').innerHTML = scenarioResult();
  });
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
