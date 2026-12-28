'use strict';

// Clients: segmented list, one profile panel used everywhere, and reviewed merging.
(() => {
  const COUNTRIES = { LT: 'Lietuva', LV: 'Latvija', EE: 'Estija', DK: 'Danija', DE: 'Vokietija', NL: 'Nyderlandai', FR: 'Prancūzija', SE: 'Švedija',
    NO: 'Norvegija', FI: 'Suomija', PL: 'Lenkija', BE: 'Belgija', GB: 'Didžioji Britanija', US: 'JAV' };
  const QUOTE = { draft: 'Juodraštis', sent: 'Išsiųstas', accepted: 'Priimtas', rejected: 'Atmestas' };
  const state = { data: null, profile: null, mode: 'list', shown: 100, editing: null };
  let opener = null;
  let timer;

  const $ = id => document.getElementById(id);
  const eur = n => new Intl.NumberFormat('lt-LT', { style: 'currency', currency: 'EUR' }).format(n || 0);
  const amount = (n, currency) => new Intl.NumberFormat('lt-LT', { style: 'currency', currency: currency || 'EUR' }).format(Number(n) || 0);
  const country = c => (c ? COUNTRIES[c] || c : '—');
  const day = v => (v ? fmtDate(v) : '—');
  const icons = () => window.lucide && lucide.createIcons();
  const list = (items, none) => (items.length ? `<ul class="gm-files">${items.join('')}</ul>` : `<p class="gm-card-sub">${none}</p>`);

  async function load() {
    const p = new URLSearchParams({ type: $('cl-type').value, segment: $('cl-segment').value, country: $('cl-country').value, search: $('cl-search').value.trim() });
    try {
      state.data = await api(`/api/clients?${p}`);
      state.mode = 'list';
      state.shown = 100;
      const current = $('cl-country').value;
      $('cl-country').innerHTML = '<option value="">Visos šalys</option>' + state.data.countries.map(c => `<option value="${esc(c)}"${c === current ? ' selected' : ''}>${esc(country(c))}</option>`).join('');
      render();
    } catch (err) {
      $('cl-content').innerHTML = `<p class="gm-empty gm-empty-page">Nepavyko įkelti: ${esc(err.message)}</p>`;
    }
  }

  function render() {
    const { clients, stats } = state.data;
    if (!clients.length) {
      $('cl-content').innerHTML = '<p class="gm-empty gm-empty-page">Pagal šiuos filtrus klientų nėra.</p>';
      return;
    }
    $('cl-content').innerHTML = `
      <p class="gm-note">Rodoma ${Math.min(state.shown, clients.length)} iš ${clients.length} · iš viso ${stats.total} (B2B ${stats.b2b}, B2C ${stats.b2c})</p>
      <table class="gm-table">
        <thead><tr><th>Klientas</th><th>El. paštas</th><th>Šalis</th><th>Užsakymai</th><th>Išleista</th><th>Neapmokėta</th><th>Paskutinis</th></tr></thead>
        <tbody>${clients.slice(0, state.shown).map(c => `<tr>
          <td data-label="Klientas"><div><button type="button" class="cl-name" data-client="${c.id}">${esc(c.name || c.email || '—')}</button> <span class="gm-chip">${c.type === 'b2b' ? 'B2B' : 'B2C'}</span>${c.company ? `<div class="gm-card-sub">${esc(c.company)}</div>` : ''}</div></td>
          <td data-label="El. paštas"><div>${esc(c.email || '—')}</div></td>
          <td data-label="Šalis"><div>${esc(country(c.country))}</div></td>
          <td data-label="Užsakymai"><div>${c.order_count}</div></td>
          <td data-label="Išleista"><div>${c.total_spent ? eur(c.total_spent) : '—'}</div></td>
          <td data-label="Neapmokėta"><div>${c.outstanding ? `<span class="gm-chip warn">${eur(c.outstanding)}</span>` : '—'}</div></td>
          <td data-label="Paskutinis"><div>${day(c.last_order)}</div></td>
        </tr>`).join('')}</tbody>
      </table>
      ${clients.length > state.shown ? '<button type="button" class="gm-btn" data-action="more">Rodyti daugiau</button>' : ''}`;
  }

  // ── duplicates ───────────────────────────────────────────────────────────
  async function duplicates() {
    try {
      const { pairs } = await api('/api/clients/duplicates');
      state.mode = 'duplicates';
      const side = (c, other) => `<div class="cl-side"><strong>${esc(c.name || '—')}</strong>
        ${[c.company, c.email, c.phone, country(c.country)].filter(v => v && v !== '—').map(v => `<span>${esc(v)}</span>`).join('')}
        <button type="button" class="gm-btn" data-keep="${c.id}" data-remove="${other.id}">Palikti šį</button></div>`;
      $('cl-content').innerHTML = `
        <div class="gm-toolbar"><button type="button" class="gm-btn" data-action="list">Grįžti į sąrašą</button></div>
        ${pairs.length ? `<p class="gm-note">Galimų dublikatų: ${pairs.length}. Sujungus užsakymai ir laiškai lieka prie palikto kliento, o pašalinto įrašo kopija išsaugoma.</p>
          ${pairs.slice(0, 50).map(p => `<article class="cl-pair"><span class="gm-chip warn">${esc(p.reason)}</span><div class="cl-sides">${side(p.a, p.b)}${side(p.b, p.a)}</div>
            <button type="button" class="gm-btn" data-distinct="${p.a.id}" data-other="${p.b.id}">Tai skirtingi klientai</button></article>`).join('')}`
          : '<p class="gm-empty gm-empty-page">Galimų dublikatų nerasta.</p>'}`;
    } catch (err) { toast(err.message, 'error'); }
  }

  // ── profile ──────────────────────────────────────────────────────────────
  async function openProfile(query) {
    const drawer = $('cl-drawer');
    if (drawer.hidden) opener = document.activeElement;
    try {
      state.profile = await api(`/api/clients/profile?${new URLSearchParams(query)}`);
    } catch (err) { return toast(err.message, 'error'); }
    const { client: c, orders, b2bOrders, deals, quotes, threads, tasks } = state.profile;
    const stores = Object.fromEntries(window.STORE_LIST.map(s => [s.id, s.name]));
    const contact = [['Įmonė', c.company], ['El. paštas', c.email], ['Kiti el. paštai', c.alt_emails], ['Telefonas', c.phone], ['Šalis', c.country && country(c.country)],
      ['Adresas', c.address], ['Įmonės kodas', c.company_code], ['PVM kodas', c.vat_code]].filter(([, v]) => v);
    drawer.innerHTML = `
      <div class="gm-panel" role="dialog" aria-modal="true" aria-label="Kliento kortelė">
        <header><div><span class="gm-card-sub">${c.id ? (c.type === 'b2b' ? 'B2B klientas' : 'B2C klientas') : 'Dar neįtrauktas į klientus'}</span><h2>${esc(c.name || c.email)}</h2></div>
          <button type="button" class="gm-move" data-action="close" aria-label="Uždaryti"><i data-lucide="x"></i></button></header>
        <div class="gm-panel-body">
          <div class="cl-totals">
            <div><span>Užsakymai</span><strong>${c.order_count}</strong></div>
            <div><span>Išleista</span><strong>${eur(c.total_spent)}</strong></div>
            <div><span>Neapmokėta</span><strong>${eur(c.outstanding)}</strong></div>
          </div>
          <dl class="cl-contact">${contact.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
          ${c.id ? `<h4>Vidinės pastabos</h4>
            <textarea id="cl-notes-field" class="gm-control cl-notes" rows="3" aria-label="Vidinės pastabos">${esc(c.notes || '')}</textarea>
            <button type="button" class="gm-btn" data-action="notes">Išsaugoti pastabas</button>` : ''}
          <h4>Parduotuvių užsakymai</h4>
          ${list(orders.map(o => `<li><span>${esc(stores[o.store_id] || o.store_id)} #${esc(o.order_id)}</span><span class="gm-card-sub">${day(o.date_created)}</span><span class="gm-chip">${esc(statusLabel(o.status))}</span><span>${amount(o.total, o.currency)}</span></li>`), 'Užsakymų nėra')}
          ${b2bOrders.length ? `<h4>B2B mokėjimai</h4>${list(b2bOrders.map(o => `<li><span>${esc(o.description || 'B2B')}</span><span class="gm-card-sub">${day(o.order_date)}</span><span class="gm-chip ${o.status === 'paid' ? 'good' : 'warn'}">${o.status === 'paid' ? 'Apmokėta' : 'Neapmokėta'}</span><span>${amount(o.amount, o.currency)}</span></li>`), '')}` : ''}
          <h4>B2B projektai</h4>
          ${list(deals.map(d => `<li><button type="button" class="gm-btn cl-link" data-deal="${d.id}">${esc(d.description || `B2B-D${d.id}`)}</button><span>${amount(d.amount, d.currency)}</span></li>`), 'Projektų nėra')}
          <h4>Pasiūlymai</h4>
          ${list(quotes.map(q => `<li><button type="button" class="gm-btn cl-link" data-quote="${q.id}">${esc(q.number)}</button><span class="gm-chip">${QUOTE[q.status] || q.status}</span></li>`), 'Pasiūlymų nėra')}
          <h4>Laiškai</h4>
          ${list(threads.map(t => `<li><button type="button" class="gm-btn cl-link" data-thread="${t.thread_id}">${esc(t.subject || '(be temos)')}</button><span class="gm-card-sub">${day(t.date)}</span></li>`), 'Laiškų nerasta')}
          <h4>Užduotys</h4>
          ${list(tasks.map(t => `<li><span>${esc(t.title)}</span><span class="gm-card-sub">${t.status === 'pending' ? esc(t.due_date || 'be termino') : 'atlikta'}</span></li>`), 'Užduočių nėra')}
          <button type="button" class="gm-btn" data-action="task">Nauja užduotis</button>
        </div>
        <footer>
          ${c.id ? `<button type="button" class="gm-btn danger" data-action="delete">Ištrinti</button>
            <button type="button" class="gm-btn" data-action="invoice">Sukurti sąskaitą</button>
            <button type="button" class="gm-btn primary" data-action="edit">Redaguoti</button>`
            : '<button type="button" class="gm-btn primary" data-action="add">Įtraukti į klientus</button>'}
        </footer>
      </div>`;
    drawer.hidden = false;
    icons();
  }

  function close() {
    $('cl-drawer').hidden = true;
    if (opener?.isConnected) opener.focus();
  }

  const FIELDS = { type: 'cli-type', name: 'cli-name', company: 'cli-company', email: 'cli-email', phone: 'cli-phone', country: 'cli-country',
    company_code: 'cli-code', vat_code: 'cli-vat', address: 'cli-addr', notes: 'cli-notes' };

  function form(client, id) {
    state.editing = id;
    $('cli-modal-title').textContent = id ? 'Redaguoti klientą' : 'Naujas klientas';
    for (const [key, el] of Object.entries(FIELDS)) $(el).value = client[key] || (key === 'type' ? 'b2c' : '');
    $('cli-modal').hidden = false;
  }

  async function reload() {
    if (!$('view-clients').hidden && state.mode === 'list') await load();
  }

  async function act(action) {
    const c = state.profile?.client;
    try {
      if (action === 'more') { state.shown += 100; render(); }
      else if (action === 'list') load();
      else if (action === 'close') close();
      else if (action === 'edit') { close(); form(c, c.id); }
      else if (action === 'add') { close(); form(c, null); }
      else if (action === 'task') openTaskModal({ title: `Susisiekti: ${c.name || c.email}`, customer_email: c.email || '' });
      else if (action === 'notes') {
        await api(`/api/clients/${c.id}`, { method: 'PATCH', body: JSON.stringify({ ...c, notes: $('cl-notes-field').value }) });
        toast('Pastabos išsaugotos');
        await openProfile({ id: c.id });
      } else if (action === 'invoice') {
        close();
        switchView('invoices');
        openCreateInvoice({ buyer_name: c.company || c.name || '', buyer_code: c.company_code || '', buyer_vat: c.vat_code || '', buyer_addr: c.address || '' });
      } else if (action === 'delete') {
        if (!confirm(`Ištrinti klientą „${c.name || c.email}“? Užsakymai liks.`)) return;
        await api(`/api/clients/${c.id}`, { method: 'DELETE' });
        close();
        await reload();
      }
    } catch (err) { toast(err.message, 'error'); }
  }

  async function onClick(e) {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    try {
      if (d.client) openProfile({ id: d.client });
      else if (d.deal) { close(); switchView('deals'); window.openDealModal(Number(d.deal)); }
      else if (d.quote) { close(); window.kainOpenQuote(Number(d.quote)); }
      else if (d.thread) { close(); switchView('mail'); await loadMailboxes(); openThread(Number(d.thread)); }
      else if (d.keep) {
        if (!confirm('Sujungti du klientus į vieną? Antrasis įrašas bus pašalintas iš sąrašo (jo kopija išsaugoma).')) return;
        await api('/api/clients/merge', { method: 'POST', body: JSON.stringify({ keep: Number(d.keep), remove: Number(d.remove) }) });
        toast('Sujungta');
        await duplicates();
      } else if (d.distinct) {
        await api('/api/clients/not-duplicates', { method: 'POST', body: JSON.stringify({ a: Number(d.distinct), b: Number(d.other) }) });
        await duplicates();
      } else if (d.action) await act(d.action);
    } catch (err) { toast(err.message, 'error'); }
  }

  function setup() {
    const drawer = $('cl-drawer');
    if (drawer.parentElement === document.body) return;
    // the profile also opens from orders and mail, so it lives outside this page
    document.body.append(drawer);
    drawer.addEventListener('click', e => (e.target === drawer ? close() : onClick(e)));
    $('cl-content').addEventListener('click', onClick);
    $('cl-duplicates').addEventListener('click', duplicates);
    for (const id of ['cl-type', 'cl-segment', 'cl-country']) $(id).addEventListener('change', load);
    $('cl-search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 300); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !drawer.hidden && $('cli-modal').hidden) close(); });
  }

  window.initClients = () => { setup(); load(); };
  window.openCustomerPanel = email => { setup(); openProfile({ email }); };
  window.openCreateClient = () => form({}, null);
  window.closeCreateClient = () => { $('cli-modal').hidden = true; state.editing = null; };
  window.saveClient = async () => {
    const data = Object.fromEntries(Object.entries(FIELDS).map(([key, el]) => [key, $(el).value.trim()]));
    if (!data.name) return toast('Įveskite vardą', 'error');
    data.email ||= null;
    const id = state.editing;
    try {
      const res = await api(id ? `/api/clients/${id}` : '/api/clients', { method: id ? 'PATCH' : 'POST', body: JSON.stringify(data) });
      toast('Klientas išsaugotas');
      window.closeCreateClient();
      await reload();
      openProfile({ id: id || res.id });
    } catch (err) { toast(err.message, 'error'); }
  };
})();
