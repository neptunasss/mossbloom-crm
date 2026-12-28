'use strict';

// Apskaita: financial summary, cash flow, income, expenses, classification,
// VAT and monthly reports. All figures come from the server's ledger.
(() => {
  const STORES = [...window.STORE_LIST.map(s => ({ id: s.id, name: s.name, color: s.color })), { id: 'b2b', name: 'B2B', color: '#8b7fd1' }];
  const BIZ = {
    mossbloom: 'Mossbloom — visos parduotuvės', ...Object.fromEntries(STORES.map(s => [s.id, s.id === 'b2b' ? 'Mossbloom B2B' : s.name])),
    other: 'Kita įmonės veikla', shared: 'Bendra įmonės išlaida', unclassified: 'Neklasifikuota',
  };
  const KIND = { material: 'Medžiagos', operating: 'Veiklos sąnaudos', vat: 'PVM', profit_tax: 'Pelno mokestis', transfer: 'Pinigų pervedimas' };
  const BY = { manual: 'rankiniu būdu', rule: 'pagal taisyklę', default: 'automatiškai', none: '' };
  const SOURCE = { woocommerce: 'Parduotuvė', b2b: 'B2B lentelė', sandoriai: 'Sandoriai', google_sheets: 'Google Sheets', manual: 'Įvesta ranka' };
  const PERIODS = [['this_month', 'Šis mėnuo'], ['last_month', 'Praėjęs mėnuo'], ['this_quarter', 'Šis ketvirtis'], ['last_quarter', 'Praėjęs ketvirtis'], ['this_year', 'Šie metai'], ['custom', 'Pasirinktos datos']];
  const TABS = [['summary', 'Finansinė suvestinė'], ['cash', 'Pinigų srautai'], ['income', 'Pajamos'], ['expenses', 'Išlaidos'], ['unclassified', 'Neklasifikuotos išlaidos'], ['vat', 'PVM ir mokesčiai'], ['reports', 'Mėnesio ataskaitos']];
  const MONTHS = ['Sau', 'Vas', 'Kov', 'Bal', 'Geg', 'Bir', 'Lie', 'Rgp', 'Rgs', 'Spa', 'Lap', 'Gru'];

  const state = {
    tab: 'summary', period: 'this_month', from: '', to: '', store: '', data: null,
    expenses: [], types: [], selected: new Set(), view: 'unclassified', allTime: true, rules: [], history: [], preview: null, draft: {},
    vat: null, year: String(new Date().getFullYear()), months: [], margins: null, mbOnly: true,
  };
  let chart = null;
  let seq = 0;

  const $ = id => document.getElementById(id);
  const money = n => (n == null ? '—' : new Intl.NumberFormat('lt-LT', { style: 'currency', currency: 'EUR' }).format(n));
  const num = n => Number(n || 0).toLocaleString('lt-LT', { maximumFractionDigits: 1 });
  const option = (v, label, current) => `<option value="${esc(v)}"${String(v) === String(current) ? ' selected' : ''}>${esc(label)}</option>`;
  const options = (map, current, first) => (first != null ? option('', first, current) : '') + Object.entries(map).map(([v, l]) => option(v, l, current)).join('');
  const icons = () => window.lucide && lucide.createIcons();
  const empty = text => `<p class="gm-empty gm-empty-page">${text}</p>`;
  const stat = (label, value, note = '', tone = '') => `<div class="ap-stat"><span>${label}</span><strong class="${tone}">${value}</strong>${note ? `<small>${note}</small>` : ''}</div>`;
  const change = (block) => (block?.changePct == null ? 'nėra su kuo palyginti' : `${block.changePct >= 0 ? '+' : '−'}${num(Math.abs(block.changePct))} % nei ankstesnį laikotarpį`);
  const table = (heads, rows, none) => (rows.length
    ? `<table class="gm-table ap-table"><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(cells => `<tr>${cells.map((c, i) => `<td data-label="${esc(heads[i])}"><div>${c}</div></td>`).join('')}</tr>`).join('')}</tbody></table>`
    : empty(none));
  const card = (title, body, note = '') => `<section class="kn-card"><div class="ap-head"><h3>${title}</h3>${note ? `<span class="gm-card-sub">${note}</span>` : ''}</div>${body}</section>`;
  const storeName = id => STORES.find(s => s.id === id)?.name || 'Nepriskirta';

  const params = () => {
    const p = new URLSearchParams({ period: state.period });
    if (state.period === 'custom' && state.from && state.to) { p.set('from', state.from); p.set('to', state.to); }
    if (state.store) p.set('store_id', state.store);
    return p;
  };

  // ── loading ────────────────────────────────────────────────────────────────
  async function load() {
    const mine = ++seq;
    $('ap-content').setAttribute('aria-busy', 'true');
    try {
      const data = await api(`/api/accounting/dashboard?${params()}`);
      const extra = await loadTab(data.period);
      if (mine !== seq) return;
      state.data = data;
      Object.assign(state, extra);
      for (const id of [...state.selected]) if (!state.expenses.some(e => e.id === id)) state.selected.delete(id);
      render();
    } catch (err) {
      if (mine === seq) $('ap-content').innerHTML = empty(`Nepavyko įkelti: ${esc(err.message)} <button type="button" class="gm-btn" data-action="reload">Bandyti dar kartą</button>`);
    } finally {
      if (mine === seq) $('ap-content').removeAttribute('aria-busy');
    }
  }

  async function loadTab(period) {
    if (state.tab === 'summary') return { margins: await api('/api/accounting/margins') };
    if (state.tab === 'vat') return { vat: await api(`/api/accounting/vat?${params()}`) };
    if (state.tab === 'reports') return { months: (await api(`/api/accounting/monthly?year=${state.year}${state.store ? `&store_id=${state.store}` : ''}`)).months };
    if (state.tab !== 'unclassified') return {};
    const p = new URLSearchParams();
    if (!state.allTime) { p.set('from', period.from); p.set('to', period.to); }
    if (state.view) p.set('biz', state.view);
    const [list, rules, history] = await Promise.all([api(`/api/accounting/expenses?${p}`), api('/api/accounting/rules'), api('/api/accounting/history')]);
    return { expenses: list.expenses, types: list.types, rules: rules.rules, history: history.history };
  }

  // ── tabs ───────────────────────────────────────────────────────────────────
  function summaryView() {
    const { stats: s, storeProfit, marginPct, unallocatedEUR } = state.data;
    const rows = storeProfit.map(r => [
      r.id === 'total' ? '<strong>Iš viso</strong>' : esc(r.name), r.orders, money(r.revenueEUR), money(r.costsEUR),
      `<span class="${r.profitEUR < 0 ? 'ap-bad' : ''}">${money(r.profitEUR)}</span>`, `${num(r.marginPct)} %`,
    ]);
    return `
      <p class="gm-note">Įvertinimas, ne buhalterinis pelnas: savikaina skaičiuojama pagal ${num(marginPct)} % bendrąją maržą, atimamos tik Mossbloom priskirtos veiklos sąnaudos.${unallocatedEUR ? ` Pasirinktos parduotuvės skaičiuose nėra ${money(unallocatedEUR)} bendrų išlaidų.` : ''}</p>
      <div class="ap-stats">
        ${stat('Pajamos be PVM', money(s.netIncome.value), change(s.netIncome))}
        ${stat('Prognozuojama savikaina', money(s.cogs.value))}
        ${stat('Veiklos sąnaudos', money(s.opex.value), change(s.opex))}
        ${stat('Prognozuojamas veiklos pelnas', money(s.profit.value), change(s.profit), s.profit.value < 0 ? 'ap-bad' : 'ap-good')}
        ${stat('Pelno marža', `${num(s.profitMargin.value)} %`)}
        ${stat('Neklasifikuota', money(s.unclassified.value), `${s.unclassified.count} įr., neįskaičiuota`, s.unclassified.count ? 'ap-warn' : '')}
      </div>
      ${card('Pagal parduotuves', table(['Parduotuvė', 'Užs.', 'Pajamos be PVM', 'Savikaina ir sąnaudos', 'Pelnas', 'Marža'], rows, 'Duomenų nėra'))}
      ${card('12 mėnesių', '<div class="ap-chart"><canvas id="ap-chart" role="img" aria-label="Pajamos be PVM ir savikaina su sąnaudomis per 12 mėnesių"></canvas></div>')}
      ${marginsView()}`;
  }

  function marginsView() {
    const m = state.margins;
    return `<details class="kn-card"><summary>Savikainos prielaidos (bendroji marža)</summary>
      <div class="gm-toolbar"><label class="gm-card-sub" for="ap-margin">Numatytoji, %</label>
        <input id="ap-margin" class="gm-control" type="number" min="0" max="100" value="${m.global}">
        <button type="button" class="gm-btn" data-action="margin-global">Išsaugoti</button></div>
      <div class="gm-toolbar"><select id="ap-product" class="gm-control ap-wide" aria-label="Produktas">${m.products.map(p => option(p.key, p.margin_pct != null ? `${p.name} — ${p.margin_pct} %` : p.name, '')).join('')}</select>
        <input id="ap-product-margin" class="gm-control" type="number" min="0" max="100" placeholder="Marža %" aria-label="Produkto marža">
        <button type="button" class="gm-btn" data-action="margin-product">Nustatyti produktui</button></div>
      <p class="gm-card-sub">Vieno užsakymo maržą keiskite skiltyje „Pajamos“.</p></details>`;
  }

  function cashView() {
    const { stats: s, storeProfit } = state.data;
    const rows = storeProfit.map(r => [
      r.id === 'total' ? '<strong>Iš viso</strong>' : esc(r.name), money(r.cashInEUR), money(r.cashOutEUR),
      `<span class="${r.cashFlowEUR < 0 ? 'ap-bad' : ''}">${money(r.cashFlowEUR)}</span>`,
    ]);
    return `
      <p class="gm-note">Faktiškai gauti ir sumokėti pinigai (su PVM). Medžiagų pirkimas nėra to mėnesio parduotų prekių savikaina. „Laimėti“ sandoriai be patvirtinto mokėjimo čia neskaičiuojami.</p>
      <div class="ap-stats">
        ${stat('Gautos įplaukos', money(s.cashIn.value), change(s.cashIn))}
        ${stat('Sumokėta', money(s.cashOut.value), change(s.cashOut))}
        ${stat('Pinigų srautas', money(s.cashFlow.value), change(s.cashFlow), s.cashFlow.value < 0 ? 'ap-bad' : 'ap-good')}
        ${stat('Iš sumokėtų – medžiagos', money(s.materialsPaid.value))}
        ${stat('Laukiama apmokėjimo', money(s.outstanding.value))}
      </div>
      ${card('Pagal parduotuves', table(['Parduotuvė', 'Įplaukos', 'Mokėjimai', 'Srautas'], rows, 'Duomenų nėra'))}
      ${card('12 mėnesių', '<div class="ap-chart"><canvas id="ap-chart" role="img" aria-label="Įplaukos ir mokėjimai per 12 mėnesių"></canvas></div>')}`;
  }

  const del = e => (e.deletable ? `<button type="button" class="gm-move" data-del="${e.id}" aria-label="Ištrinti įrašą"><i data-lucide="trash-2"></i></button>` : '');

  function incomeView() {
    const list = state.data.entries.filter(e => e.type === 'income');
    const rows = list.map(e => [
      fmtDate(e.entry_date),
      `<span class="ap-text">${esc(e.description)}</span><span class="gm-card-order">${SOURCE[e.source] || esc(e.source)}${e.duplicate ? ' · dublikatas, neskaičiuojama' : ''}</span>`,
      esc(storeName(e.storeKey)),
      e.paid ? '<span class="gm-chip good">Gauta</span>' : '<span class="gm-chip warn">Laukiama</span>',
      `${money(e.amountEUR)}${e.unconverted ? ' <span class="gm-chip bad">nėra kurso</span>' : ''}`,
      `<span class="ap-actions">${e.marginPct != null ? `<button type="button" class="gm-btn" data-order="${esc(e.source === 'sandoriai' ? `deal-${e.reference_id}` : /^\d+$/.test(String(e.id)) ? `manual-${e.id}` : e.id)}" data-margin="${Math.round(e.marginPct * 10) / 10}">Marža ${num(e.marginPct)} %</button>` : ''}${del(e)}</span>`,
    ]);
    return `
      <div class="ap-stats">
        ${stat('Pardavimai su PVM', money(state.data.stats.income.value), change(state.data.stats.income))}
        ${stat('Pajamos be PVM', money(state.data.stats.netIncome.value))}
        ${stat('Užsakymai', state.data.stats.orderCount.value, `vidutinis ${money(state.data.stats.avgOrder.value)}`)}
        ${stat('Laukiama apmokėjimo', money(state.data.stats.outstanding.value))}
      </div>
      ${card('Pardavimai pagal parduotuves, 12 mėnesių', '<div class="ap-chart"><canvas id="ap-chart" role="img" aria-label="Pardavimai pagal parduotuves per 12 mėnesių"></canvas></div>')}
      ${card('Pajamų įrašai', table(['Data', 'Aprašymas', 'Parduotuvė', 'Būsena', 'Suma', 'Veiksmai'], rows, 'Šiuo laikotarpiu pajamų nėra'), `${list.length} įr.`)}`;
  }

  function expensesView() {
    const all = state.data.entries.filter(e => e.type === 'expense');
    const list = state.mbOnly ? all.filter(e => e.mbEUR > 0) : all;
    const sum = (l, k) => l.reduce((n, e) => n + (e.duplicate || e.unconverted ? 0 : e[k]), 0);
    const byCategory = Object.entries(state.data.expensesByCategory.cash.byCategory).sort((a, b) => b[1] - a[1]);
    const max = byCategory[0]?.[1] || 1;
    const rows = list.map(e => [
      fmtDate(e.entry_date),
      `<span class="ap-text">${esc(e.description)}</span><span class="gm-card-order">${esc(e.category || 'Kita')} · ${SOURCE[e.source] || esc(e.source)}${e.duplicate ? ' · dublikatas, neskaičiuojama' : ''}</span>`,
      `${esc(BIZ[e.biz] || e.biz)}${e.biz === 'shared' ? ` (${e.sharePct ?? 0} %)` : ''}<span class="gm-card-order">${KIND[e.costKind] || ''}</span>`,
      money(e.amountEUR), money(e.mbEUR),
      `<span class="ap-actions">${typeof e.id === 'number' ? `<button type="button" class="gm-move" data-files="${e.id}" aria-label="Priedai"><i data-lucide="paperclip"></i></button>` : ''}${del(e)}</span>`,
    ]);
    return `
      <div class="ap-stats">
        ${stat('Mossbloom išlaidos', money(sum(all, 'mbEUR')))}
        ${stat('Visos įmonės išlaidos', money(sum(all, 'amountEUR')), 'MB Sydzei, visos veiklos')}
        ${stat('Neklasifikuota', money(state.data.stats.unclassified.value), `${state.data.stats.unclassified.count} įr.`, state.data.stats.unclassified.count ? 'ap-warn' : '')}
      </div>
      ${card('Mossbloom išlaidos pagal kategorijas', byCategory.length ? byCategory.map(([name, v]) => `<div class="ap-bar"><span>${esc(name)}</span><i style="width:${Math.max(1, v / max * 100).toFixed(1)}%"></i><strong>${money(v)}</strong></div>`).join('') : empty('Išlaidų nėra'))}
      ${card('Išlaidų įrašai', `<label class="kn-check"><input type="checkbox" id="ap-mb-only"${state.mbOnly ? ' checked' : ''}> Tik Mossbloom</label>${table(['Data', 'Išlaida', 'Priskyrimas', 'Suma', 'Mossbloom dalis', 'Veiksmai'], rows, 'Šiuo laikotarpiu išlaidų nėra')}`, `${list.length} įr. · priskyrimą keiskite skiltyje „Neklasifikuotos išlaidos“`)}`;
  }

  function unclassifiedView() {
    const d = state.draft;
    const rows = state.expenses.map(e => [
      `<input type="checkbox" class="ap-check" data-exp="${e.id}"${state.selected.has(e.id) ? ' checked' : ''} aria-label="Pažymėti">`,
      fmtDate(e.entry_date),
      `<span class="ap-text">${esc(e.sheetType || e.category || '')}${e.sheetNote ? ` — ${esc(e.sheetNote)}` : ''}</span><span class="gm-card-order">${KIND[e.costKind] || ''}${e.duplicate ? ' · dublikatas' : ''}</span>`,
      `${esc(BIZ[e.biz] || e.biz)}${e.biz === 'shared' ? ` (${e.sharePct ?? 0} %)` : ''}<span class="gm-card-order">${BY[e.classifiedBy] || ''}</span>`,
      money(e.amountEUR),
    ]);
    const assignable = Object.fromEntries(Object.entries(BIZ).filter(([v]) => v !== 'unclassified'));
    const ruleText = r => [r.category || 'bet kokia kategorija', r.text && `„${r.text}“`, r.date_from && `nuo ${r.date_from}`, r.date_to && `iki ${r.date_to}`].filter(Boolean).join(' · ');
    const p = state.preview;
    return `
      ${card('Priskyrimas', `
        <div class="gm-toolbar">
          <select id="ap-view" class="gm-control" aria-label="Rodyti">${options(BIZ, state.view, 'Visos išlaidos')}</select>
          <label class="kn-check"><input type="checkbox" id="ap-all-time"${state.allTime ? ' checked' : ''}> Visas laikotarpis</label>
          <label class="kn-check"><input type="checkbox" id="ap-check-all"${rows.length && state.expenses.every(e => state.selected.has(e.id)) ? ' checked' : ''}> Pažymėti visas</label>
        </div>
        <div class="gm-toolbar ap-assign">
          <strong id="ap-selected">Pažymėta: ${state.selected.size}</strong>
          <select id="ap-biz" class="gm-control" aria-label="Priskirti">${options(assignable, '', 'Priskirti…')}</select>
          <input id="ap-share" class="gm-control" type="number" min="0" max="100" value="50" aria-label="Mossbloom dalis procentais, bendroms išlaidoms" title="Mossbloom dalis % (tik bendroms išlaidoms)">
          <select id="ap-kind" class="gm-control" aria-label="Sąnaudų rūšis">${options(KIND, '', 'Rūšis: automatiškai')}</select>
          <button type="button" class="gm-btn primary" data-action="assign">Priskirti pažymėtas</button>
          <button type="button" class="gm-btn" data-action="reset">Grąžinti į automatinį</button>
        </div>
        ${table(['', 'Data', 'Išlaida', 'Priskyrimas', 'Suma'], rows, 'Šiame sąraše išlaidų nėra')}`, `${state.expenses.length} įr. · ${money(state.expenses.reduce((n, e) => n + e.amountEUR, 0))}`)}
      ${card('Taisyklės', `
        <form id="ap-rule" class="gm-grid">
          <label class="gm-field"><span>Kategorija lentelėje</span><select name="category">${option('', 'Bet kokia', d.category)}${state.types.map(t => option(t, t, d.category)).join('')}</select></label>
          <label class="gm-field"><span>Aprašyme yra (pvz. tiekėjas)</span><input name="text" value="${esc(d.text || '')}"></label>
          <label class="gm-field"><span>Nuo</span><input name="date_from" type="date" value="${esc(d.date_from || '')}"></label>
          <label class="gm-field"><span>Iki</span><input name="date_to" type="date" value="${esc(d.date_to || '')}"></label>
          <label class="gm-field"><span>Priskirti</span><select name="biz">${options(assignable, d.biz, 'Pasirinkite…')}</select></label>
          <label class="gm-field"><span>Mossbloom dalis % (bendroms)</span><input name="share_pct" type="number" min="0" max="100" value="${esc(d.share_pct ?? 50)}"></label>
          <button type="submit" class="gm-btn">Peržiūrėti, ką pakeis</button>
        </form>
        <div id="ap-preview" aria-live="polite">${p ? `
          <p class="gm-note">Pakeis ${p.changes.length} įr.${p.manual ? ` Dar ${p.manual} atitinka, bet priskirti ranka ir nesikeis.` : ''} Taisyklė galios ir naujiems įrašams.</p>
          ${p.changes.slice(0, 20).map(c => `<div class="kn-row"><span>${fmtDate(c.date)} · ${esc(c.text)}<br><small>${esc(BIZ[c.from] || c.from)} → ${esc(BIZ[c.to] || c.to)}</small></span><strong>${money(c.currency === 'EUR' ? c.amount : null)}</strong></div>`).join('')}
          ${p.changes.length > 20 ? `<p class="gm-card-sub">ir dar ${p.changes.length - 20}</p>` : ''}
          <button type="button" class="gm-btn primary" data-action="save-rule">Išsaugoti taisyklę</button>` : ''}</div>
        ${state.rules.length ? state.rules.map(r => `<div class="kn-row"><span>${esc(ruleText(r))} → ${esc(BIZ[r.biz] || r.biz)}${r.biz === 'shared' ? ` ${r.share_pct} %` : ''}</span><button type="button" class="gm-move" data-del-rule="${r.id}" aria-label="Ištrinti taisyklę"><i data-lucide="trash-2"></i></button></div>`).join('') : '<p class="gm-empty">Taisyklių dar nėra</p>'}`, 'Rankinis priskyrimas visada viršesnis')}
      ${card('Istorija', state.history.length ? state.history.map(h => `<div class="kn-row"><span>${esc((h.created_at || '').slice(0, 16))} · ${esc(h.summary)}${h.count ? ` (${h.count} įr.)` : ''}${h.biz ? ` → ${esc(BIZ[h.biz] || h.biz)}` : ''}<br><small>${esc(h.example)}</small></span>${h.undone_at ? '<span class="gm-chip">Atšaukta</span>' : `<button type="button" class="gm-btn" data-undo="${h.id}">Atšaukti</button>`}</div>`).join('') : '<p class="gm-empty">Pakeitimų dar nebuvo</p>', 'Paskutiniai 30 veiksmų')}`;
  }

  function vatView() {
    const v = state.vat;
    const t = v.totals;
    const storeRows = Object.entries(v.stores).map(([id, s]) => [
      esc(storeName(id)), money(s.shop.vatEUR), `${money(s.estimated.vatEUR)}<span class="gm-card-order">${s.estimated.count} įr.</span>`,
      `${money(s.zero.grossEUR)}<span class="gm-card-order">${s.zero.count} įr.</span>`, money(s.shop.vatEUR + s.estimated.vatEUR),
    ]);
    const orders = list => table(['Data', 'Pardavimas', 'Parduotuvė', 'Suma su PVM', 'PVM'], list.map(o => [fmtDate(o.date), esc(o.text), esc(storeName(o.store)), money(o.grossEUR), money(o.vatEUR)]), 'Tokių pardavimų nėra');
    const paid = (list, none) => table(['Data', 'Mokėjimas', 'Suma'], list.map(p => [fmtDate(p.date), esc(p.text), money(p.amountEUR)]), none);
    return `
      <p class="gm-note">Tai pardavimų PVM apžvalga, ne deklaracija: pirkimų (atskaitomas) PVM niekur neregistruojamas. Mokesčių nustatymai parduotuvėse ir čia nekeičiami – tarifus ir terminus patvirtinkite su buhalteriu.</p>
      <div class="ap-stats">
        ${stat('PVM, nurodytas parduotuvės', money(t.shop.vatEUR), `${t.shop.count} pardavimų`)}
        ${stat('PVM, apskaičiuotas spėjant 21 %', money(t.estimated.vatEUR), `${t.estimated.count} pardavimų be PVM duomenų`, t.estimated.count ? 'ap-warn' : '')}
        ${stat('Pardavimai su 0 % PVM', money(t.zero.grossEUR), `${t.zero.count} pardavimų, tikras nulis`)}
        ${stat('Sumokėta PVM (visa įmonė)', money(v.vatPayments.reduce((n, p) => n + p.amountEUR, 0)))}
      </div>
      ${card('Pardavimų PVM pagal parduotuves', table(['Parduotuvė', 'Nurodytas PVM', 'Spėjamas PVM', '0 % pardavimai', 'PVM iš viso'], storeRows, 'Pardavimų nėra'))}
      <details class="kn-card"><summary>Pardavimai be PVM duomenų (${v.estimated.length})</summary>${orders(v.estimated)}</details>
      <details class="kn-card"><summary>0 % PVM pardavimai (${v.zero.length})</summary>${orders(v.zero)}</details>
      ${card('PVM mokėjimai', paid(v.vatPayments, 'Šiuo laikotarpiu PVM mokėjimų nėra'))}
      ${card('Pelno mokesčio mokėjimai', paid(v.profitTaxPayments, 'Šiuo laikotarpiu tokių mokėjimų nėra'))}`;
  }

  function reportsView() {
    const now = new Date().getFullYear();
    const rows = state.months.map(m => [
      `${MONTHS[Number(m.month.slice(5)) - 1]} ${m.month.slice(0, 4)}${m.running ? ' <span class="gm-chip">vyksta</span>' : ''}`,
      money(m.netEUR), money(m.cogsEUR + m.opexEUR), money(m.profitEUR), money(m.cashFlowEUR), money(m.vatEUR),
      m.unclassifiedCount ? `<span class="gm-chip warn">${m.unclassifiedCount} įr.</span>` : '—',
      `<a class="gm-btn" href="/api/accounting/export.csv?month=${m.month}${state.store ? `&store_id=${state.store}` : ''}" aria-label="Atsisiųsti ${m.month} CSV">CSV</a>`,
    ]).reverse();
    return `
      <div class="gm-toolbar"><label class="gm-card-sub" for="ap-year">Metai</label><select id="ap-year" class="gm-control">${[now, now - 1, now - 2].map(y => option(y, y, state.year)).join('')}</select></div>
      ${card('Mėnesiai', table(['Mėnuo', 'Pajamos be PVM', 'Savikaina ir sąnaudos', 'Prog. pelnas', 'Pinigų srautas', 'Pardavimų PVM', 'Neklasifikuota', 'Failas'], rows, 'Šiais metais duomenų nėra'), 'Skaičiai perskaičiuojami, kai pasikeičia priskyrimas ar lentelė')}`;
  }

  // ── charts ─────────────────────────────────────────────────────────────────
  function drawChart() {
    chart?.destroy();
    chart = null;
    const canvas = $('ap-chart');
    if (!canvas || !window.Chart) return;
    const months = state.data.chart.months;
    const bars = (label, data, color, stack) => ({ label, data, backgroundColor: color, borderRadius: 4, stack });
    const datasets = state.tab === 'income'
      ? STORES.map(s => bars(s.name, months.map(m => m.stores?.[s.id] || 0), s.color, 'sales')).filter(d => d.data.some(Boolean))
      : state.tab === 'cash'
        ? [bars('Įplaukos', months.map(m => m.cashInEUR), '#B5E784'), bars('Mokėjimai', months.map(m => m.cashOutEUR), '#8C999D')]
        : [bars('Pajamos be PVM', months.map(m => m.incomeEUR), '#B5E784'), bars('Savikaina ir sąnaudos', months.map(m => m.expensesEUR), '#8C999D')];
    const ticks = { color: '#8C999D', font: { size: 11 } };
    const stacked = state.tab === 'income';
    chart = new Chart(canvas, {
      type: 'bar',
      data: { labels: months.map(m => `${MONTHS[Number(m.month.slice(5)) - 1]} '${m.month.slice(2, 4)}`), datasets },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { color: '#8C999D', boxWidth: 10 } }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${money(c.parsed.y)}` } } },
        scales: { x: { stacked, grid: { display: false }, ticks }, y: { stacked, beginAtZero: true, grid: { color: 'rgba(255,255,255,.06)' }, ticks: { ...ticks, callback: v => money(v).replace(/,00/, '') } } },
      },
    });
  }

  function render() {
    document.querySelectorAll('#view-accounting [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === state.tab)));
    $('ap-period-wrap').hidden = state.tab === 'reports' || (state.tab === 'unclassified' && state.allTime);
    $('ap-range').hidden = state.period !== 'custom' || $('ap-period-wrap').hidden;
    if (!state.data) return;
    $('ap-period-label').textContent = `${state.data.period.from} – ${state.data.period.to} · 1 EUR = ${state.data.rate.toFixed(2)} DKK`;
    $('ap-content').innerHTML = { summary: summaryView, cash: cashView, income: incomeView, expenses: expensesView, unclassified: unclassifiedView, vat: vatView, reports: reportsView }[state.tab]();
    drawChart();
    icons();
  }

  // ── actions ────────────────────────────────────────────────────────────────
  async function send(url, method, body, done) {
    try {
      const out = await api(url, { method, body: body && JSON.stringify(body) });
      if (done) toast(typeof done === 'function' ? done(out) : done);
      await load();
      return out;
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  const saveMargin = (scope, key, value) => send('/api/accounting/margins', 'PUT', { scope, key, margin_pct: value }, 'Marža išsaugota');

  function assign(reset) {
    if (!state.selected.size) return toast('Pirmiausia pažymėkite išlaidas', 'error');
    const body = { ids: [...state.selected] };
    if (!reset) {
      Object.assign(body, { biz: $('ap-biz').value, cost_kind: $('ap-kind').value, share_pct: $('ap-share').value });
      if (!body.biz) return toast('Pasirinkite priskyrimą', 'error');
    }
    state.selected.clear();
    send('/api/accounting/classify', 'POST', body, r => `Atnaujinta: ${r.updated}. Atšaukti galima istorijoje.`);
  }

  async function syncShops(button) {
    button.disabled = true;
    try {
      const { results } = await api('/api/orders/sync', { method: 'POST' });
      const failed = results.filter(r => r.status === 'error');
      toast(failed.length ? `Nepavyko: ${failed.map(r => r.name).join(', ')}` : 'Parduotuvės atnaujintos', failed.length ? 'error' : 'success');
      await load();
    } catch (err) { toast(err.message, 'error'); }
    button.disabled = false;
  }

  async function syncSheet(force) {
    try {
      const { results } = await api('/api/accounting/sync-sheets', { method: 'POST', body: JSON.stringify({ force }) });
      if (!results.ok) return toast(results.reason === 'not_configured' ? 'Google Sheets neprijungta' : 'Sinchronizacija praleista', 'error');
      toast(`Lentelė nuskaityta: B2B +${results.b2b.added}, išlaidos +${results.expenses.added}`);
      await load();
    } catch (err) {
      // the safety stop: many rows disappeared from the sheet at once
      if (!force && /"force"/.test(err.message) && confirm(`${err.message}\n\nAr tikrai pašalinti šias eilutes iš skaičiavimų?`)) return syncSheet(true);
      toast(err.message, 'error');
    }
  }

  function bind() {
    const root = $('view-accounting');
    root.addEventListener('click', e => {
      const t = e.target.closest('button');
      if (!t) return;
      const d = t.dataset;
      if (d.tab) { state.tab = d.tab; state.preview = null; load(); }
      else if (d.action === 'reload') load();
      else if (d.action === 'sync-shops') syncShops(t);
      else if (d.action === 'sync-sheet') syncSheet(false);
      else if (d.action === 'csv') {
        const p = new URLSearchParams({ from: state.data.period.from, to: state.data.period.to });
        if (state.store) p.set('store_id', state.store);
        location.href = `/api/accounting/export.csv?${p}`;
      } else if (d.action === 'add') openExpenseModal();
      else if (d.action === 'range') { state.from = $('ap-from').value; state.to = $('ap-to').value; if (state.from && state.to) load(); }
      else if (d.action === 'margin-global') saveMargin('global', null, $('ap-margin').value);
      else if (d.action === 'margin-product') saveMargin('product', $('ap-product').value, $('ap-product-margin').value);
      else if (d.order) {
        const v = prompt('Šio užsakymo bendroji marža, % (tuščia – grįžti prie numatytosios):', d.margin);
        if (v !== null) saveMargin('order', d.order, v.trim().replace(',', '.'));
      } else if (d.files) openFileModal(null, null, null, Number(d.files));
      else if (d.del) { if (confirm('Ištrinti šį ranka įvestą įrašą? Atkurti nebus galima.')) send(`/api/accounting/${d.del}`, 'DELETE', null, 'Įrašas ištrintas'); }
      else if (d.action === 'assign') assign(false);
      else if (d.action === 'reset') assign(true);
      else if (d.action === 'save-rule') {
        const body = state.draft;
        state.preview = null;
        state.draft = {};
        send('/api/accounting/rules', 'POST', body, 'Taisyklė išsaugota');
      } else if (d.delRule) { if (confirm('Ištrinti šią taisyklę?')) send(`/api/accounting/rules/${d.delRule}`, 'DELETE', null, 'Taisyklė ištrinta. Atšaukti galima istorijoje.'); }
      else if (d.undo) send(`/api/accounting/history/${d.undo}/undo`, 'POST', null, r => (r.skipped ? `Atšaukta ${r.restored}; ${r.skipped} įr. palikti, nes vėliau buvo pakeisti` : 'Atšaukta'));
    });
    root.addEventListener('submit', async e => {
      e.preventDefault();
      if (e.target.id !== 'ap-rule') return;
      state.draft = Object.fromEntries(new FormData(e.target));
      try {
        state.preview = await api('/api/accounting/rules/preview', { method: 'POST', body: JSON.stringify(state.draft) });
        render();
      } catch (err) { toast(err.message, 'error'); }
    });
    root.addEventListener('input', e => {
      // a changed rule has to be previewed again before it can be saved
      const form = e.target.closest('#ap-rule');
      if (!form) return;
      state.draft = Object.fromEntries(new FormData(form));
      state.preview = null;
      $('ap-preview').innerHTML = '';
    });
    root.addEventListener('change', e => {
      const t = e.target;
      if (t.id === 'ap-period') { state.period = t.value; if (state.period === 'custom') render(); else load(); }
      else if (t.id === 'ap-store') { state.store = t.value; load(); }
      else if (t.id === 'ap-year') { state.year = t.value; load(); }
      else if (t.id === 'ap-view') { state.view = t.value; state.selected.clear(); load(); }
      else if (t.id === 'ap-all-time') { state.allTime = t.checked; state.selected.clear(); load(); }
      else if (t.id === 'ap-mb-only') { state.mbOnly = t.checked; render(); }
      else if (t.id === 'ap-check-all' || t.dataset.exp) {
        if (t.dataset.exp) t.checked ? state.selected.add(Number(t.dataset.exp)) : state.selected.delete(Number(t.dataset.exp));
        else for (const x of state.expenses) t.checked ? state.selected.add(x.id) : state.selected.delete(x.id);
        root.querySelectorAll('[data-exp]').forEach(c => { c.checked = state.selected.has(Number(c.dataset.exp)); });
        $('ap-selected').textContent = `Pažymėta: ${state.selected.size}`;
      }
    });
  }

  // ── manual entry (the dialog lives in index.html) ──────────────────────────
  const today = () => new Date().toLocaleDateString('sv-SE');
  window.openExpenseModal = () => {
    const form = $('expense-form');
    form.reset();
    form.elements.entry_date.value = today();
    $('expense-modal').hidden = false;
  };
  window.closeExpenseModal = () => { $('expense-modal').hidden = true; };
  window.saveExpense = async () => {
    const form = $('expense-form');
    if (!form.reportValidity()) return;
    state.mbOnly = false; // a new entry may not be attributed yet, and must not seem to vanish
    if (await send('/api/accounting', 'POST', Object.fromEntries(new FormData(form)), 'Įrašas išsaugotas')) window.closeExpenseModal();
  };

  window.initAccounting = () => {
    $('ap-period').innerHTML = PERIODS.map(([v, l]) => option(v, l, state.period)).join('');
    $('ap-store').innerHTML = option('', 'Visos parduotuvės', '') + STORES.map(s => option(s.id, s.name, '')).join('');
    $('ap-tabs').innerHTML = TABS.map(([v, l]) => `<button type="button" role="tab" data-tab="${v}">${l}</button>`).join('');
    $('ap-to').value = today();
    $('ap-from').value = `${today().slice(0, 7)}-01`;
    bind();
  };
  window.showAccounting = tab => { state.tab = tab; state.allTime = true; };
  window.loadAccounting = () => {
    const count = $('header-count');
    if (count) count.textContent = '';
    return load();
  };
})();
