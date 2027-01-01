'use strict';

// Buhalterijos automatizavimas: statement import and the month's transactions.
(() => {
  const $ = id => document.getElementById(id);
  let overview = null;
  let month = null;

  const money = cents => (cents / 100).toLocaleString('lt-LT', { style: 'currency', currency: 'EUR' });
  const kpi = (label, value, note = '') => `<div class="bk-kpi"><span>${label}</span><strong>${value}</strong>${note ? `<small>${note}</small>` : ''}</div>`;

  function balanceNote() {
    const latest = overview.imports[0];
    if (!latest) return '';
    const lines = latest.checks.balances.map(b => {
      if (b.ok === null) return `<p class="gm-note">${esc(b.account)}: išraše nėra likučių, tad likučio patikrinti negalima.</p>`;
      return b.ok
        ? `<p class="gm-note">${esc(b.account)}: likučiai sutampa (${money(b.opening)} → ${money(b.closing)}).</p>`
        : `<p class="gm-note bad">${esc(b.account)}: likučiai nesutampa ${b.gaps} vietose. Gali trūkti operacijų.</p>`;
    });
    const skipped = latest.skipped.map(s => `<li>Eilutė ${s.row}: ${esc(s.reason)} — ${esc(s.text)}</li>`).join('');
    return `<p class="gm-card-sub">Paskutinis įkėlimas: ${esc(latest.filename)}, naujų ${latest.added} iš ${latest.row_count}.</p>${lines.join('')}
      ${skipped ? `<details class="gm-note"><summary>Neįtrauktos eilutės: ${latest.skipped.length}</summary><ul>${skipped}</ul></details>` : ''}`;
  }

  function render() {
    const picker = $('bk-month');
    const current = picker.value;
    if (!overview.months.length) {
      picker.innerHTML = '<option value="">Mėnesių dar nėra</option>';
      $('bk-content').innerHTML = '<p class="gm-empty gm-empty-page">Dar neįkeltas nė vienas išrašas.</p>';
      return;
    }
    picker.innerHTML = overview.months.map(m => `<option value="${m.month}">${m.month} (${m.count})</option>`).join('');
    picker.value = overview.months.some(m => m.month === current) ? current : overview.months[0].month;
    if (!month) return;
    const all = month.transactions;
    const inSum = all.filter(t => t.amount_cents > 0).reduce((a, t) => a + t.amount_cents, 0);
    const outSum = all.filter(t => t.amount_cents < 0).reduce((a, t) => a - t.amount_cents, 0);
    const found = all.filter(t => t.sheet_row).length;
    const shown = $('bk-open').checked ? all.filter(t => !t.sheet_row) : all;
    const status = t => {
      if (!month.sheet) return '<span class="gm-chip">Nepalyginta</span>';
      if (!t.sheet_row) return '<span class="gm-chip warn">Nerasta lentelėje</span>';
      return `<span class="gm-chip good">Lentelėje</span>${t.sheet_row.invoice ? '' : ' <span class="gm-chip">SF nepažymėta</span>'}`;
    };
    $('bk-content').innerHTML = `
      <div class="bk-kpis">
        ${kpi('Operacijos', all.length)}${kpi('Įplaukos', money(inSum))}${kpi('Išlaidos', money(outSum))}
        ${month.sheet ? kpi('Rasta lentelėje', `${found} iš ${all.length}`) + kpi('Tik lentelėje', month.sheet.unmatched.length, 'nėra išraše') : ''}
      </div>
      ${month.sheetError ? `<p class="gm-note bad">${esc(month.sheetError)}</p>` : ''}
      ${balanceNote()}
      <table class="gm-table">
        <thead><tr><th>Data</th><th>Kita šalis</th><th>Aprašymas</th><th>Suma</th><th>Lentelės kategorija</th><th>Būsena</th></tr></thead>
        <tbody>${shown.map(t => `<tr>
          <td data-label="Data">${t.booked_date}</td>
          <td data-label="Kita šalis">${esc(t.counterparty)}</td>
          <td data-label="Aprašymas">${esc([t.description, t.reference].filter(Boolean).join(' · '))}</td>
          <td data-label="Suma">${money(t.amount_cents)}${t.currency === 'EUR' ? '' : ` <span class="gm-chip warn">${esc(t.currency)}</span>`}</td>
          <td data-label="Kategorija">${t.sheet_row ? `${esc(t.sheet_row.type)}${t.sheet_row.note ? `<div class="gm-card-sub">${esc(t.sheet_row.note)}</div>` : ''}` : '—'}</td>
          <td data-label="Būsena"><div>${status(t)}</div></td>
        </tr>`).join('') || '<tr><td colspan="6">Operacijų nėra.</td></tr>'}</tbody>
      </table>
      ${month.sheet && month.sheet.unmatched.length ? `<h3>Lentelėje, bet ne banko išraše</h3><table class="gm-table">
        <thead><tr><th>Data</th><th>Lapas</th><th>Suma</th><th>Kategorija</th><th>Pastaba</th></tr></thead>
        <tbody>${month.sheet.unmatched.map(r => `<tr><td data-label="Data">${r.date}</td><td data-label="Lapas">${r.direction}</td><td data-label="Suma">${money(r.cents)}</td>
          <td data-label="Kategorija">${esc(r.type)}</td><td data-label="Pastaba">${esc(r.note)}</td></tr>`).join('')}</tbody></table>` : ''}`;
  }

  async function loadMonth() {
    const value = $('bk-month').value;
    if (!value) return;
    try {
      month = await api(`/api/bookkeeping/month/${value}`);
      render();
    } catch (err) { toast(err.message, 'error'); }
  }

  async function load() {
    try {
      overview = await api('/api/bookkeeping');
      month = null;
      render();
      await loadMonth();
    } catch (err) {
      $('bk-content').innerHTML = `<p class="gm-empty gm-empty-page">${esc(err.message)}</p>`;
    }
  }

  window.initBookkeeping = () => {
    $('bk-month').onchange = loadMonth;
    $('bk-open').onchange = render;
    $('bk-form').onsubmit = async e => {
      e.preventDefault();
      const button = e.target.querySelector('[type=submit]');
      button.disabled = true;
      try {
        // not through api(): the browser must set the multipart header itself
        const res = await fetch('/api/bookkeeping/import', { method: 'POST', body: new FormData(e.target) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Importuoti nepavyko');
        toast(`Įkelta: ${data.added} naujų, ${data.duplicates} jau buvo${data.skipped ? `, ${data.skipped} neįtraukta` : ''}`);
        e.target.reset();
        overview = data;
        $('bk-month').innerHTML = `<option value="${data.month}">${data.month}</option>`;
        month = null;
        render();
        await loadMonth();
      } catch (err) { toast(err.message, 'error'); }
      button.disabled = false;
    };
    load();
  };
})();
