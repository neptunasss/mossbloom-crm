'use strict';

// Buhalterijos automatizavimas: statement import and the month's transactions.
(() => {
  const $ = id => document.getElementById(id);
  let overview = null;
  let month = null;
  // unsent choices survive a reload, in this browser only
  const DRAFTS = 'bk-drafts';
  const drafts = () => { try { return JSON.parse(localStorage.getItem(DRAFTS)) || {}; } catch { return {}; } };
  function keep(row) {
    const all = drafts();
    all[row.dataset.tx] = { pick: row.querySelector('.bk-pick').checked, type: row.querySelector('.bk-type').value, note: row.querySelector('.bk-note').value };
    try { localStorage.setItem(DRAFTS, JSON.stringify(all)); } catch {}
  }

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
      ${proposal()}
      <h3>Visos operacijos</h3>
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
    count();
  }

  const options = (list, current) => '<option value="">Kategorija…</option>' + list.map(c => `<option${c === current ? ' selected' : ''}>${esc(c)}</option>`).join('');

  // what will be added to the spreadsheet, row by row, editable before approval
  function proposal() {
    const rows = month?.sheet ? month.transactions.filter(t => !t.sheet_row && t.currency === 'EUR') : [];
    if (!rows.length) return '';
    const saved = drafts();
    const draft = t => saved[t.id] || { pick: t.include, type: t.suggestion.type, note: t.suggestion.note };
    return `<h3>Įrašyti į lentelę</h3>
      <p class="gm-note">Pažymėtos eilutės bus pridėtos lapų apačioje. SF varnelė neliečiama. ${month.sheet.entered ? `Lentelėje šį mėnesį įrašyta iki ${month.sheet.entered}: ankstesnes operacijas pažymėkite tik įsitikinę, kad jų ten nėra.` : ''}</p>
      <table class="gm-table">
        <thead><tr><th>Įrašyti</th><th>Data</th><th>Lapas</th><th>Suma</th><th>Kita šalis</th><th>Kategorija</th><th>Pastaba</th></tr></thead>
        <tbody>${rows.map(t => `<tr data-tx="${t.id}">
          <td data-label="Įrašyti"><input type="checkbox" class="bk-pick" aria-label="Įrašyti"${draft(t).pick ? ' checked' : ''}></td>
          <td data-label="Data">${t.booked_date}</td>
          <td data-label="Lapas">${t.amount_cents > 0 ? 'PAJAMOS' : 'IŠLAIDOS'}</td>
          <td data-label="Suma">${money(Math.abs(t.amount_cents))}</td>
          <td data-label="Kita šalis">${esc(t.counterparty)}</td>
          <td data-label="Kategorija"><select class="gm-control bk-type" aria-label="Kategorija">${options(month.sheet.categories[t.amount_cents > 0 ? 'income' : 'expenses'], draft(t).type)}</select></td>
          <td data-label="Pastaba"><input class="gm-control bk-note" aria-label="Pastaba" value="${esc(draft(t).note)}"></td>
        </tr>`).join('')}</tbody>
      </table>
      <div class="gm-toolbar"><button type="button" class="gm-btn primary" id="bk-write">Įrašyti pažymėtas</button><span id="bk-count" class="gm-card-sub"></span></div>`;
  }

  const picked = () => [...$('bk-content').querySelectorAll('tr[data-tx]')].filter(r => r.querySelector('.bk-pick').checked)
    .map(r => ({ id: Number(r.dataset.tx), type: r.querySelector('.bk-type').value, note: r.querySelector('.bk-note').value }));

  function count() {
    if (!$('bk-count')) return;
    const rows = picked();
    const missing = rows.filter(r => !r.type).length;
    $('bk-count').textContent = `Pažymėta: ${rows.length}${missing ? `, be kategorijos: ${missing}` : ''}`;
    $('bk-write').disabled = !rows.length || missing > 0;
  }

  async function write(button) {
    const rows = picked();
    if (!confirm(`Įrašyti ${rows.length} eil. į buhalterijos lentelę?`)) return;
    button.disabled = true;
    try {
      const done = await api('/api/bookkeeping/sheet', { method: 'POST', body: JSON.stringify({ rows }) });
      localStorage.removeItem(DRAFTS);
      toast(`Įrašyta į lentelę: ${done.written}${done.already ? `, ${done.already} jau buvo` : ''}`);
      await loadMonth();
    } catch (err) { toast(err.message, 'error'); button.disabled = false; }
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
    $('bk-content').onchange = e => {
      // choosing a category means the row is wanted
      const row = e.target.closest('tr[data-tx]');
      if (!row) return;
      if (e.target.matches('.bk-type') && e.target.value) row.querySelector('.bk-pick').checked = true;
      keep(row);
      count();
    };
    $('bk-content').oninput = e => { if (e.target.matches('.bk-note')) keep(e.target.closest('tr')); };
    $('bk-content').onclick = e => { if (e.target.id === 'bk-write') write(e.target); };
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
