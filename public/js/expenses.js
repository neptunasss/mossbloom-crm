'use strict';

// Expense review, classification rules and gross-margin settings (Apskaita view).
const BIZ_LABEL = {
  mossbloom: 'Mossbloom — visos parduotuvės',
  ...Object.fromEntries(window.STORE_LIST.map(s => [s.id, s.name])),
  b2b: 'Mossbloom B2B',
  other: 'Kita įmonės veikla',
  shared: 'Bendra įmonės išlaida',
  unclassified: 'Neklasifikuota',
};
const KIND_LABEL = { material: 'Medžiagos', operating: 'Veiklos sąnaudos', vat: 'PVM', profit_tax: 'Pelno mokestis', transfer: 'Pinigų pervedimas' };
const BY_LABEL = { manual: 'rankiniu būdu', rule: 'pagal taisyklę', default: 'automatiškai', none: '' };

let expList = [];
const expSelected = new Set();

const bizOptions = (first, skip = []) => `<option value="">${first}</option>` +
  Object.entries(BIZ_LABEL).filter(([v]) => !skip.includes(v)).map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
const kindOptions = () => '<option value="">Rūšis: automatiškai</option>' +
  Object.entries(KIND_LABEL).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
const el = id => document.getElementById(id);

async function loadExpenseReview() {
  const p = new URLSearchParams();
  if (!el('exp-all-time').checked && acctPeriodData.from) {
    p.set('from', acctPeriodData.from);
    p.set('to', acctPeriodData.to);
  }
  if (el('exp-view').value) p.set('biz', el('exp-view').value);
  try {
    const { expenses, types } = await api(`/api/accounting/expenses?${p}`);
    expList = expenses;
    for (const id of [...expSelected]) if (!expList.some(e => e.id === id)) expSelected.delete(id);
    const cat = el('rule-category');
    const chosen = cat.value;
    cat.innerHTML = '<option value="">Bet kokia kategorija</option>' + types.map(t => `<option>${esc(t)}</option>`).join('');
    cat.value = chosen;
    renderExpenseReview();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

function renderExpenseReview() {
  el('exp-count').textContent = `${expList.length} įrašų · ${fmtEUR(expList.reduce((s, e) => s + e.amountEUR, 0))}`;
  el('exp-selected').textContent = `Pažymėta: ${expSelected.size}`;
  el('exp-check-all').checked = expList.length > 0 && expList.every(e => expSelected.has(e.id));
  el('exp-tbody').innerHTML = expList.length ? expList.map(e => `<tr>
    <td><input type="checkbox" data-exp="${e.id}" ${expSelected.has(e.id) ? 'checked' : ''}></td>
    <td class="acct-tx-date">${fmtDate(e.entry_date)}</td>
    <td><div class="acct-tx-desc">${esc(e.sheetType || e.category || '')}${e.sheetNote ? ' — ' + esc(e.sheetNote) : ''}</div>
      <div class="acct-tx-cat">${KIND_LABEL[e.costKind] || ''}${e.duplicate ? ' · dubliuoja Google Sheets įrašą, neskaičiuojama' : ''}</div></td>
    <td>${esc(BIZ_LABEL[e.biz] || e.biz)}${e.biz === 'shared' ? ` (${e.sharePct ?? 0}%)` : ''}<div class="acct-tx-cat">${BY_LABEL[e.classifiedBy] || ''}</div></td>
    <td class="num acct-amt-out">${fmtEUR(e.amountEUR)}</td>
  </tr>`).join('') : '<tr><td colspan="5" class="acct-empty-mini">Šiame sąraše išlaidų nėra</td></tr>';
}

async function classifySelected(reset = false) {
  if (!expSelected.size) return toast('Pirmiausia pažymėkite išlaidas', 'error');
  const body = { ids: [...expSelected] };
  if (!reset) {
    body.biz = el('exp-biz').value;
    body.cost_kind = el('exp-kind').value;
    body.share_pct = el('exp-share').value;
    if (!body.biz) return toast('Pasirinkite priskyrimą', 'error');
  }
  try {
    const { updated } = await api('/api/accounting/classify', { method: 'POST', body: JSON.stringify(body) });
    toast(`Atnaujinta: ${updated}`);
    expSelected.clear();
    await loadAccounting(true);
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Rules ────────────────────────────────────────────────────────────────────
async function loadRules() {
  const { rules } = await api('/api/accounting/rules');
  el('rule-list').innerHTML = rules.length ? rules.map(r => `<div class="saltiniai-row">
    <span class="saltiniai-source">${esc([r.category || 'bet kokia kategorija', r.text && `„${r.text}“`, r.date_from && `nuo ${r.date_from}`, r.date_to && `iki ${r.date_to}`].filter(Boolean).join(' · '))}
      → ${esc(BIZ_LABEL[r.biz])}${r.biz === 'shared' ? ` ${r.share_pct}%` : ''}</span>
    <button type="button" class="acct-icon-btn acct-icon-del" data-rule="${r.id}" title="Ištrinti">×</button>
  </div>`).join('') : '<div class="acct-empty-mini">Taisyklių dar nėra</div>';
}

async function saveRule() {
  const body = {
    category: el('rule-category').value, text: el('rule-text').value,
    date_from: el('rule-from').value, date_to: el('rule-to').value,
    biz: el('rule-biz').value, share_pct: el('rule-share').value,
  };
  try {
    await api('/api/accounting/rules', { method: 'POST', body: JSON.stringify(body) });
    el('rule-text').value = '';
    await loadRules();
    await loadAccounting(true);
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Margin ───────────────────────────────────────────────────────────────────
async function loadMargins() {
  const m = await api('/api/accounting/margins');
  el('margin-global').value = m.global;
  el('margin-product').innerHTML = m.products.map(p =>
    `<option value="${esc(p.key)}">${esc(p.name)}${p.margin_pct != null ? ` — ${p.margin_pct}%` : ''}</option>`).join('');
}

async function saveMargin(scope, key, value) {
  try {
    await api('/api/accounting/margins', { method: 'PUT', body: JSON.stringify({ scope, key, margin_pct: value }) });
    toast('Marža išsaugota');
    await loadMargins();
    await loadAccounting(true);
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

/** Called from the transactions list for one order. */
function editOrderMargin(key, current) {
  const v = prompt('Šio užsakymo bendroji marža, % (tuščia — grįžti prie numatytosios):', current);
  if (v !== null) saveMargin('order', key, v.trim().replace(',', '.'));
}

function initExpenses() {
  el('exp-biz').innerHTML = bizOptions('Priskirti…', ['unclassified']);
  el('rule-biz').innerHTML = bizOptions('Priskirti…', ['unclassified']);
  el('exp-kind').innerHTML = kindOptions();
  el('exp-view').innerHTML = bizOptions('Visos išlaidos');
  el('exp-view').value = 'unclassified';
  el('exp-view').addEventListener('change', () => { expSelected.clear(); loadExpenseReview(); });
  el('exp-all-time').addEventListener('change', () => { expSelected.clear(); loadExpenseReview(); });
  el('exp-check-all').addEventListener('change', e => {
    for (const x of expList) e.target.checked ? expSelected.add(x.id) : expSelected.delete(x.id);
    renderExpenseReview();
  });
  el('exp-tbody').addEventListener('change', e => {
    const id = Number(e.target.dataset.exp);
    if (!id) return;
    e.target.checked ? expSelected.add(id) : expSelected.delete(id);
    renderExpenseReview();
  });
  el('rule-list').addEventListener('click', async e => {
    const id = e.target.dataset.rule;
    if (!id || !confirm('Ištrinti šią taisyklę?')) return;
    await api(`/api/accounting/rules/${id}`, { method: 'DELETE' });
    await loadRules();
    await loadAccounting(true);
  });
}

/** Refreshed together with the dashboard. */
function refreshExpensePanels() {
  loadExpenseReview();
  loadRules().catch(() => {});
  loadMargins().catch(() => {});
}
