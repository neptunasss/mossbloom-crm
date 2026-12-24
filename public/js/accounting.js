'use strict';

const ACCT_STORE = {
  ...Object.fromEntries(window.STORE_LIST.map(s => [s.id, { name: s.name }])),
  b2b: { name: 'B2B' },
};

const SOURCE_BADGE = {
  woocommerce: '<span class="acct-badge acct-badge-wc">WC</span>',
  b2b_import:  '<span class="acct-badge acct-badge-b2b">B2B</span>',
  b2b:         '<span class="acct-badge acct-badge-b2b">B2B</span>',
};

const CHART_MONTHS = ['Sau','Vas','Kov','Bal','Geg','Bir','Lie','Rgp','Rgs','Spa','Lap','Gru'];

// Two reporting modes over the same data
const STAT_CARDS = {
  estimate: [
    { key: 'netIncome',    label: 'Pajamos be PVM',                 cls: 'income',  fmt: 'eur', isXl: true },
    { key: 'profit',       label: 'Prognozuojamas veiklos pelnas',  cls: 'profit',  fmt: 'eur', isXl: true },
    { key: 'income',       label: 'Pardavimai su PVM',              cls: 'neutral', fmt: 'eur' },
    { key: 'cogs',         label: 'Prognozuojama savikaina',        cls: 'neutral', fmt: 'eur', down: true },
    { key: 'grossProfit',  label: 'Bendrasis pelnas',               cls: 'neutral', fmt: 'eur' },
    { key: 'opex',         label: 'Veiklos sąnaudos',               cls: 'neutral', fmt: 'eur', down: true },
    { key: 'profitMargin', label: 'Pelno marža',                    cls: 'neutral', fmt: 'pct' },
    { key: 'unclassified', label: 'Neklasifikuotos išlaidos',       cls: 'expense', fmt: 'eur', down: true },
    { key: 'pvm',          label: 'PVM',                            isPvm: true },
    { key: 'orderCount',   label: 'Užsakymai',                      cls: 'neutral', fmt: 'int' },
    { key: 'avgOrder',     label: 'Vid. užsakymas',                 cls: 'neutral', fmt: 'eur' },
  ],
  cash: [
    { key: 'cashIn',        label: 'Gautos įplaukos (su PVM)',      cls: 'income',  fmt: 'eur', isXl: true },
    { key: 'cashFlow',      label: 'Pinigų srautas',                cls: 'profit',  fmt: 'eur', isXl: true },
    { key: 'cashOut',       label: 'Faktinės išlaidos',             cls: 'neutral', fmt: 'eur', down: true },
    { key: 'materialsPaid', label: 'iš jų medžiagos',               cls: 'neutral', fmt: 'eur', down: true },
    { key: 'unclassified',  label: 'Neklasifikuotos išlaidos',      cls: 'expense', fmt: 'eur', down: true },
    { key: 'pvm',           label: 'PVM',                           isPvm: true },
    { key: 'orderCount',    label: 'Užsakymai',                     cls: 'neutral', fmt: 'int' },
  ],
};

let acctMode = localStorage.getItem('acct-mode') === 'cash' ? 'cash' : 'estimate';
let acctData = null;
let acctChart         = null;
let acctExpensesChart = null;
let acctChartData     = null;
let acctChartMode  = 'eur';
let acctEntries    = [];
let acctSort       = { col: 'entry_date', dir: -1 };
let acctPeriod     = 'this_month';
let acctCustomFrom = '';
let acctCustomTo   = '';
let acctPeriodData = { from: '', to: '' };
let acctLoading    = false;

// ── Period helpers ────────────────────────────────────────────────────────────

function periodQuery() {
  const p = new URLSearchParams({ period: acctPeriod });
  if (acctPeriod === 'custom' && acctCustomFrom && acctCustomTo) {
    p.set('from', acctCustomFrom);
    p.set('to', acctCustomTo);
  }
  const type     = document.getElementById('acct-type-filter')?.value;
  const category = document.getElementById('acct-category-filter')?.value;
  const storeId  = document.getElementById('acct-store-filter')?.value;
  if (type)     p.set('type', type);
  if (category) p.set('category', category);
  if (storeId)  p.set('store_id', storeId);
  return p;
}

function prevPeriodLabel() {
  const labels = {
    this_month: 'praėjusį mėnesį',
    last_month: 'ankstesnį mėnesį',
    this_quarter: 'praėjusį ketvirtį',
    last_quarter: 'ankstesnį ketvirtį',
    this_year: 'praėjusius metus',
    custom: 'ankstesnį laikotarpį',
  };
  return labels[acctPeriod] || 'ankstesnį laikotarpį';
}

// ── Load dashboard ────────────────────────────────────────────────────────────

async function loadAccounting(silent = false) {
  if (acctLoading) return;
  acctLoading = true;
  const loader = document.getElementById('acct-loading');
  if (!silent) loader.hidden = false;

  try {
    const data = await api(`/api/accounting/dashboard?${periodQuery()}`);
    acctData = data;
    acctPeriodData = data.period || acctPeriodData;
    acctChartData = data.chart.months;
    acctEntries   = data.entries;

    renderRatesNote(data.rate);
    renderMode();
    renderForecastPanel(data.forecast, data.stats?.pvm);
    renderPipelinePanel(data.pipelineDeals, data.pipelineTotal);
    renderRecentOrdersPanel(data.recentOrders);
    renderShaltiniaiPanel(data.sources);
    renderEntries(acctEntries);

    const storesPeriodEl = document.getElementById('acct-stores-period');
    if (storesPeriodEl) storesPeriodEl.textContent = data.period.label || '';
    document.getElementById('acct-tx-count').textContent =
      `${data.total} sandorių · ${data.period.from} – ${data.period.to}`;
    document.getElementById('header-count').textContent =
      `${data.total} sandorių`;

    loadTodayPanel();
    refreshExpensePanels();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  } finally {
    loader.hidden = true;
    acctLoading = false;
  }
}

// ── Reporting mode ────────────────────────────────────────────────────────────

function renderMode() {
  document.querySelectorAll('[data-acct-mode]').forEach(b => b.classList.toggle('active', b.dataset.acctMode === acctMode));
  if (!acctData) return;
  renderStats(acctData.stats);
  renderStoreProfitBreakdown(acctData.storeProfit);
  renderExpensesChart(acctData.expensesByCategory[acctMode]);
  renderChart(acctData.chart.months);
  const note = document.getElementById('acct-mode-note');
  if (!note) return;
  let text = acctMode === 'estimate'
    ? `Įvertinimas, ne patikrintas grynasis pelnas: savikaina skaičiuojama pagal ${acctData.marginPct}% bendrąją maržą.`
    : 'Faktiškai gauti ir sumokėti pinigai. Atsargų pirkimai nėra to mėnesio parduotų prekių savikaina.';
  if (acctData.unallocatedEUR) text += ` Pasirinktos parduotuvės skaičiuose nėra ${fmtEUR(acctData.unallocatedEUR)} bendrų Mossbloom išlaidų.`;
  note.textContent = text;
}

function setAcctMode(mode) {
  acctMode = mode;
  localStorage.setItem('acct-mode', mode);
  renderMode();
}

// ── Stats cards ───────────────────────────────────────────────────────────────

function fmtEUR(v) {
  return `€${parseFloat(v || 0).toLocaleString('lt-LT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtEURCompact(v) {
  const n = parseFloat(v || 0);
  if (Math.abs(n) >= 10000) return `€${(n / 1000).toFixed(1)}k`;
  if (Math.abs(n) >= 1000)  return `€${(n / 1000).toFixed(1)}k`;
  return `€${Math.round(n)}`;
}

function fmtStatValue(val, fmt) {
  if (fmt === 'eur') return fmtEURCompact(val);
  if (fmt === 'pct') return `${parseFloat(val || 0).toFixed(1)}%`;
  if (fmt === 'int') return String(Math.round(val || 0));
  return String(val);
}

function renderChange(pct, abs, fmt, cls) {
  if (pct == null) {
    return `<span class="acct-stat-change neutral">— vs ${prevPeriodLabel()}</span>`;
  }
  const up      = pct >= 0;
  const sign    = up ? '+' : '';
  const colorCls = cls === 'expense'
    ? (up ? 'down' : 'up')
    : (up ? 'up' : 'down');
  const arrow = up ? '↑' : '↓';
  let absPart = '';
  if (abs != null && fmt === 'eur') {
    const absSign = abs >= 0 ? '+' : '−';
    absPart = ` (${absSign}€${Math.abs(Math.round(abs)).toLocaleString('lt-LT')})`;
  }
  return `<span class="acct-stat-change ${colorCls}">${arrow} ${sign}${Math.abs(pct).toFixed(1)}%${absPart} vs ${prevPeriodLabel()}</span>`;
}

function renderStoreChange(pct) {
  if (pct == null) return '<span class="acct-stat-change neutral">—</span>';
  const up = pct >= 0;
  const sign = up ? '+' : '';
  const chgCls = up ? 'up' : 'down';
  return `<span class="acct-stat-change ${chgCls}">${sign}${pct.toFixed(1)}%</span>`;
}

function sparklineSvg(values, color) {
  if (!values || values.length < 2) return '';
  const w = 72, h = 28, pad = 2;
  const max = Math.max(...values, 0.01);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const pts = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - min) / range) * (h - pad * 2);
    return `${x},${y}`;
  }).join(' ');
  return `<svg class="acct-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline fill="none" stroke="${color}" stroke-width="1.5" points="${pts}"/></svg>`;
}

function renderStatCard(card, stats) {
  if (card.isPvm) {
    return `<div class="acct-stat-card acct-stat-neutral" data-key="pvm" title="PVM pasirinktu laikotarpiu; į veiklos pelną neįtraukiamas">
      <span class="acct-stat-label">PVM nuo pardavimų</span>
      <div class="acct-stat-value">${fmtEURCompact(stats.vat.value)}</div>
      <div class="acct-pvm-detail">Sumokėta VMI (visa įmonė): ${fmtEUR(stats.vatPaid.value)}</div>
    </div>`;
  }
  const s = stats[card.key] || { value: 0, changePct: null, changeAbs: null };
  let col = card.cls;
  if (col === 'profit') col = s.value >= 0 ? 'income' : 'expense';
  const val = s.value == null ? '—' : fmtStatValue(s.value, card.fmt);

  let sparkHtml = '';
  if (card.isXl && acctChartData?.length >= 2) {
    const field = { netIncome: 'incomeEUR', profit: 'profitEUR', cashIn: 'cashInEUR', cashFlow: 'cashFlowEUR' }[card.key];
    sparkHtml = sparklineSvg(acctChartData.slice(-6).map(m => m[field] || 0), card.cls === 'income' ? '#34c759' : '#007aff');
  }

  return `<div class="acct-stat-card acct-stat-${col}" data-key="${card.cls === 'profit' ? 'profit' : card.key}">
    <span class="acct-stat-label">${card.label}</span>
    <div class="acct-stat-value">${val}</div>
    ${renderChange(s.changePct, s.changeAbs, card.fmt, card.down ? 'expense' : col)}
    ${card.key === 'netIncome' && stats.outstanding.value ? `<div class="acct-pvm-detail">Neapmokėta ${fmtEUR(stats.outstanding.value)}</div>` : ''}
    ${card.key === 'unclassified' ? `<div class="acct-pvm-detail">${s.count} įr. · neįtraukta į skaičiavimus</div>` : ''}
    ${sparkHtml}
  </div>`;
}

function renderStats(stats) {
  const xlEl = document.getElementById('acct-stats-xl');
  const smEl = document.getElementById('acct-stats-sm');
  if (!xlEl || !smEl) return;
  const cards = STAT_CARDS[acctMode];
  xlEl.innerHTML = cards.filter(c => c.isXl).map(c => renderStatCard(c, stats)).join('');
  smEl.innerHTML = cards.filter(c => !c.isXl).map(c => renderStatCard(c, stats)).join('');
}

function renderRatesNote(rate) {
  const el = document.getElementById('acct-rates-note');
  if (el) el.textContent = `1 EUR = ${parseFloat(rate || 7.46).toFixed(2)} DKK`;
}

// ── Chart ─────────────────────────────────────────────────────────────────────

function setChartMode(mode) {
  acctChartMode = mode;
  document.getElementById('chart-mode-eur')?.classList.toggle('active', mode === 'eur');
  document.getElementById('chart-mode-stores')?.classList.toggle('active', mode === 'stores');
  if (acctChartData) renderChart(acctChartData);
}

function renderChart(months) {
  if (!months?.length || !window.Chart) return;

  const labels = months.map(m => {
    const [yr, mo] = m.month.split('-');
    return `${CHART_MONTHS[Number(mo) - 1]} '${yr.slice(2)}`;
  });

  const ctx = document.getElementById('acct-chart')?.getContext('2d');
  if (!ctx) return;
  if (acctChart) acctChart.destroy();

  const tickColor = '#74777c';

  if (acctChartMode === 'stores') {
    acctChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          ...window.STORE_LIST.map(s => ({ label: s.name, data: months.map(m => m.stores?.[s.id] || 0), backgroundColor: s.color, borderRadius: 4, stack: 'income' })),
          { label: 'B2B', data: months.map(m => m.stores?.b2b || 0), backgroundColor: '#7c3aed', borderRadius: 4, stack: 'income' },
        ],
      },
      options: chartOptions(tickColor, true),
    });
    return;
  }

  const cash     = acctMode === 'cash';
  const income   = months.map(m => (cash ? m.cashInEUR : m.incomeEUR) || 0);
  const expenses = months.map(m => (cash ? m.cashOutEUR : m.expensesEUR) || 0);

  acctChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: cash ? 'Įplaukos' : 'Pajamos be PVM',  data: income,   backgroundColor: 'rgba(34,197,94,0.8)',  borderRadius: 4 },
        { label: cash ? 'Mokėjimai' : 'Savikaina + sąnaudos', data: expenses, backgroundColor: 'rgba(239,68,68,0.8)', borderRadius: 4 },
      ],
    },
    options: chartOptions(tickColor, false),
  });
}

function chartOptions(tickColor, stacked) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        position: 'top',
        labels: { color: '#9ca3af', font: { size: 11 }, padding: 20, boxWidth: 10 },
      },
      tooltip: {
        backgroundColor: '#17191c',
        borderColor: 'rgba(255,255,255,.13)',
        borderWidth: 1,
        titleColor: '#e5e7eb',
        bodyColor: '#9ca3af',
        callbacks: {
          label: ctx => ` ${ctx.dataset.label}: €${(ctx.parsed.y || 0).toLocaleString('lt-LT', { minimumFractionDigits: 2 })}`,
        },
      },
    },
    scales: {
      x: {
        stacked: !!stacked,
        grid: { display: false },
        ticks: { color: tickColor, font: { size: 11 } },
      },
      y: {
        stacked: !!stacked,
        beginAtZero: true,
        grid: { display: false },
        border: { display: false },
        ticks: {
          color: tickColor,
          font: { size: 11 },
          callback: v => `€${v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v}`,
        },
      },
    },
  };
}

// ── Expenses breakdown chart ──────────────────────────────────────────────────

function renderExpensesChart(expData) {
  const panel = document.getElementById('acct-expenses-panel');
  if (!expData || !window.Chart) { if (panel) panel.hidden = true; return; }

  const ctx = document.getElementById('acct-expenses-chart')?.getContext('2d');
  if (!ctx) return;
  if (acctExpensesChart) acctExpensesChart.destroy();

  const CAT_ORDER = ['Žaliavos', 'Darbo užmokestis', 'Reklama', 'Mokesčiai', 'Paslaugos', 'Siuntimas', 'Nuoma', 'Transportas', 'Komisiniai', 'Kitos išlaidos', 'Kita'];
  const byCategory = expData.byCategory || {};
  const total = expData.total || 1;

  const labels = CAT_ORDER.filter(c => (byCategory[c] || 0) > 0);
  if (!labels.length) { if (panel) panel.hidden = true; return; }
  if (panel) panel.hidden = false;

  const data = labels.map(c => byCategory[c] || 0);

  acctExpensesChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        data,
        backgroundColor: 'rgba(239,68,68,0.55)',
        borderRadius: 4,
        barThickness: 22,
      }],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#17191c',
          borderColor: 'rgba(255,255,255,.13)',
          borderWidth: 1,
          titleColor: '#e5e7eb',
          bodyColor: '#9ca3af',
          callbacks: {
            label: ctx => {
              const v = ctx.parsed.x || 0;
              const pct = ((v / total) * 100).toFixed(1);
              return ` €${v.toLocaleString('lt-LT', { minimumFractionDigits: 2 })} · ${pct}%`;
            },
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          grid: { display: false },
          border: { display: false },
          ticks: { color: '#6b7280', font: { size: 11 }, callback: v => `€${v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v}` },
        },
        y: {
          grid: { display: false },
          ticks: { color: '#9ca3af', font: { size: 12 } },
        },
      },
    },
  });
}

// ── Store profit breakdown ────────────────────────────────────────────────────

function renderStoreProfitBreakdown(rows) {
  const tbody = document.getElementById('acct-store-profit-tbody');
  if (!tbody || !rows?.length) return;
  const cash = acctMode === 'cash';
  const heads = cash ? ['Įplaukos', 'Mokėjimai', 'Srautas', '—'] : ['Pajamos be PVM', 'Savikaina + sąnaudos', 'Prog. pelnas', 'Marža'];
  tbody.closest('table').querySelectorAll('thead th.num').forEach((th, i) => { if (i) th.textContent = heads[i - 1]; });

  tbody.innerHTML = rows.map(row => {
    const isTotal  = row.id === 'total';
    const revenue = cash ? row.cashInEUR : row.revenueEUR;
    const costs = cash ? row.cashOutEUR : row.costsEUR;
    const result = cash ? row.cashFlowEUR : row.profitEUR;
    const profitCls = result >= 0 ? 'acct-val-income' : 'acct-val-loss';
    const marginCls = row.marginPct >= 30 ? 'acct-val-income' : row.marginPct >= 15 ? 'acct-val-neutral' : 'acct-val-loss';
    return `<tr class="${isTotal ? 'acct-row-total' : ''}">
      <td>${esc(row.name)}</td>
      <td class="num">${row.orders}</td>
      <td class="num acct-val-income">${fmtEUR(revenue)}</td>
      <td class="num acct-muted">${fmtEUR(costs)}</td>
      <td class="num ${profitCls}">${fmtEUR(result)}</td>
      <td class="num ${marginCls}">${cash ? '' : row.marginPct.toFixed(1) + '%'}</td>
    </tr>`;
  }).join('');
}

// ── Forecast panel ────────────────────────────────────────────────────────────

function renderForecastPanel(forecast, pvm) {
  const el = document.getElementById('acct-forecast-panel');
  if (!el || !forecast) return;

  const { revenueNow, daysPassed, daysInMonth, daysPct, projected, yearlyPace, targetMonthly, gapToTarget, avgOrder, action } = forecast;
  const gapFmt = gapToTarget >= 0
    ? `<span class="ch-up">+${fmtEUR(gapToTarget)}</span>`
    : `<span class="ch-down">−${fmtEUR(Math.abs(gapToTarget))}</span>`;
  const actionCls = gapToTarget >= 0 ? 'on-track' : gapToTarget >= -1000 ? 'slightly-behind' : 'far-behind';

  let reikaLine = '';
  if (gapToTarget < 0 && avgOrder > 0) {
    const needed = Math.ceil(Math.abs(gapToTarget) / avgOrder);
    reikaLine = `<div class="forecast-item forecast-needs"><span>Reikia</span><span class="forecast-val">~${needed} ${needed === 1 ? 'vidutinio užs.' : 'vidutinių užs.'}</span></div>`;
  }

  const pvmLine = pvm?.dueLabel
    ? `<div class="forecast-item"><span>${esc(pvm.dueLabel)}</span><span class="forecast-val">${fmtEUR(pvm.moketi)}</span></div>`
    : '';

  el.innerHTML = `
    <div class="forecast-item"><span>Pajamos šį mėnesį</span><span class="forecast-val">${fmtEUR(revenueNow)}</span></div>
    <div class="forecast-item"><span>Dienos</span><span class="forecast-val">${daysPassed}/${daysInMonth} (${daysPct}%)</span></div>
    <div class="forecast-item"><span>Prognozė</span><span class="forecast-val">${fmtEUR(projected)}</span></div>
    <div class="forecast-item"><span>Metinis tempas</span><span class="forecast-val">${fmtEUR(yearlyPace)}/m.</span></div>
    <div class="forecast-item"><span>Mėnesio tikslas</span><span class="forecast-val">${fmtEUR(targetMonthly)}/mėn</span></div>
    <div class="forecast-item"><span>Šiais metais</span><span class="forecast-val">${fmtEUR(forecast.yearRevenue)} (${Math.round(forecast.yearRevenue / forecast.annualTarget * 100)}%)</span></div>
    <div class="forecast-item"><span>Skirtumas</span><span class="forecast-val">${gapFmt}</span></div>
    ${reikaLine}
    ${pvmLine}
    <div class="forecast-action ${actionCls}">${esc(action)}</div>`;
}

// ── Transactions ────────────────────────────────────────────────────────────

function storeBadge(entry) {
  const key = entry.storeKey || entry.store_id;
  if (entry.source === 'b2b_import' || entry.source === 'b2b' || key === 'b2b') {
    return '<span class="acct-store-pill">B2B</span>';
  }
  const s = ACCT_STORE[key];
  if (!s) return '<span class="acct-muted">—</span>';
  return `<span class="acct-store-pill">${s.name}</span>`;
}

function sortEntries(entries) {
  const { col, dir } = acctSort;
  return [...entries].sort((a, b) => {
    let va = a[col], vb = b[col];
    if (col === 'store') {
      va = a.storeKey || a.store_id || '';
      vb = b.storeKey || b.store_id || '';
    }
    if (col === 'entry_date') return dir * String(va).localeCompare(String(vb));
    if (typeof va === 'number') return dir * (va - vb);
    return dir * String(va || '').localeCompare(String(vb || ''));
  });
}

function renderEntries(entries) {
  const tbody = document.getElementById('acct-tbody');
  const empty = document.getElementById('acct-empty');
  const sorted = sortEntries(entries);

  if (!sorted.length) {
    tbody.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  tbody.innerHTML = sorted.map(e => {
    const isIncome = e.type === 'income';
    const amtCls   = isIncome ? 'acct-amt-in' : 'acct-amt-out';
    const amtPfx   = isIncome ? '+' : '−';
    const srcBadge = SOURCE_BADGE[e.source] || '';

    return `<tr>
      <td class="acct-tx-date">${fmtDate(e.entry_date)}</td>
      <td>
        <div class="acct-tx-desc">${esc(e.description)}${srcBadge}</div>
        <div class="acct-tx-cat">${esc(e.category || 'Kita')}</div>
      </td>
      <td>${storeBadge(e)}</td>
      <td class="num ${amtCls}">${amtPfx}${fmtEUR(e.amountEUR)}</td>
      <td class="acct-tx-actions">
        ${isIncome && e.marginPct != null ? `<button type="button" class="acct-icon-btn" onclick="editOrderMargin('${esc(e.source === 'sandoriai' ? 'deal-' + e.reference_id : String(e.id).match(/^\d+$/) ? 'manual-' + e.id : e.id)}', ${Math.round(e.marginPct * 10) / 10})" title="Marža ${Math.round(e.marginPct)}%">%</button>` : ''}
        ${typeof e.id === 'number' ? `<button type="button" class="acct-icon-btn" onclick="openFileModal(null,null,null,${e.id})" title="Failai">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/></svg>
        </button>` : ''}
        ${e.deletable ? `<button type="button" class="acct-icon-btn acct-icon-del" onclick="deleteAcctEntry(${e.id})" title="Ištrinti">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/></svg>
        </button>` : ''}
      </td>
    </tr>`;
  }).join('');
}

function updateSortIndicators() {
  document.querySelectorAll('#acct-tx-table th.sortable').forEach(th => {
    const col = th.dataset.sort;
    th.classList.remove('sort-asc', 'sort-desc');
    if (col === acctSort.col) th.classList.add(acctSort.dir > 0 ? 'sort-asc' : 'sort-desc');
  });
}

// ── Sync (refresh from WooCommerce) ───────────────────────────────────────────

async function syncAccounting() {
  const btn  = document.getElementById('acct-sync-btn');
  const icon = document.getElementById('acct-sync-icon');
  btn.disabled = true;
  if (icon) icon.style.animation = 'acct-spin 0.9s linear infinite';

  try {
    const { results } = await api('/api/orders/sync', { method: 'POST' });
    const failed = results.filter(r => r.status === 'error');
    if (failed.length) toast('Nepavyko: ' + failed.map(r => r.name).join(', '), 'error');
    await loadAccounting(true);
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    if (icon) icon.style.animation = '';
  }
}

async function syncSheetsAccounting(force = false) {
  const btn  = document.getElementById('acct-sheets-sync-btn');
  const icon = document.getElementById('acct-sheets-sync-icon');
  btn.disabled = true;
  if (icon) icon.style.animation = 'acct-spin 0.9s linear infinite';

  try {
    const { results } = await api('/api/accounting/sync-sheets', { method: 'POST', body: JSON.stringify({ force: force === true }) });
    if (!results.ok) {
      toast(results.reason === 'not_configured'
        ? 'Google Sheets neprijungta (trūksta ENV)'
        : 'Sinchronizacija praleista', 'error');
      return;
    }
    toast(`Sheets: B2B +${results.b2b.added} (atnaujinta ${results.b2b.updated}), išlaidos +${results.expenses.added} (atnaujinta ${results.expenses.updated})`);
    await loadAccounting(true);
  } catch (err) {
    // the safety stop: many rows disappeared from the sheet at once
    if (/"force"/.test(err.message) && confirm(err.message + '\n\nAr tikrai pašalinti šias eilutes iš skaičiavimų?')) {
      return syncSheetsAccounting(true);
    }
    toast('Klaida: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    if (icon) icon.style.animation = '';
  }
}

// ── CSV export ────────────────────────────────────────────────────────────────

function exportCSV() {
  const p = new URLSearchParams();
  if (acctPeriodData.from && acctPeriodData.to) {
    p.set('from', acctPeriodData.from);
    p.set('to', acctPeriodData.to);
  }
  const storeId = document.getElementById('acct-store-filter')?.value;
  if (storeId) p.set('store_id', storeId);
  window.location.href = `/api/accounting/export.csv?${p}`;
}

// ── Expense modal ─────────────────────────────────────────────────────────────

function openExpenseModal() {
  const form = document.getElementById('expense-form');
  form.reset();
  form.elements['entry_date'].value = new Date().toISOString().slice(0, 10);
  if (form.elements['category']) form.elements['category'].value = 'Kita';
  document.getElementById('expense-modal').hidden = false;
}

function closeExpenseModal() {
  document.getElementById('expense-modal').hidden = true;
}

async function saveExpense() {
  const form = document.getElementById('expense-form');
  if (!form.reportValidity()) return;
  const data = Object.fromEntries(new FormData(form).entries());
  try {
    await api('/api/accounting', { method: 'POST', body: JSON.stringify(data) });
    toast('Įrašas išsaugotas');
    closeExpenseModal();
    await loadAccounting();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

async function deleteAcctEntry(id) {
  if (!confirm('Ištrinti šį įrašą?')) return;
  try {
    await api(`/api/accounting/${id}`, { method: 'DELETE' });
    toast('Įrašas ištrintas');
    await loadAccounting();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Pipeline prognozė panel ───────────────────────────────────────────────────

function renderPipelinePanel(deals, total) {
  const el = document.getElementById('acct-pipeline-panel');
  if (!el) return;

  if (!deals?.length) {
    el.innerHTML = `<div class="pipeline-empty-state">
      <i data-lucide="trending-up" style="width:40px;height:40px;color:#aeaeb2;stroke-width:1.5"></i>
      <h4>No active opportunities</h4>
      <button class="btn-secondary" style="font-size:12px;padding:5px 12px;margin-top:4px" onclick="openDealModal()">+ Add Deal</button>
    </div>`;
    if (window.lucide) lucide.createIcons();
    return;
  }

  const STAGE_CLS = { lead: 'pipeline-stage-lead', quoted: 'pipeline-stage-quoted', negotiating: 'pipeline-stage-neg' };
  const rows = deals.map(d => {
    const amt = d.currency === 'EUR' ? `€${parseFloat(d.amount || 0).toFixed(0)}` : `${parseFloat(d.amount || 0).toFixed(0)} ${d.currency}`;
    return `<div class="pipeline-deal-row">
      <div class="pipeline-deal-name">${esc(d.customer_name)}</div>
      <div class="pipeline-deal-desc">${esc(d.description || '')}</div>
      <div class="pipeline-deal-meta">
        <span class="pipeline-stage-badge ${STAGE_CLS[d.status] || 'pipeline-stage-lead'}">${esc(d.status)}</span>
        <span class="pipeline-deal-val">${amt}</span>
      </div>
    </div>`;
  }).join('');

  const totalFmt = total ? `€${Math.round(total).toLocaleString('lt-LT')}` : '—';
  el.innerHTML = `${rows}<div class="pipeline-total-row"><span>Pipeline iš viso</span><span>${totalFmt}</span></div>`;
}

// ── Paskutiniai užsakymai panel ───────────────────────────────────────────────

function renderRecentOrdersPanel(orders) {
  const el = document.getElementById('acct-recent-orders');
  if (!el) return;

  if (!orders?.length) {
    el.innerHTML = '<div class="acct-empty-mini">Nėra užsakymų</div>';
    return;
  }

  const STORE_LABEL = { ...Object.fromEntries(window.STORE_LIST.map(s => [s.id, s.label])), b2b: 'B2B' };
  const STORE_COLOR = { ...Object.fromEntries(window.STORE_LIST.map(s => [s.id, s.color])), b2b: '#7c3aed' };

  el.innerHTML = orders.map(o => {
    const label = STORE_LABEL[o.store_id] || (o.is_b2b ? 'B2B' : '?');
    const color = STORE_COLOR[o.store_id] || '#7c3aed';
    const eur = o.amountEUR != null ? o.amountEUR : parseFloat(o.total || 0);
    const amt = `€${eur.toFixed(2)}`;
    const email = esc(o.customer_email || o.customer_name || '—');
    return `<div class="recent-order-row" onclick="switchView('orders')" title="Peržiūrėti užsakymus">
      <span class="acct-store-pill" style="background:${color}1a;color:${color};flex-shrink:0">${label}</span>
      <span class="recent-order-num">#${o.order_id}</span>
      <span class="recent-order-email">${email}</span>
      <span class="recent-order-amt">${amt}</span>
    </div>`;
  }).join('');
}

// ── Šaltiniai panel ───────────────────────────────────────────────────────────

function renderShaltiniaiPanel(sources) {
  const el = document.getElementById('acct-saltiniai-panel');
  const sub = document.getElementById('acct-saltiniai-sub');
  if (!el || !sources) return;

  const { rows, totalTagged, totalOrders } = sources;
  if (sub) sub.textContent = `${totalTagged} / ${totalOrders} pažymėta`;

  if (!rows?.length) {
    el.innerHTML = '<div class="acct-empty-mini">Nė vieno užsakymo nepažymėta</div>';
    return;
  }

  el.innerHTML = rows.map(r => `
    <div class="saltiniai-row">
      <span class="saltiniai-source">${esc(r.source)}</span>
      <span class="saltiniai-count">${r.count} užs.</span>
    </div>
  `).join('');
}

// ── Transactions toggle ───────────────────────────────────────────────────────

function toggleTransactions() {
  const panel = document.getElementById('acct-tx-panel');
  const btn   = document.getElementById('acct-toggle-tx-btn');
  if (!panel) return;
  const nowHidden = panel.hidden;
  panel.hidden = !nowHidden;
  if (btn) btn.textContent = nowHidden ? 'Slėpti sandorius ↑' : 'Rodyti sandorius ↓';
}

// ── Init ──────────────────────────────────────────────────────────────────────

function setPeriod(period) {
  acctPeriod = period;
  document.querySelectorAll('.acct-period-btn[data-period]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.period === period);
  });
  const customEl = document.getElementById('acct-custom-range');
  customEl.hidden = period !== 'custom';
  if (period === 'custom') return;
  loadAccounting();
}

function initAccounting() {
  document.querySelectorAll('.acct-period-btn[data-period]').forEach(btn => {
    btn.addEventListener('click', () => setPeriod(btn.dataset.period));
  });

  document.querySelectorAll('[data-acct-mode]').forEach(b => b.addEventListener('click', () => setAcctMode(b.dataset.acctMode)));
  initExpenses();

  document.getElementById('chart-mode-eur')?.addEventListener('click', () => setChartMode('eur'));
  document.getElementById('chart-mode-stores')?.addEventListener('click', () => setChartMode('stores'));

  document.getElementById('acct-apply-range')?.addEventListener('click', () => {
    acctCustomFrom = document.getElementById('acct-from').value;
    acctCustomTo   = document.getElementById('acct-to').value;
    if (acctCustomFrom && acctCustomTo) loadAccounting();
  });

  ['acct-type-filter', 'acct-category-filter', 'acct-store-filter'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => loadAccounting());
  });

  document.querySelectorAll('#acct-tx-table th.sortable').forEach(th => {
    th.addEventListener('click', () => {
      const col = th.dataset.sort;
      if (acctSort.col === col) acctSort.dir *= -1;
      else { acctSort.col = col; acctSort.dir = col === 'entry_date' ? -1 : 1; }
      updateSortIndicators();
      renderEntries(acctEntries);
    });
  });

  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  document.getElementById('acct-from').value = first.toLocaleDateString('sv-SE');
  document.getElementById('acct-to').value   = now.toLocaleDateString('sv-SE');
  acctCustomFrom = first.toLocaleDateString('sv-SE');
  acctCustomTo   = now.toLocaleDateString('sv-SE');
}

// ── Šiandien / Founder Brain widget ──────────────────────────────────────────

async function loadTodayPanel() {
  const el = document.getElementById('acct-today-panel');
  const titleEl = document.getElementById('acct-today-title');
  if (!el) return;

  const todayLabel = new Date().toLocaleDateString('lt-LT', { weekday: 'long', day: 'numeric', month: 'long' });
  if (titleEl) titleEl.textContent = todayLabel.charAt(0).toUpperCase() + todayLabel.slice(1);

  try {
    const d = await api('/api/accounting/today');

    const heroHtml = `<div class="today-hero">
      <div class="today-stat">
        <div class="today-stat-val">${d.todayOrders}</div>
        <div class="today-stat-lbl">Užsakymų</div>
      </div>
      <div class="today-stat">
        <div class="today-stat-val">${d.todayRevenue > 0 ? '€' + Math.round(d.todayRevenue).toLocaleString('lt-LT') : '—'}</div>
        <div class="today-stat-lbl">Pajamos</div>
      </div>
    </div>
    ${d.todayOrders === 0 ? '<div class="today-empty">Šiandien dar nėra užsakymų</div>' : ''}`;

    const alertsHtml = d.alerts.length
      ? `<div class="today-alerts">${d.alerts.map(a => `
        <div class="today-alert" style="background:${a.bg};color:${a.color}">
          <i data-lucide="${a.icon}" class="today-alert-icon" style="color:${a.color};stroke-width:1.8"></i>
          <span>${esc(a.text)}</span>
        </div>`).join('')}</div>`
      : '';

    el.innerHTML = heroHtml + alertsHtml;
    if (window.lucide) lucide.createIcons();
  } catch {
    el.innerHTML = '<div class="acct-empty-mini">Nepavyko užkrauti</div>';
  }
}
