'use strict';

// B2B workspace: opportunities by sales stage, with payment and production shown beside it.
(() => {
  const PRODUCTION = { gauta: 'Gauta', laukia: 'Laukia gamybos', gaminama: 'Gaminama', paruosta: 'Paruošta', issista: 'Išsiųsta', pristatyta: 'Pristatyta', atsaukta: 'Atšaukta' };
  const PAYMENT = { none: 'Neapmokėta', deposit: 'Gautas avansas', paid: 'Apmokėta' };
  const QUOTE = { draft: 'Juodraštis', sent: 'Išsiųstas', accepted: 'Priimtas', rejected: 'Atmestas' };
  const LOST = ['Kaina per didelė', 'Netiko terminai', 'Pasirinko kitą tiekėją', 'Nebeatsako', 'Projektas atšauktas'];
  const CAN_PRODUCE = ['accepted', 'deposit', 'production', 'delivered', 'final_payment', 'done'];

  const state = { data: null, filter: 'open', search: '', open: null };
  let opener = null;

  const $ = id => document.getElementById(id);
  const money = (n, currency = 'EUR') => (n == null ? '—' : new Intl.NumberFormat('lt-LT', { style: 'currency', currency }).format(n));
  const option = (v, label, current) => `<option value="${esc(v)}"${String(v) === String(current) ? ' selected' : ''}>${esc(label)}</option>`;
  const icons = () => window.lucide && lucide.createIcons();
  const today = () => new Date().toLocaleDateString('sv-SE');
  const stageLabel = id => state.data.stages.find(s => s.id === id)?.label || id;
  const isOpen = d => !['done', 'lost'].includes(d.stage);
  const field = (name, label, value, extra = '', wide = false) => `<label class="gm-field${wide ? ' wide' : ''}"><span>${label}</span><input name="${name}" value="${esc(value ?? '')}" ${extra}></label>`;
  const area = (name, label, value) => `<label class="gm-field wide"><span>${label}</span><textarea name="${name}" rows="3">${esc(value || '')}</textarea></label>`;
  const num = 'type="number" min="0" step="0.01" inputmode="decimal"';

  async function load() {
    try {
      state.data = await api('/api/deals');
      render();
    } catch (err) {
      $('b2-content').innerHTML = `<p class="gm-empty gm-empty-page">Nepavyko įkelti: ${esc(err.message)} <button type="button" class="gm-btn" data-action="reload">Bandyti dar kartą</button></p>`;
    }
  }

  const FILTERS = {
    open: ['Visi aktyvūs', isOpen],
    follow: ['Reikia susisiekti šiandien ar vėluoja', d => isOpen(d) && d.follow_up && d.follow_up <= today()],
    awaiting: ['Laukia atsakymo į pasiūlymą', d => ['sent', 'followup'].includes(d.stage)],
    owing: ['Laukiama pinigų', d => ['accepted', 'deposit', 'production', 'delivered', 'final_payment'].includes(d.stage) && d.balance > 0],
    all: ['Visi', () => true],
  };
  const matches = d => (FILTERS[state.filter]?.[1] || (x => x.stage === state.filter))(d)
    && (!state.search || [d.customer_name, d.company, d.customer_email, d.description].join(' ').toLowerCase().includes(state.search));

  function cardHtml(d) {
    const late = isOpen(d) && d.follow_up && d.follow_up <= today();
    return `<article class="b2-card">
      <button type="button" class="b2-open" data-open="${d.id}">
        <strong>${esc(d.company || d.customer_name)}</strong>
        <span>${esc(d.description || '')}</span>
      </button>
      <div class="b2-money"><strong>${money(d.amount, d.currency || 'EUR')}</strong>${d.balance > 0 && d.payment !== 'none' ? `<span>liko ${money(d.balance, d.currency || 'EUR')}</span>` : ''}</div>
      <div class="gm-chips">
        <span class="gm-chip ${d.payment === 'paid' ? 'good' : d.payment === 'deposit' ? 'warn' : ''}">${PAYMENT[d.payment]}</span>
        ${d.production ? `<span class="gm-chip">Gamyba: ${PRODUCTION[d.production.stage] || d.production.stage}</span>` : ''}
        ${d.follow_up && isOpen(d) ? `<span class="gm-chip ${late ? 'bad' : ''}">Susisiekti ${fmtDate(d.follow_up)}</span>` : ''}
        ${d.stage === 'lost' && d.lost_reason ? `<span class="gm-chip">${esc(d.lost_reason)}</span>` : ''}
      </div>
      <select class="gm-stage" data-stage-of="${d.id}" aria-label="Etapas: ${esc(d.customer_name)}">${state.data.stages.map(s => option(s.id, s.label, d.stage)).join('')}</select>
    </article>`;
  }

  function render() {
    const { summary: s, stages, deals } = state.data;
    const tile = (filter, label, value, note) => `<button type="button" class="ap-stat b2-tile" data-filter="${filter}" aria-pressed="${state.filter === filter}"><span>${label}</span><strong>${value}</strong><small>${note}</small></button>`;
    const shown = deals.filter(matches);
    const groups = stages.map(stage => ({ ...stage, list: shown.filter(d => d.stage === stage.id) })).filter(g => g.list.length);
    const count = id => deals.filter(d => d.stage === id).length;
    const lost = Object.entries(s.lost).sort((a, b) => b[1] - a[1]);
    $('header-count').textContent = `${s.openCount} aktyvūs`;
    $('b2-filter').innerHTML = Object.entries(FILTERS).map(([v, [l]]) => option(v, l, state.filter)).join('')
      + `<optgroup label="Etapas">${stages.map(x => option(x.id, `${x.label} (${count(x.id)})`, state.filter)).join('')}</optgroup>`;
    $('b2-content').innerHTML = `
      <div class="ap-stats">
        ${tile('open', 'Aktyvių užklausų vertė', money(s.pipelineEUR), `${s.openCount} vnt., su PVM`)}
        <div class="ap-stat"><span>Numatomas indėlis</span><strong>${money(s.contributionEUR)}</strong><small>be PVM, atėmus savikainą${s.withoutCost ? ` · ${s.withoutCost} be savikainos` : ''}</small></div>
        ${tile('awaiting', 'Laukia atsakymo', s.awaitingAnswer, 'išsiųsti pasiūlymai')}
        ${tile('follow', 'Reikia susisiekti', s.followUpsDue, 'šiandien arba vėluoja')}
        ${tile('owing', 'Laukiama pinigų', money(s.outstandingEUR), 'priimti, neapmokėti')}
      </div>
      ${state.filter === 'lost' && lost.length ? `<p class="gm-note">Priežastys: ${lost.map(([r, n]) => `${esc(r)} – ${n}`).join(' · ')}</p>` : ''}
      ${groups.map(g => `<section class="b2-group"><h3>${g.label} <span class="gm-chip">${g.list.length}</span></h3><div class="b2-grid">${g.list.map(cardHtml).join('')}</div></section>`).join('')
        || `<p class="gm-empty gm-empty-page">${deals.length ? 'Pagal šį filtrą nieko nėra.' : 'Užklausų dar nėra. Sukurkite naują arba paverskite laišką B2B galimybe.'}</p>`}`;
    icons();
  }

  async function move(id, stage) {
    const body = { stage };
    if (stage === 'lost') {
      const reason = prompt(`Kodėl prarasta?\n(pvz.: ${LOST.join(', ')})`);
      if (!reason?.trim()) return render();
      body.lost_reason = reason.trim();
    }
    try {
      await api(`/api/deals/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
    } catch (err) {
      toast(err.message, 'error');
    }
    await load();
  }

  // ── detail panel ───────────────────────────────────────────────────────────
  async function openDeal(id) {
    try {
      const detail = id ? await api(`/api/deals/${id}`) : { deal: { stage: 'new', currency: 'EUR', vat_rate: 21 }, events: [], threads: [], quotes: [], tasks: [] };
      if ($('b2-drawer').hidden) opener = document.activeElement;
      state.open = detail;
      drawer();
      if (id) loadFiles(id);
    } catch (err) { toast(err.message, 'error'); }
  }

  function close() {
    $('b2-drawer').hidden = true;
    state.open = null;
    if (opener?.isConnected) opener.focus();
  }

  function drawer() {
    const { deal: d, events, threads, quotes, tasks } = state.open;
    const list = (items, none) => (items.length ? `<ul class="gm-files">${items.join('')}</ul>` : `<p class="gm-card-sub">${none}</p>`);
    $('b2-drawer').innerHTML = `
      <div class="gm-panel" role="dialog" aria-modal="true" aria-label="B2B užklausa">
        <header><div><span class="gm-card-sub">${d.id ? `B2B-D${d.id} · ${stageLabel(d.stage)}` : 'Nauja užklausa'}</span><h2>${esc(d.company || d.customer_name || 'Naujas klientas')}</h2></div>
          <button type="button" class="gm-move" data-action="close" aria-label="Uždaryti">${'<i data-lucide="x"></i>'}</button></header>
        <div class="gm-panel-body">
          <form id="b2-form" class="gm-grid">
            ${field('customer_name', 'Kontaktinis asmuo', d.customer_name, 'required')}
            ${field('company', 'Įmonė', d.company)}
            ${field('customer_email', 'El. paštas', d.customer_email, 'type="email"')}
            ${field('customer_phone', 'Telefonas', d.customer_phone)}
            ${field('description', 'Projektas', d.description, 'required', true)}
            <label class="gm-field"><span>Etapas</span><select name="stage">${state.data.stages.map(s => option(s.id, s.label, d.stage)).join('')}</select></label>
            ${field('follow_up', 'Kada susisiekti', d.follow_up, 'type="date"')}
            ${field('lost_reason', 'Praradimo priežastis (jei prarasta)', d.lost_reason, 'list="b2-lost"', true)}
            <datalist id="b2-lost">${LOST.map(r => `<option value="${r}">`).join('')}</datalist>
            ${field('dimensions', 'Matmenys', d.dimensions, '', true)}
            ${area('requirements', 'Projekto reikalavimai', d.requirements)}
            ${area('inquiry', 'Pradinė užklausa', d.inquiry)}
            ${field('amount', 'Suma su PVM', d.amount, num)}
            <label class="gm-field"><span>Valiuta</span><select name="currency">${['EUR', 'DKK', 'GBP'].map(c => option(c, c, d.currency || 'EUR')).join('')}</select></label>
            ${field('vat_rate', 'PVM tarifas, %', d.vat_rate, num)}
            ${field('expected_cost', 'Numatoma savikaina be PVM', d.expected_cost, num)}
            ${field('deposit_amount', 'Prašomas avansas', d.deposit_amount, num)}
            ${field('paid_amount', 'Gauta pinigų iš viso', d.paid_amount, num)}
            ${area('notes', 'Vidinės pastabos', d.notes)}
          </form>
          ${d.id ? `
          <p class="gm-note">Indėlis: ${money(d.contribution, d.currency)} · Liko gauti: ${money(d.balance, d.currency)} · ${PAYMENT[d.payment]}${d.production ? ` · Gamyba: ${PRODUCTION[d.production.stage] || d.production.stage}` : ''}</p>
          <h4>Pasiūlymai</h4>
          ${list(quotes.map(q => `<li><button type="button" class="gm-btn" data-quote="${q.id}">${esc(q.number)}${q.version > 1 ? ` v${q.version}` : ''}</button><span class="gm-chip">${QUOTE[q.status] || q.status}</span></li>`), 'Pasiūlymų dar nėra')}
          <button type="button" class="gm-btn" data-action="quote">Kurti pasiūlymą Kainodaroje</button>
          <h4>Laiškai</h4>
          ${list(threads.map(t => `<li><button type="button" class="gm-btn b2-thread" data-thread="${t.thread_id}">${esc(t.subject || '(be temos)')}</button><span class="gm-card-sub">${esc((t.date || '').slice(0, 10))}</span></li>`), 'Susijusių laiškų nerasta')}
          <h4>Failai ir vizualizacijos</h4>
          <ul class="gm-files" id="b2-files"><li class="gm-card-sub">Kraunama…</li></ul>
          <label class="gm-btn">Įkelti failą<input type="file" id="b2-upload" class="sr-only"></label>
          <h4>Užduotys</h4>
          ${list(tasks.map(t => `<li><span>${esc(t.title)}</span><span class="gm-card-sub">${t.status === 'pending' ? esc(t.due_date || '') : 'atlikta'}</span></li>`), 'Užduočių nėra')}
          <button type="button" class="gm-btn" data-action="task">Nauja užduotis</button>
          <h4>Istorija</h4>
          <div class="gm-toolbar"><input id="b2-note" class="gm-control ap-wide" placeholder="Pastaba apie pokalbį ar susitarimą" aria-label="Nauja pastaba"><button type="button" class="gm-btn" data-action="note">Pridėti</button></div>
          ${list(events.map(e => `<li><span class="gm-card-sub">${esc((e.created_at || '').slice(0, 16))}</span><span>${esc(e.body)}</span></li>`), 'Įrašų dar nėra')}` : ''}
        </div>
        <footer>
          ${d.id ? `<button type="button" class="gm-btn danger" data-action="delete">Ištrinti</button>` : ''}
          ${d.id && CAN_PRODUCE.includes(d.stage) && !d.production ? '<button type="button" class="gm-btn" data-action="produce">Perduoti į gamybą</button>' : ''}
          <button type="submit" form="b2-form" class="gm-btn primary">${d.id ? 'Išsaugoti' : 'Sukurti'}</button>
        </footer>
      </div>`;
    $('b2-drawer').hidden = false;
    icons();
  }

  async function loadFiles(id) {
    try {
      const { files } = await api(`/api/files?deal_id=${id}`);
      if (state.open?.deal.id !== id) return;
      $('b2-files').innerHTML = files.map(f => `<li><a href="/api/files/${f.id}" target="_blank" rel="noopener">${esc(f.original_name)}</a></li>`).join('') || '<li class="gm-card-sub">Failų nėra</li>';
    } catch {
      if ($('b2-files')) $('b2-files').innerHTML = '<li class="gm-card-sub">Failų įkelti nepavyko</li>';
    }
  }

  async function upload(input) {
    const file = input.files[0];
    if (!file) return;
    const form = new FormData();
    form.append('deal_id', state.open.deal.id);
    form.append('file', file);
    const res = await fetch('/api/files/upload', { method: 'POST', body: form }).catch(() => null);
    input.value = '';
    if (!res?.ok) return toast((await res?.json().catch(() => null))?.error || 'Nepavyko įkelti', 'error');
    loadFiles(state.open.deal.id);
  }

  async function save(form) {
    const id = state.open.deal.id;
    const body = Object.fromEntries(new FormData(form));
    try {
      const { deal } = await api(id ? `/api/deals/${id}` : '/api/deals', { method: id ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      toast('Išsaugota');
      await load();
      await openDeal(deal.id);
    } catch (err) { toast(err.message, 'error'); }
  }

  async function act(action) {
    const d = state.open.deal;
    try {
      if (action === 'close') close();
      else if (action === 'quote') { close(); window.kainQuoteFor(d); }
      else if (action === 'task') openTaskModal({ title: `Susisiekti: ${d.customer_name}`, deal_id: d.id, customer_email: d.customer_email || '', store_id: 'b2b' });
      else if (action === 'note') {
        const text = $('b2-note').value.trim();
        if (!text) return;
        await api(`/api/deals/${d.id}/note`, { method: 'POST', body: JSON.stringify({ text }) });
        await openDeal(d.id);
      } else if (action === 'produce') {
        await api(`/api/deals/${d.id}/production`, { method: 'POST' });
        toast('Perduota į gamybą');
        await load();
        await openDeal(d.id);
      } else if (action === 'delete') {
        if (!confirm(`Ištrinti „${d.customer_name}“ su failais ir istorija? Atkurti nebus galima.${d.stage === 'done' ? ' Ši suma taip pat dings iš pajamų.' : ''}`)) return;
        await api(`/api/deals/${d.id}`, { method: 'DELETE' });
        close();
        await load();
      }
    } catch (err) { toast(err.message, 'error'); }
  }

  window.initDeals = () => {
    // the drawer sits outside the page's scroll area
    document.body.append($('b2-drawer'));
    $('new-deal-btn').addEventListener('click', () => openDeal(null));
    $('b2-filter').addEventListener('change', e => { state.filter = e.target.value; render(); });
    $('b2-search').addEventListener('input', e => { state.search = e.target.value.trim().toLowerCase(); if (state.data) render(); });
    $('b2-content').addEventListener('click', e => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.open) openDeal(Number(t.dataset.open));
      else if (t.dataset.filter) { state.filter = state.filter === t.dataset.filter ? 'open' : t.dataset.filter; render(); }
      else if (t.dataset.action === 'reload') load();
    });
    $('b2-content').addEventListener('change', e => { if (e.target.dataset.stageOf) move(Number(e.target.dataset.stageOf), e.target.value); });
    const panel = $('b2-drawer');
    panel.addEventListener('click', e => {
      if (e.target === panel) return close();
      const t = e.target.closest('button');
      if (!t || t.type === 'submit') return;
      if (t.dataset.quote) { close(); window.kainOpenQuote(Number(t.dataset.quote)); }
      else if (t.dataset.thread) { close(); switchView('mail'); const thread = Number(t.dataset.thread); loadMailboxes().then(() => openThread(thread)); }
      else if (t.dataset.action) act(t.dataset.action);
    });
    panel.addEventListener('change', e => { if (e.target.id === 'b2-upload') upload(e.target); });
    panel.addEventListener('submit', e => { e.preventDefault(); save(e.target); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) close(); });
  };
  window.loadDeals = load;
  window.showDeals = filter => { state.filter = filter; };
  window.openDealModal = async id => { if (!state.data) await load(); openDeal(id); };
})();
