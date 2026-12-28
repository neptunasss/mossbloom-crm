'use strict';

// Gamyba: board, list and card drawer. Everything stays private to this file except initProduction.
(() => {
  const STAGES = [
    ['gauta', 'Gauta'], ['laukia', 'Laukia gamybos'], ['gaminama', 'Gaminama'],
    ['paruosta', 'Paruošta'], ['issista', 'Išsiųsta'], ['pristatyta', 'Pristatyta'],
  ];
  const STAGE_LABEL = { ...Object.fromEntries(STAGES), atsaukta: 'Atšaukta' };
  const MOSS = ['Kupstinės samanos', 'Plokščios samanos', 'Mišrios samanos'];
  const STORE_LABEL = { ...Object.fromEntries(window.STORE_LIST.map(s => [s.id, s.label])), b2b: 'B2B' };

  const state = { data: null, mode: 'board', scope: 'active', store: '', assignee: '', q: '', flag: '', period: 30, stage: 'gauta', open: null, drag: null };
  try { if (localStorage.getItem('gm-mode') === 'list') state.mode = 'list'; } catch {}

  const $ = id => document.getElementById(id);
  const lt = date => (date ? String(date).slice(0, 10) : '—');
  const icon = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
  const icons = () => window.lucide && lucide.createIcons();
  const photo = c => (/^https?:\/\//.test(c.product_image || '')
    ? `<img class="gm-thumb" src="${esc(c.product_image)}" alt="" loading="lazy">`
    : `<span class="gm-thumb gm-thumb-empty">${icon('leaf')}</span>`);
  const specs = c => [c.product_size, c.frame_color && `rėmas: ${c.frame_color}`, c.moss_type].filter(Boolean);
  const paid = c => (c.payment ? `<span class="gm-chip ${c.payment === 'Apmokėta' ? 'good' : 'warn'}">${esc(c.payment)}</span>` : '');

  function dueChip(c) {
    if (c.stage === 'pristatyta') return c.delivered_at ? `<span class="gm-chip">Pristatyta ${lt(c.delivered_at)}</span>` : '';
    if (!c.due_date) return '<span class="gm-chip">Be termino</span>';
    const days = Math.round((Date.parse(c.due_date) - Date.parse(state.data.today)) / 86400000);
    if (c.late) return `<span class="gm-chip bad">Vėluoja ${-days} d.</span>`;
    const soon = days >= 0 && days <= 3 && c.stage !== 'issista';
    return `<span class="gm-chip ${soon ? 'warn' : ''}">iki ${lt(c.due_date)}</span>`;
  }

  // ── filtering ──────────────────────────────────────────────────────────────
  function readyOrders(items) {
    const open = new Set(items.filter(c => ['gauta', 'laukia', 'gaminama'].includes(c.stage)).map(c => `${c.store_id}:${c.order_id || c.id}`));
    return c => c.stage === 'paruosta' && !open.has(`${c.store_id}:${c.order_id || c.id}`);
  }

  function visible() {
    const all = state.data.items;
    const q = state.q.toLowerCase();
    const flags = {
      waiting: c => c.stage === 'gauta' || c.stage === 'laukia',
      making: c => c.stage === 'gaminama',
      ready: c => c.stage === 'paruosta',
      late: c => c.late,
      to_send: readyOrders(all),
    };
    return all.filter(c => {
      const inScope = state.scope === 'archive' ? c.archived
        : state.scope === 'cancelled' ? c.stage === 'atsaukta'
          : !c.archived && c.stage !== 'atsaukta';
      return inScope
        && (!state.flag || flags[state.flag](c))
        && (!state.store || c.store_id === state.store)
        && (!state.assignee || c.assignee === state.assignee)
        && (!q || [c.product_name, c.order_number, c.customer_name, c.tracking].join(' ').toLowerCase().includes(q));
    });
  }

  // ── rendering ──────────────────────────────────────────────────────────────
  function renderSummary() {
    const s = state.data.summary;
    const tiles = [
      ['waiting', 'Laukia gamybos', s.waiting, 'inbox', ''],
      ['making', 'Gaminama', s.making, 'hammer', ''],
      ['ready', 'Paruošta', s.ready, 'package-check', 'good'],
      ['late', 'Vėluoja', s.late, 'alert-triangle', s.late ? 'bad' : ''],
      ['to_send', 'Reikia išsiųsti', s.to_send, 'truck', s.to_send ? 'warn' : ''],
    ];
    const periods = [[7, '7 d.'], [30, '30 d.'], [90, '90 d.'], [365, '12 mėn.']];
    $('gm-summary').innerHTML = tiles.map(([id, label, n, ic, tone]) => `
      <button type="button" class="gm-tile ${tone} ${state.flag === id ? 'on' : ''}" data-flag="${id}" aria-pressed="${state.flag === id}">
        <span class="gm-tile-label">${icon(ic)} ${label}</span>
        <strong>${n}</strong>
        <span class="gm-tile-sub">${id === 'to_send' ? 'užsakymai, paruošti visa apimtimi' : 'kortelės'}</span>
      </button>`).join('') + `
      <div class="gm-tile">
        <span class="gm-tile-label">${icon('flag')} Pristatyta per
          <select id="gm-period" aria-label="Laikotarpis">${periods.map(([v, l]) => `<option value="${v}"${v === state.period ? ' selected' : ''}>${l}</option>`).join('')}</select>
        </span>
        <strong>${s.delivered}</strong>
        <span class="gm-tile-sub">${s.delivered_undated ? `${s.delivered_undated} be įrašytos datos` : 'pagal pristatymo datą'}</span>
      </div>`;
  }

  function card(c) {
    const i = STAGES.findIndex(s => s[0] === c.stage);
    const move = (to, ic, verb) => (to ? `<button type="button" class="gm-move" data-move="${to[0]}" aria-label="${verb}: ${to[1]}" title="${verb}: ${to[1]}">${icon(ic)}</button>` : '');
    const done = c.checklist.filter(x => x.done).length;
    return `
      <article class="gm-card ${c.late ? 'late' : ''}" data-id="${c.id}" draggable="true">
        <button type="button" class="gm-card-main" data-open="${c.id}" aria-label="Atidaryti kortelę ${esc(c.order_number)} ${esc(c.product_name)}">
          <span class="gm-card-head">
            ${photo(c)}
            <span class="gm-card-text">
              <span class="gm-card-order">${esc(c.order_number || 'Be numerio')} · ${esc(STORE_LABEL[c.store_id] || c.store_id)}</span>
              ${c.customer_name ? `<span class="gm-card-sub">${esc(c.customer_name)}</span>` : ''}
            </span>
          </span>
          <span class="gm-card-name">${esc(c.product_name || 'Produktas')}</span>
        </button>
        ${specs(c).length ? `<div class="gm-card-specs">${specs(c).map(esc).join(' · ')}</div>` : ''}
        <div class="gm-chips">
          ${dueChip(c)}
          ${c.quantity > 1 ? `<span class="gm-chip strong">× ${c.quantity} vnt.</span>` : ''}
          ${c.payment && c.payment !== 'Apmokėta' ? paid(c) : ''}
          ${done ? `<span class="gm-chip">${icon('list-checks')} ${done}/${c.checklist.length}</span>` : ''}
          ${c.files ? `<span class="gm-chip">${icon('paperclip')} ${c.files}</span>` : ''}
          ${c.notes || c.requirements || c.customer_note ? `<span class="gm-chip" title="Yra pastabų">${icon('message-square')}</span>` : ''}
        </div>
        <div class="gm-card-foot">
          <span class="gm-card-who">${esc(c.assignee || 'Nepriskirta')}</span>
          ${move(i > 0 && STAGES[i - 1], 'chevron-left', 'Grąžinti')}
          ${move(i >= 0 && STAGES[i + 1], 'chevron-right', 'Perkelti')}
        </div>
      </article>`;
  }

  function renderBoard(items) {
    const counts = Object.fromEntries(STAGES.map(([id]) => [id, items.filter(c => c.stage === id).length]));
    $('gm-content').innerHTML = `
      <div class="gm-tabs" role="tablist" aria-label="Etapai">
        ${STAGES.map(([id, label]) => `<button type="button" role="tab" class="gm-tab" data-tab="${id}" aria-selected="${id === state.stage}">${label} <span>${counts[id]}</span></button>`).join('')}
      </div>
      <div class="gm-board">
        ${STAGES.map(([id, label]) => `
          <section class="gm-col ${id === state.stage ? 'current' : ''}" data-stage="${id}" aria-label="${label}">
            <header><h3>${label}</h3><span>${counts[id]}</span></header>
            <div class="gm-cards">${items.filter(c => c.stage === id).map(card).join('') || '<p class="gm-empty">Tuščia</p>'}</div>
          </section>`).join('')}
      </div>`;
  }

  function renderList(items) {
    if (!items.length) { $('gm-content').innerHTML = '<p class="gm-empty gm-empty-page">Pagal šiuos filtrus kortelių nėra.</p>'; return; }
    $('gm-content').innerHTML = `
      <table class="gm-table">
        <thead><tr><th>Darbas</th><th>Klientas</th><th>Matmenys ir apdaila</th><th>Kiekis</th><th>Terminas</th><th>Atsakingas</th><th>Apmokėjimas</th><th>Etapas</th></tr></thead>
        <tbody>${items.map(c => `
          <tr data-id="${c.id}">
            <td data-label="Darbas"><button type="button" class="gm-row-open" data-open="${c.id}">${photo(c)}<span><span class="gm-card-order">${esc(c.order_number || 'Be numerio')} · ${esc(STORE_LABEL[c.store_id] || c.store_id)}</span><span class="gm-card-name">${esc(c.product_name)}</span></span></button></td>
            <td data-label="Klientas">${esc(c.customer_name || '—')}</td>
            <td data-label="Matmenys">${specs(c).map(esc).join(' · ') || '—'}</td>
            <td data-label="Kiekis">${c.quantity}</td>
            <td data-label="Terminas">${dueChip(c)}</td>
            <td data-label="Atsakingas">${esc(c.assignee || '—')}</td>
            <td data-label="Apmokėjimas">${paid(c) || '—'}</td>
            <td data-label="Etapas"><select class="gm-stage" aria-label="Etapas">${Object.entries(STAGE_LABEL).map(([id, l]) => `<option value="${id}"${id === c.stage ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
          </tr>`).join('')}
        </tbody>
      </table>`;
  }

  function render() {
    renderSummary();
    const items = visible();
    // the board only makes sense for work in progress
    const list = state.mode === 'list' || state.scope !== 'active';
    if (list) renderList(items); else renderBoard(items);
    document.querySelectorAll('#view-production [data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
    fill('gm-assignee', state.data.assignees, 'Visi atsakingi', state.assignee);
    $('gm-archive-days').value = state.data.archive_days;
    icons();
  }

  function fill(id, values, all, selected) {
    $(id).innerHTML = `<option value="">${all}</option>` + values.map(v => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`).join('');
  }

  async function load() {
    try {
      state.data = await api(`/api/production?period=${state.period}`);
      render();
      if (state.pending) {
        const id = state.pending;
        state.pending = null;
        if (state.data.items.some(x => x.id === id)) openCard(id);
      }
    } catch {
      $('gm-content').innerHTML = '<p class="gm-empty gm-empty-page">Nepavyko įkelti gamybos. <button type="button" class="gm-btn" data-action="reload">Bandyti dar kartą</button></p>';
    }
  }

  async function save(id, body, message) {
    try {
      await api(`/api/production/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (message) toast(message);
      await load();
      return true;
    } catch (e) {
      toast(e.message || 'Nepavyko išsaugoti', 'error');
      return false;
    }
  }

  // ── drawer ─────────────────────────────────────────────────────────────────
  const field = (name, label, value, extra = '') => `<label class="gm-field"><span>${label}</span><input name="${name}" value="${esc(value ?? '')}" ${extra}></label>`;
  const area = (name, label, value) => `<label class="gm-field wide"><span>${label}</span><textarea name="${name}" rows="2">${esc(value ?? '')}</textarea></label>`;
  const select = (name, label, options, value) => `<label class="gm-field"><span>${label}</span><select name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const checkRow = item => `<li><input type="checkbox" ${item.done ? 'checked' : ''} aria-label="Atlikta"><input type="text" value="${esc(item.text)}" aria-label="Žingsnis"><button type="button" class="gm-move" data-action="del-check" aria-label="Pašalinti žingsnį">${icon('x')}</button></li>`;

  function drawer(c) {
    const isNew = !c.id;
    const ship = c.shipping;
    const moss = [['', 'Nenurodyta'], ...MOSS.map(m => [m, m])];
    if (c.moss_type && !MOSS.includes(c.moss_type)) moss.push([c.moss_type, c.moss_type]);
    $('gm-drawer').innerHTML = `
      <form class="gm-panel" role="dialog" aria-modal="true" aria-labelledby="gm-panel-title">
        <header>
          <div>
            <span class="gm-card-order">${isNew ? 'Individualus ar verslo užsakymas' : `${esc(c.order_number || 'Be numerio')} · ${esc(STORE_LABEL[c.store_id] || c.store_id)}`}</span>
            <h2 id="gm-panel-title">${isNew ? 'Naujas darbas' : esc(c.product_name)}</h2>
          </div>
          <button type="button" class="gm-move" data-action="close" aria-label="Uždaryti">${icon('x')}</button>
        </header>
        <div class="gm-panel-body">
          ${!isNew && /^https?:\/\//.test(c.product_image || '') ? `<img class="gm-photo" src="${esc(c.product_image)}" alt="${esc(c.product_name)}">` : ''}
          ${!isNew ? `<div class="gm-chips">${dueChip(c)}${paid(c)}</div>` : ''}
          ${c.customer_note ? `<p class="gm-note"><strong>Kliento pastaba:</strong> ${esc(c.customer_note)}</p>` : ''}
          ${c.options?.length ? `<p class="gm-note"><strong>Pasirinkimai:</strong> ${c.options.map(esc).join('; ')}</p>` : ''}
          <div class="gm-grid">
            ${field('product_name', 'Produktas', c.product_name, 'required')}
            ${select('stage', 'Etapas', Object.entries(STAGE_LABEL), c.stage || 'gauta')}
            ${field('customer_name', 'Klientas', c.customer_name)}
            ${isNew ? field('order_number', 'Numeris', '', 'placeholder="pvz. B2B-12"') : ''}
            ${field('product_size', 'Matmenys', c.product_size, 'placeholder="pvz. ø80 cm"')}
            ${field('frame_color', 'Rėmelio spalva', c.frame_color)}
            ${select('moss_type', 'Samanų tipas', moss, c.moss_type || '')}
            ${field('quantity', 'Kiekis', c.quantity || 1, 'type="number" min="1" max="999"')}
            ${field('due_date', 'Terminas', c.due_date, 'type="date"')}
            ${field('assignee', 'Atsakingas', c.assignee, 'list="gm-people"')}
            ${area('requirements', 'Individualūs reikalavimai', c.requirements)}
            ${area('materials', 'Medžiagos', c.materials)}
            ${area('notes', 'Pastabos', c.notes)}
          </div>
          <datalist id="gm-people">${state.data.assignees.map(a => `<option value="${esc(a)}">`).join('')}</datalist>

          <h4>Kontrolinis sąrašas</h4>
          <ul class="gm-check">${c.checklist.map(checkRow).join('')}</ul>
          <button type="button" class="gm-btn" data-action="add-check">${icon('plus')} Pridėti žingsnį</button>

          <h4>Pakavimas ir siuntimas</h4>
          ${ship ? `<p class="gm-note">${[ship.method, ship.recipient, ship.address, ship.phone].filter(Boolean).map(esc).join('<br>') || 'Siuntimo duomenų nėra'}</p>` : ''}
          <div class="gm-grid">
            ${area('packaging', 'Pakavimas', c.packaging)}
            ${field('carrier', 'Vežėjas', c.carrier)}
            ${field('tracking', 'Siuntos sekimo numeris', c.tracking)}
          </div>

          ${isNew ? '' : `
          <h4>Priedai</h4>
          <ul class="gm-files" id="gm-files"><li class="gm-card-sub">Kraunama…</li></ul>
          <label class="gm-btn">${icon('upload')} Įkelti nuotrauką ar PDF<input type="file" id="gm-upload" accept=".pdf,.jpg,.jpeg,.png,.webp" hidden></label>`}
        </div>
        <footer>
          ${!isNew && c.manual ? '<button type="button" class="gm-btn danger" data-action="delete">Ištrinti</button>' : ''}
          ${!isNew ? `<button type="button" class="gm-btn" data-action="print">${icon('printer')} Spausdinti lapą</button>` : ''}
          <button type="submit" class="gm-btn primary">${isNew ? 'Sukurti' : 'Išsaugoti'}</button>
        </footer>
      </form>`;
    $('gm-drawer').hidden = false;
    icons();
    $('gm-drawer').querySelector('[name="product_name"]').focus({ preventScroll: true });
    if (!isNew) loadFiles(c.id);
  }

  let opener = null;
  function openCard(id) {
    state.open = id ? state.data.items.find(c => c.id === id) : { checklist: ['Paruoštas rėmas ir pagrindas', 'Suklijuotos samanos', 'Patikrinta kokybė', 'Supakuota'].map(text => ({ text, done: false })) };
    if (!state.open) return;
    opener = document.activeElement;
    drawer(state.open);
  }
  function closeDrawer() {
    $('gm-drawer').hidden = true;
    state.open = null;
    if (opener?.isConnected) opener.focus();
  }

  async function loadFiles(id) {
    const list = $('gm-files');
    if (!list) return;
    try {
      const { files } = await api(`/api/files?production_id=${id}`);
      if (state.open?.id !== id) return;
      list.innerHTML = files.map(f => `<li><a href="/api/files/${f.id}" target="_blank" rel="noopener">${esc(f.original_name)}</a><button type="button" class="gm-move" data-action="del-file" data-file="${f.id}" aria-label="Pašalinti priedą ${esc(f.original_name)}">${icon('trash-2')}</button></li>`).join('')
        || '<li class="gm-card-sub">Priedų nėra</li>';
      icons();
    } catch {
      list.innerHTML = '<li class="gm-card-sub">Priedų įkelti nepavyko</li>';
    }
  }

  async function upload(input) {
    const file = input.files[0];
    if (!file) return;
    const form = new FormData();
    form.append('production_id', state.open.id);
    form.append('file', file);
    const res = await fetch('/api/files/upload', { method: 'POST', body: form }).catch(() => null);
    input.value = '';
    if (!res?.ok) return toast((await res?.json().catch(() => null))?.error || 'Nepavyko įkelti', 'error');
    loadFiles(state.open.id);
    load();
  }

  function formValues() {
    const form = $('gm-drawer').querySelector('form');
    const body = Object.fromEntries(new FormData(form));
    body.checklist = [...form.querySelectorAll('.gm-check li')].map(li => ({ done: li.querySelector('[type="checkbox"]').checked, text: li.querySelector('[type="text"]').value }));
    return body;
  }

  async function submit() {
    const c = state.open;
    const body = formValues();
    body.quantity = Number(body.quantity);
    if (c.id) {
      // only what was changed is stored, so values read from the shop order keep following it
      for (const key of Object.keys(body)) {
        if (key === 'checklist' ? JSON.stringify(body[key]) === JSON.stringify(c.checklist) : String(body[key]) === String(c[key] ?? '')) delete body[key];
      }
      if (!Object.keys(body).length) return closeDrawer();
      if (await save(c.id, body, 'Išsaugota')) closeDrawer();
      return;
    }
    try {
      body.store_id = 'b2b';
      await api('/api/production', { method: 'POST', body: JSON.stringify(body) });
      closeDrawer();
      toast('Darbas sukurtas');
      load();
    } catch (e) {
      toast(e.message || 'Nepavyko sukurti', 'error');
    }
  }

  // A worksheet for the bench: every line of the same order, without prices
  function print(c) {
    const lines = c.order_id ? state.data.items.filter(x => x.order_id === c.order_id && x.store_id === c.store_id) : [c];
    const row = (label, value) => (value ? `<dt>${label}</dt><dd>${esc(value)}</dd>` : '');
    $('gm-print').innerHTML = `
      <h1>Gamybos lapas · ${esc(c.order_number || 'be numerio')}</h1>
      <dl>${row('Parduotuvė', STORE_LABEL[c.store_id])}${row('Klientas', c.customer_name)}${row('Terminas', c.due_date)}${row('Siuntimas', c.shipping?.method)}${row('Gavėjas', c.shipping?.recipient)}${row('Adresas', c.shipping?.address)}${row('Telefonas', c.shipping?.phone)}${row('Kliento pastaba', c.customer_note)}</dl>
      ${lines.map(x => `
        <section>
          ${/^https?:\/\//.test(x.product_image || '') ? `<img src="${esc(x.product_image)}" alt="">` : ''}
          <h2>${esc(x.product_name)} — ${x.quantity} vnt.</h2>
          <dl>${row('Matmenys', x.product_size)}${row('Rėmelio spalva', x.frame_color)}${row('Samanos', x.moss_type)}${row('Pasirinkimai', x.options.join('; '))}${row('Reikalavimai', x.requirements)}${row('Medžiagos', x.materials)}${row('Pakavimas', x.packaging)}${row('Pastabos', x.notes)}${row('Atsakingas', x.assignee)}</dl>
          <ul>${x.checklist.map(i => `<li>${i.done ? '☑' : '☐'} ${esc(i.text)}</li>`).join('')}</ul>
        </section>`).join('')}`;
    const done = () => { document.body.classList.remove('gm-printing'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    document.body.classList.add('gm-printing');
    // give the photos a moment to arrive before the print dialog opens
    const images = [...$('gm-print').querySelectorAll('img')].map(img => img.decode().catch(() => {}));
    Promise.race([Promise.all(images), new Promise(r => setTimeout(r, 2000))]).then(() => window.print());
  }

  // ── events ─────────────────────────────────────────────────────────────────
  let bound = false;
  function bind() {
    bound = true;
    const root = $('view-production');
    // the drawer and worksheet sit outside the page's scroll area
    document.body.append($('gm-drawer'), $('gm-print'));

    root.addEventListener('click', e => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.flag) { state.flag = state.flag === t.dataset.flag ? '' : t.dataset.flag; state.scope = 'active'; $('gm-scope').value = 'active'; render(); }
      else if (t.dataset.mode) { state.mode = t.dataset.mode; try { localStorage.setItem('gm-mode', state.mode); } catch {} render(); }
      else if (t.dataset.tab) { state.stage = t.dataset.tab; render(); }
      else if (t.dataset.open) openCard(Number(t.dataset.open));
      else if (t.dataset.move) save(Number(t.closest('[data-id]').dataset.id), { stage: t.dataset.move }, `Perkelta: ${STAGE_LABEL[t.dataset.move]}`);
      else if (t.dataset.action === 'new') openCard(null);
      else if (t.dataset.action === 'reload') load();
    });
    root.addEventListener('change', e => {
      const t = e.target;
      if (t.id === 'gm-period') { state.period = Number(t.value); load(); }
      else if (t.id === 'gm-scope') { state.scope = t.value; state.flag = ''; render(); }
      else if (t.id === 'gm-store') { state.store = t.value; render(); }
      else if (t.id === 'gm-assignee') { state.assignee = t.value; render(); }
      else if (t.classList.contains('gm-stage')) save(Number(t.closest('[data-id]').dataset.id), { stage: t.value }, `Perkelta: ${STAGE_LABEL[t.value]}`);
      else if (t.id === 'gm-archive-days') {
        api('/api/production/prefs', { method: 'PUT', body: JSON.stringify({ archive_days: Number(t.value) }) })
          .then(() => { toast('Išsaugota'); load(); })
          .catch(err => { toast(err.message, 'error'); render(); });
      }
    });
    $('gm-search').addEventListener('input', e => { state.q = e.target.value.trim(); if (state.data) render(); });

    root.addEventListener('dragstart', e => {
      const el = e.target.closest('.gm-card');
      if (!el) return;
      state.drag = Number(el.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', el.dataset.id);
      el.classList.add('dragging');
    });
    root.addEventListener('dragend', e => { e.target.closest('.gm-card')?.classList.remove('dragging'); state.drag = null; root.querySelectorAll('.gm-col.over').forEach(c => c.classList.remove('over')); });
    root.addEventListener('dragover', e => {
      const col = e.target.closest('.gm-col');
      if (!col || !state.drag) return;
      e.preventDefault();
      root.querySelectorAll('.gm-col.over').forEach(c => c !== col && c.classList.remove('over'));
      col.classList.add('over');
    });
    root.addEventListener('drop', e => {
      const col = e.target.closest('.gm-col');
      const card = state.data.items.find(c => c.id === state.drag);
      if (!col || !card) return;
      e.preventDefault();
      col.classList.remove('over');
      if (card.stage !== col.dataset.stage) save(card.id, { stage: col.dataset.stage }, `Perkelta: ${STAGE_LABEL[col.dataset.stage]}`);
    });

    const panel = $('gm-drawer');
    panel.addEventListener('submit', e => { e.preventDefault(); submit(); });
    panel.addEventListener('change', e => { if (e.target.id === 'gm-upload') upload(e.target); });
    panel.addEventListener('click', async e => {
      if (e.target === panel) return closeDrawer();
      const t = e.target.closest('[data-action]');
      if (!t) return;
      const action = t.dataset.action;
      if (action === 'close') closeDrawer();
      else if (action === 'add-check') { panel.querySelector('.gm-check').insertAdjacentHTML('beforeend', checkRow({ text: '' })); icons(); panel.querySelector('.gm-check li:last-child [type="text"]').focus(); }
      else if (action === 'del-check') t.closest('li').remove();
      else if (action === 'print') print({ ...state.open, ...formValues() });
      else if (action === 'del-file' && confirm('Ištrinti šį priedą? Atkurti nepavyks.')) {
        await api(`/api/files/${t.dataset.file}`, { method: 'DELETE' }).catch(() => toast('Nepavyko ištrinti', 'error'));
        loadFiles(state.open.id);
        load();
      } else if (action === 'delete' && confirm('Ištrinti šią ranka sukurtą kortelę? Atkurti nepavyks.')) {
        try {
          await api(`/api/production/${state.open.id}`, { method: 'DELETE' });
          closeDrawer();
          load();
        } catch (err) { toast(err.message, 'error'); }
      }
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) closeDrawer(); });
  }

  window.showProduction = flag => { state.flag = flag; state.scope = 'active'; };
  window.openProductionCard = id => { state.pending = id; };
  window.initProduction = () => {
    if (!bound) bind();
    load();
  };
})();
