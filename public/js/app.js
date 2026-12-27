'use strict';

const STORES = {
  ...Object.fromEntries(window.STORE_LIST.map(s => [s.id, { color: s.color, name: s.name, label: s.label }])),
  b2b: { color: '#7c3aed', name: 'B2B', label: 'B2B' },
};

const STATUS_LABEL = { pending: 'Laukia', processing: 'Vykdomas', 'on-hold': 'Sulaikytas', completed: 'Įvykdytas', cancelled: 'Atšauktas', refunded: 'Grąžintas', failed: 'Nepavykęs', paid: 'Apmokėtas' };
const statusLabel = s => STATUS_LABEL[s] || s;

const STATUS_STYLE = {
  completed:  { bg: 'rgba(181, 231, 132,.15)', text: '#B5E784' },
  processing: { bg: 'rgba(43,179,204,.18)', text: '#7fd8ea' },
  pending:    { bg: 'rgba(224,160,48,.18)', text: '#ffcf6e' },
  'on-hold':  { bg: 'rgba(224,160,48,.18)', text: '#ffcf6e' },
  cancelled:  { bg: 'rgba(242,118,111,.18)', text: '#ff9d97' },
  refunded:   { bg: 'rgba(154,129,240,.2)', text: '#c3b3ff' },
  failed:     { bg: 'rgba(242,118,111,.18)', text: '#ff9d97' },
};

const PROD_STATUS = {
  started: { bg: 'rgba(224,160,48,.18)', text: '#ffcf6e', icon: '▶' },
  ready:   { bg: 'rgba(181, 231, 132,.15)', text: '#B5E784', icon: '✓' },
};

const state = {
  filters: { store: 'all', status: 'all', search: '' },
  syncing: false,
  currentView: 'orders',
};

// ── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  await checkAuth();
  await Promise.all([loadSyncStatus()]);
  setupListeners();
  await initShell();
  initDeals();
  initAccounting();
  initHome();
  loadMailboxes();
  openStartView();
});

async function checkAuth() {
  try {
    const data = await api('/api/auth/status');
    if (!data.authenticated) return redirect('/login.html');
    document.getElementById('user-name').textContent = data.username;
    document.getElementById('user-avatar').textContent = data.username.charAt(0).toUpperCase();
    document.getElementById('weak-password').hidden = !data.weakPassword;
  } catch {
    redirect('/login.html');
  }
}

// A Telegram link (/?mail=<thread>) survives the trip through the login page
function openStartView() {
  const query = new URLSearchParams(location.search);
  const id = Number(query.get('mail') || sessionStorage.getItem('pendingMail'));
  sessionStorage.removeItem('pendingMail');
  const view = query.get('view');
  if (!id && view && document.getElementById(`view-${view}`)) {
    history.replaceState(null, '', '/');
    state.filters.search = query.get('search') || '';
    return switchView(view);
  }
  if (!id) return switchView('home');
  history.replaceState(null, '', '/');
  switchView('mail');
  loadMailboxes().then(() => openThread(id));
}

function setupPasswordDialog() {
  const dialog = document.getElementById('password-dialog');
  const form = dialog.querySelector('form');
  document.querySelectorAll('[data-change-password]').forEach(b => b.addEventListener('click', () => { form.reset(); dialog.showModal(); }));
  form.addEventListener('submit', async e => {
    if (e.submitter?.value === 'cancel') return;
    e.preventDefault();
    const { current, next, repeat } = Object.fromEntries(new FormData(form));
    if (next !== repeat) return toast('Nauji slaptažodžiai nesutampa', 'error');
    try {
      await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ current, next }) });
      dialog.close();
      document.getElementById('weak-password').hidden = true;
      toast('Slaptažodis pakeistas. Kiti prisijungimai atjungti.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ── View switching ─────────────────────────────────────────────────────────────

function switchView(view) {
  state.currentView = view;

  document.querySelectorAll('.view').forEach(v => v.hidden = true);
  document.getElementById(`view-${view}`).hidden = false;

  document.querySelectorAll('.nav-item[data-view]').forEach(n => n.classList.remove('active'));
  document.querySelector(`.nav-item[data-view="${view}"]`)?.classList.add('active');

  const titles    = { home: 'Apžvalga', orders: 'Užsakymai', deals: 'Sandoriai', accounting: 'Apskaita', products: 'Produktai', calculator: 'Kainodara', production: 'Gamyba', invoices: 'Sąskaitos', clients: 'Klientai', 'inv-create': 'Nauja sąskaita', todos: 'Užduotys',
    mail: 'Laiškai', notifications: 'Pranešimai',
    'or-dashboard': 'Outreach', 'or-campaigns': 'Kampanijos', 'or-leads': 'Potencialūs klientai', 'or-inbox': 'Outreach atsakymai', 'or-mailboxes': 'Pašto dėžutės', 'or-warmup': 'Warmup', 'or-suppressions': 'Blokavimai' };
  const subtitles = { orders: '', deals: '', accounting: '', products: '', calculator: '', production: '', invoices: '', clients: '', 'inv-create': '', todos: '' };
  document.getElementById('page-title').textContent = titles[view] || view;
  document.getElementById('page-subtitle').textContent = subtitles[view] || '';
  document.body.classList.toggle('acct-mode', view === 'accounting');
  // the badge belongs to whichever view fills it next
  document.getElementById('header-count').textContent = '';
  document.body.classList.toggle('home-mode', view === 'home');
  document.querySelectorAll('.mb-home-only').forEach(el => { el.hidden = view !== 'home' || (el.id === 'mb-range' && mbPrefs.period !== 'custom'); });
  document.getElementById('mb-drawer').hidden = true;

  document.getElementById('sync-btn').hidden     = view !== 'orders';
  document.getElementById('new-b2b-btn').hidden  = view !== 'orders';
  document.getElementById('new-deal-btn').hidden = view !== 'deals';
  document.getElementById('header-count').hidden = ['home','calculator','production','invoices','clients','inv-create','todos','mail','notifications'].includes(view) || view.startsWith('or-');

  updateToolbarDate();

  if (view === 'home')       loadHome();
  if (view === 'orders')     loadOrders();
  if (view === 'deals')      loadDeals();
  if (view === 'accounting') loadAccounting();
  if (view === 'calculator') initCalculator();
  if (view === 'production') initProduction();
  if (view === 'products')   initProducts();
  if (view === 'invoices')   initInvoices();
  if (view === 'clients')    initClients();
  if (view === 'todos')      initTodos();
  if (view === 'mail')       initMail();
  if (view === 'notifications') initNotifications();
  if (typeof orOnView === 'function') orOnView(view); // starts/stops outreach auto-refresh

  // Close sidebar on mobile after nav click
  document.querySelector('.sidebar').classList.remove('open');
  document.getElementById('sidebar-overlay').classList.remove('visible');
}

// ── Orders ────────────────────────────────────────────────────────────────────

let orderRows = [];

async function loadOrders({ more = false } = {}) {
  setLoading('orders', true);
  try {
    const p = new URLSearchParams({ limit: 100, offset: more ? orderRows.length : 0 });
    if (state.filters.store !== 'all')  p.set('store',  state.filters.store);
    if (state.filters.status !== 'all') p.set('status', state.filters.status);
    if (state.filters.search)           p.set('search', state.filters.search);

    const { orders, total } = await api(`/api/orders?${p}`);
    orderRows = more ? orderRows.concat(orders) : orders;
    renderOrders(orderRows);
    const next = document.getElementById('orders-more');
    next.hidden = orderRows.length >= total;
    next.textContent = `Rodyti daugiau (${orderRows.length} iš ${total})`;
    document.getElementById('header-count').textContent = `${total} užs.`;
  } catch (err) {
    toast('Nepavyko įkelti užsakymų: ' + err.message, 'error');
  } finally {
    setLoading('orders', false);
  }
}

function renderOrders(orders) {
  const tbody = document.getElementById('orders-tbody');
  const empty = document.getElementById('orders-empty');

  if (!orders.length) {
    tbody.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  const SOURCE_OPTS = ['', 'Meta', 'Google', 'Organic', 'Referral', 'Repeat', 'B2B outbound', 'Other'];

  tbody.innerHTML = orders.map(o => {
    const isB2b  = !!o.is_b2b;
    const store  = STORES[o.store_id] || { color: '#888', label: '?', name: o.store_id };
    const status = STATUS_STYLE[o.status] || { bg: 'rgba(163,182,171,.14)', text: '#b9cbc1' };
    const prod   = PROD_STATUS[o.producer_status];
    const date   = fmtDate(o.date_created);
    const total  = fmtTotal(o.total, o.currency);
    const hasEmail = !!o.customer_email;

    const customerCell = hasEmail
      ? `<span class="customer-link" data-email="${esc(o.customer_email)}">${esc(o.customer_name || '—')}</span>`
      : esc(o.customer_name || '—');

    const ps = o.producer_status || '';
    const prodBadge = isB2b
      ? `<span class="prod-none">—</span>`
      : prod
        ? `<span class="prod-badge" style="background:${prod.bg};color:${prod.text};cursor:pointer" title="Keisti statusą" onclick="cycleProducerStatus('${esc(o.store_id)}',${o.order_id},'${ps}')">${prod.icon} ${ps}</span>`
        : `<span class="prod-none" style="cursor:pointer" title="Pradėti gamybą" onclick="cycleProducerStatus('${esc(o.store_id)}',${o.order_id},'')">—</span>`;

    const orderNum = isB2b
      ? `<span class="b2b-order-badge">B2B</span>`
      : `#${o.order_id}`;

    const storeIdEsc = esc(o.store_id);
    const orderIdEsc = esc(String(o.order_id));
    const curSrc = o.source || '';
    const sourceSelect = `<select class="source-select" title="Šaltinis"
      onchange="setOrderSource('${storeIdEsc}','${orderIdEsc}',this.value)">
      ${SOURCE_OPTS.map(s => `<option value="${s}"${s === curSrc ? ' selected' : ''}>${s || '—'}</option>`).join('')}
    </select>`;

    const storeClass = STORES[o.store_id]?.label.toLowerCase() || 'default';

    return `<tr class="${isB2b ? 'b2b-row' : ''}">
      <td>
        <span class="store-badge store-badge-${storeClass}">${store.label}</span>
      </td>
      <td class="col-order">${orderNum}</td>
      <td class="col-customer">${customerCell}</td>
      <td class="col-email">${esc(o.customer_email || '')}</td>
      <td class="col-date">${date}</td>
      <td><span class="status-badge" style="background:${status.bg};color:${status.text}">${esc(statusLabel(o.status))}</span></td>
      <td>${prodBadge}</td>
      <td class="col-source">${sourceSelect}</td>
      <td class="col-total text-right">${total}</td>
      <td class="col-actions">
        <button class="btn-file" onclick="openFileModal('${esc(o.store_id)}',${o.order_id},null)" title="Files">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/></svg>
        </button>
        <button class="btn-edit-order btn-edit-order-js"
          data-store="${storeIdEsc}" data-order="${orderIdEsc}"
          data-b2b="${isB2b}" data-name="${esc(o.customer_name||'')}"
          data-status="${esc(o.status||'')}" data-desc="${esc(o.description||'')}"
          data-total="${parseFloat(o.total)||0}" title="Redaguoti">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="13" height="13"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
        <button class="btn-sf" title="Sukurti užduotį" data-title="${esc(`${isB2b ? 'B2B' : '#' + o.order_id} — ${o.customer_name || ''}`)}"
          data-store="${storeIdEsc}" data-ref="${isB2b ? 'B2B ' : '#'}${orderIdEsc}" data-email="${esc(o.customer_email || '')}"
          onclick="openTaskModal({ title: this.dataset.title, store_id: this.dataset.store, order_ref: this.dataset.ref, customer_email: this.dataset.email })">+U</button>
        <button class="btn-sf" onclick="openSfModal('${storeIdEsc}','${orderIdEsc}','${esc(o.customer_name||'')}',${parseFloat(o.total)||0},'${esc(o.currency||'EUR')}')" title="Sąskaita faktūra">SF</button>
        <button class="btn-delete" onclick="deleteOrder('${storeIdEsc}','${orderIdEsc}')" title="Ištrinti">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="13" height="13"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>
        </button>
      </td>
    </tr>`;
  }).join('');

  // Click-to-open customer panel
  tbody.querySelectorAll('.customer-link').forEach(el => {
    el.addEventListener('click', () => openCustomerPanel(el.dataset.email));
  });

  // Edit order buttons
  tbody.querySelectorAll('.btn-edit-order-js').forEach(btn => {
    btn.addEventListener('click', () => {
      openEditOrder(btn.dataset.store, btn.dataset.order,
        btn.dataset.b2b === 'true', btn.dataset.name,
        btn.dataset.status, btn.dataset.desc, parseFloat(btn.dataset.total));
    });
  });
}

// ── B2B Order Modal ───────────────────────────────────────────────────────────

function openB2bModal() {
  const form = document.getElementById('b2b-form');
  form.reset();
  form.elements['order_date'].value = new Date().toISOString().slice(0, 10);
  document.getElementById('b2b-modal').hidden = false;
}

function closeB2bModal() {
  document.getElementById('b2b-modal').hidden = true;
}

async function saveB2bOrder() {
  const form = document.getElementById('b2b-form');
  if (!form.reportValidity()) return;
  const fd   = new FormData(form);
  const data = Object.fromEntries(fd.entries());
  data.has_invoice = form.elements['has_invoice'].checked ? 1 : 0;
  try {
    await api('/api/orders/b2b', { method: 'POST', body: JSON.stringify(data) });
    toast('B2B užsakymas išsaugotas');
    closeB2bModal();
    await loadOrders();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Delete order ─────────────────────────────────────────────────────────────

async function deleteOrder(storeId, orderId) {
  if (!confirm('Ar tikrai ištrinti šį užsakymą?')) return;
  try {
    await api(`/api/orders/${encodeURIComponent(storeId)}/${encodeURIComponent(orderId)}`, { method: 'DELETE' });
    toast('Užsakymas ištrintas');
    await loadOrders();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Invoice (SF) Modal ────────────────────────────────────────────────────────

let _sfCtx = null;

function openSfModal(storeId, orderId, customerName, amount, currency) {
  _sfCtx = { storeId, orderId };
  document.getElementById('sf-customer').value = customerName || '';
  document.getElementById('sf-company').value  = '';
  document.getElementById('sf-vat').value      = '';
  document.getElementById('sf-address').value  = '';
  const net       = currency === 'DKK' ? Math.round(amount / 7.46 * 100) / 100 : parseFloat(amount) || 0;
  const unitPrice = Math.round(net / 1.21 * 100) / 100;
  document.getElementById('sf-item-name').value  = storeId === 'b2b' ? 'B2B užsakymas' : `WooCommerce #${orderId}`;
  document.getElementById('sf-item-price').value = unitPrice.toFixed(2);
  document.getElementById('sf-item-qty').value   = '1';
  document.getElementById('sf-date').value       = new Date().toISOString().slice(0, 10);
  const due = new Date(); due.setDate(due.getDate() + 14);
  document.getElementById('sf-due').value        = due.toISOString().slice(0, 10);
  document.getElementById('sf-modal').hidden = false;
}

function closeSfModal() {
  document.getElementById('sf-modal').hidden = true;
  _sfCtx = null;
}

async function generateSf() {
  if (!_sfCtx) return;
  const data = {
    order_id:          String(_sfCtx.orderId),
    store_id:          _sfCtx.storeId,
    customer_name:     document.getElementById('sf-customer').value.trim(),
    customer_company:  document.getElementById('sf-company').value.trim(),
    customer_vat:      document.getElementById('sf-vat').value.trim(),
    customer_address:  document.getElementById('sf-address').value.trim(),
    issue_date:        document.getElementById('sf-date').value,
    due_date:          document.getElementById('sf-due').value,
    items: [{
      name:  document.getElementById('sf-item-name').value.trim() || 'Prekės / paslaugos',
      qty:   parseFloat(document.getElementById('sf-item-qty').value) || 1,
      price: parseFloat(document.getElementById('sf-item-price').value) || 0,
    }],
  };
  if (!data.customer_name) { toast('Įveskite kliento vardą', 'error'); return; }
  try {
    const { id } = await api('/api/invoices', { method: 'POST', body: JSON.stringify(data) });
    closeSfModal();
    window.open(`/api/invoices/${id}/print`, '_blank');
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Sync ──────────────────────────────────────────────────────────────────────

async function syncOrders() {
  if (state.syncing) return;
  state.syncing = true;

  const btn = document.getElementById('sync-btn');
  btn.disabled = true;
  btn.classList.add('syncing');

  try {
    const { results } = await api('/api/orders/sync', { method: 'POST' });
    const lines = results.map(r =>
      r.status === 'success'  ? `${r.name}: ${r.count} užs.` :
      r.status === 'skipped' ? `${r.name}: not configured` :
      `${r.name}: ${r.error}`
    );
    toast(lines.join('\n'));
    await Promise.all([loadSyncStatus(), loadOrders()]);
  } catch (err) {
    toast('Sync failed: ' + err.message, 'error');
  } finally {
    state.syncing = false;
    btn.disabled = false;
    btn.classList.remove('syncing');
  }
}

// ── Sync status (sidebar) ─────────────────────────────────────────────────────

async function loadSyncStatus() {
  try {
    const statuses = await api('/api/orders/sync-status');
    renderStoreStatus(statuses);
  } catch {}
}

function renderStoreStatus(statuses) {
  const container = document.getElementById('store-status');
  container.innerHTML = statuses.map(s => {
    const store  = STORES[s.store] || {};
    // each state reads differently: not set up, never synced, failing, stale, working
    const at = s.lastSync ? Date.parse(`${s.lastSync.replace(' ', 'T')}Z`) : null;
    const state = !s.configured ? 'Neprijungta' : !at ? 'Dar nesinchronizuota'
      : s.lastSyncStatus === 'error' ? 'Sinchronizuoti nepavyko' : Date.now() - at > 60 * 60 * 1000 ? 'Duomenys pasenę' : '';
    const tip    = at ? `Paskutinį kartą: ${new Date(at).toLocaleString('lt-LT')}` : 'Dar nesinchronizuota';
    const rev    = s.monthRevenue > 0 ? ` · €${Math.round(s.monthRevenue).toLocaleString('lt-LT')}` : '';
    const detail = state || `${s.monthOrders ?? s.orderCount} šį mėn${rev}`;

    const cls = !state ? 'success' : s.lastSyncStatus === 'error' ? 'error' : 'unconfigured';

    return `<div class="store-stat" title="${esc(tip)}">
      <div class="store-stat-dot" style="background:${store.color || '#aeaeb2'}"></div>
      <div class="store-stat-info">
        <span class="store-stat-name">${esc(s.name)}</span>
        <span class="store-stat-count">${esc(detail)}</span>
      </div>
      <span class="store-stat-icon ${esc(cls)}"><i data-lucide="check" style="width:11px;height:11px"></i></span>
    </div>`;
  }).join('');
  if (window.lucide) lucide.createIcons();
}

function updateToolbarDate() {
  const el = document.getElementById('toolbar-date-label');
  if (!el) return;
  el.textContent = new Date().toLocaleDateString('lt-LT', { month: 'long', year: 'numeric' });
}

function focusSearch() {
  const si = document.getElementById('search-input');
  if (si) { si.focus(); si.select(); }
}

// ── Customer Panel ────────────────────────────────────────────────────────────

async function openCustomerPanel(email) {
  const panel   = document.getElementById('customer-panel');
  const overlay = document.getElementById('customer-overlay');
  const body    = document.getElementById('panel-body');

  document.getElementById('panel-name').textContent  = '…';
  document.getElementById('panel-email').textContent = email;
  document.getElementById('panel-avatar').textContent = email.charAt(0).toUpperCase();
  body.innerHTML = '<div class="panel-loading">Loading…</div>';

  panel.classList.add('open');
  overlay.classList.add('visible');

  try {
    const data = await api(`/api/customers/${encodeURIComponent(email)}`);
    renderCustomerPanel(data);
  } catch (err) {
    body.innerHTML = `<div class="panel-loading" style="color:#da3633">Failed to load: ${esc(err.message)}</div>`;
  }
}

function renderCustomerPanel(data) {
  document.getElementById('panel-name').textContent   = data.name;
  document.getElementById('panel-email').textContent  = data.email;
  document.getElementById('panel-avatar').textContent = (data.name || data.email).charAt(0).toUpperCase();

  const spendLines = Object.entries(data.spendByCurrency || {})
    .map(([cur, amt]) => fmtTotal(amt, cur))
    .join(' + ') || '—';

  const storeClassMap = Object.fromEntries(Object.entries(STORES).map(([id, s]) => [id, s.label.toLowerCase()]));
  const storeLabels = (data.stores || []).map(sid => {
    const s = STORES[sid];
    const cls = storeClassMap[sid] || 'default';
    return s ? `<span class="store-badge store-badge-${cls}">${s.label}</span>` : sid;
  }).join(' ');

  const orderRows = (data.orders || []).map(o => {
    const store  = STORES[o.store_id] || { label: '?' };
    const cls    = storeClassMap[o.store_id] || 'default';
    const status = STATUS_STYLE[o.status] || { bg: 'rgba(163,182,171,.14)', text: '#b9cbc1' };
    return `<div class="panel-order-row">
      <span class="store-badge store-badge-${cls}" style="margin-right:6px">${store.label}</span>
      <span class="panel-order-num">#${o.order_id}</span>
      <span class="panel-order-date">${fmtDate(o.date_created)}</span>
      <span class="status-badge" style="background:${status.bg};color:${status.text};margin-left:auto">${esc(statusLabel(o.status))}</span>
      <span class="panel-order-total">${fmtTotal(o.total, o.currency)}</span>
    </div>`;
  }).join('');

  const dealRows = (data.deals || []).map(d => {
    const status = { pending:'rgba(224,160,48,.18)|#ffcf6e', processing:'rgba(43,179,204,.18)|#7fd8ea', completed:'rgba(181, 231, 132,.15)|#B5E784', cancelled:'rgba(242,118,111,.18)|#ff9d97' }[d.status] || 'rgba(163,182,171,.14)|#b9cbc1';
    const [bg, text] = status.split('|');
    return `<div class="panel-order-row">
      <span style="font-size:11px;color:var(--text-muted);margin-right:6px">DEAL</span>
      <span class="panel-order-num">${esc(d.description)}</span>
      <span class="panel-order-date">${d.deal_date ? fmtDate(d.deal_date) : '—'}</span>
      <span class="status-badge" style="background:${bg};color:${text};margin-left:auto">${esc(statusLabel(d.status))}</span>
      <span class="panel-order-total">${fmtTotal(d.amount, d.currency)}</span>
    </div>`;
  }).join('');

  document.getElementById('panel-body').innerHTML = `
    <div class="panel-stats">
      <div class="panel-stat">
        <div class="panel-stat-val">${data.orders.length + data.deals.length}</div>
        <div class="panel-stat-lbl">Total orders</div>
      </div>
      <div class="panel-stat">
        <div class="panel-stat-val">${spendLines}</div>
        <div class="panel-stat-lbl">Total spent</div>
      </div>
    </div>

    ${storeLabels ? `<div style="padding:0 16px 12px;display:flex;gap:4px;flex-wrap:wrap">${storeLabels}</div>` : ''}

    ${data.orders.length ? `
    <div class="panel-section-title">WooCommerce Orders (${data.orders.length})</div>
    <div class="panel-orders-list">${orderRows}</div>` : ''}

    ${data.deals.length ? `
    <div class="panel-section-title">Custom Deals (${data.deals.length})</div>
    <div class="panel-orders-list">${dealRows}</div>` : ''}

    ${!data.orders.length && !data.deals.length ? `
    <div style="padding:32px;text-align:center;color:var(--text-muted)">No order history found</div>` : ''}
  `;
}

function closeCustomerPanel() {
  document.getElementById('customer-panel').classList.remove('open');
  document.getElementById('customer-overlay').classList.remove('visible');
}

// ── Listeners ─────────────────────────────────────────────────────────────────

function setupListeners() {
  // Nav view switching
  document.querySelectorAll('.nav-item[data-view]').forEach(item => {
    item.addEventListener('click', e => {
      e.preventDefault();
      switchView(item.dataset.view);
    });
  });

  document.getElementById('sync-btn').addEventListener('click', syncOrders);
  document.getElementById('new-b2b-btn').addEventListener('click', openB2bModal);
  document.getElementById('orders-more').addEventListener('click', () => loadOrders({ more: true }));
  setupPasswordDialog();

  document.getElementById('logout-btn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    redirect('/login.html');
  });

  // Mobile sidebar
  const sidebar = document.querySelector('.sidebar');
  const overlay = document.getElementById('sidebar-overlay');
  document.getElementById('sidebar-toggle').addEventListener('click', () => {
    sidebar.classList.toggle('open');
    overlay.classList.toggle('visible');
  });
  overlay.addEventListener('click', () => {
    sidebar.classList.remove('open');
    overlay.classList.remove('visible');
  });

  // Customer panel close
  document.getElementById('close-panel-btn').addEventListener('click', closeCustomerPanel);
  document.getElementById('customer-overlay').addEventListener('click', closeCustomerPanel);
  // Client panel close
  document.getElementById('client-overlay').addEventListener('click', closeClientPanel);
  // Edit order panel close
  document.getElementById('edit-order-overlay').addEventListener('click', closeEditOrder);

  // Store tabs
  document.querySelectorAll('[data-store]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-store]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.filters.store = btn.dataset.store;
      loadOrders();
    });
  });

  // Status filter
  document.getElementById('status-filter').addEventListener('change', e => {
    state.filters.status = e.target.value;
    loadOrders();
  });

  // Search (debounced)
  let searchTimer;
  document.getElementById('search-input').addEventListener('input', e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.filters.search = e.target.value.trim();
      loadOrders();
    }, 280);
  });
}

// ── Shared helpers (used by deals.js and calculator.js) ───────────────────────

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (res.status === 401) { redirect('/login.html'); throw new Error('Unauthorized'); }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return res.json();
}

function setLoading(view, on) {
  const loadEl = document.getElementById(`${view}-loading`);
  const wrapEl = document.getElementById(`${view}-table-wrap`);
  if (loadEl) loadEl.hidden = !on;
  if (wrapEl) wrapEl.style.opacity = on ? '0.55' : '1';
}

let toastTimer;
function toast(msg, type = 'success') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast ${type === 'error' ? 'error' : ''} show`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4500);
}

function redirect(path) {
  const thread = new URLSearchParams(location.search).get('mail');
  if (thread) sessionStorage.setItem('pendingMail', thread);
  window.location.href = path;
}

function esc(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fmtDate(str) {
  if (!str) return '—';
  return new Date(str).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtTotal(total, currency) {
  const n   = parseFloat(total || 0).toFixed(2);
  const sym = { EUR: '€', DKK: 'kr', USD: '$', GBP: '£' }[currency] || (currency ? currency + ' ' : '');
  return currency === 'DKK' ? `${n} kr` : `${sym}${n}`;
}

function timeAgo(str) {
  const ms   = Date.now() - new Date(str).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1)  return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)  return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ── Lead source tagging ───────────────────────────────────────────────────────

async function setOrderSource(storeId, orderId, source) {
  try {
    await api(`/api/orders/${encodeURIComponent(storeId)}/${encodeURIComponent(orderId)}/source`, {
      method: 'PUT',
      body: JSON.stringify({ source }),
    });
    if (source) toast(`Šaltinis: ${source}`);
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Production status ─────────────────────────────────────────────────────────

async function cycleProducerStatus(storeId, orderId, current) {
  const next = { '': 'started', started: 'ready', ready: '' }[current] ?? 'started';
  try {
    await api(`/api/orders/${encodeURIComponent(storeId)}/${orderId}/producer-status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    await loadOrders();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── File Modal ────────────────────────────────────────────────────────────────

let fileCtx = { storeId: null, orderId: null, dealId: null, accountingId: null };

async function openFileModal(storeId, orderId, dealId, accountingId) {
  fileCtx = { storeId, orderId, dealId, accountingId: accountingId || null };
  document.getElementById('file-modal').hidden = false;
  document.getElementById('file-modal-body').innerHTML = '<div class="file-loading">Loading…</div>';
  await refreshFileList();
}

function closeFileModal() {
  document.getElementById('file-modal').hidden = true;
  fileCtx = { storeId: null, orderId: null, dealId: null, accountingId: null };
}

async function refreshFileList() {
  const p = new URLSearchParams();
  if (fileCtx.storeId)      p.set('store_id',      fileCtx.storeId);
  if (fileCtx.orderId)      p.set('order_id',      fileCtx.orderId);
  if (fileCtx.dealId)       p.set('deal_id',       fileCtx.dealId);
  if (fileCtx.accountingId) p.set('accounting_id', fileCtx.accountingId);

  try {
    const { files } = await api(`/api/files?${p}`);
    renderFileList(files);
  } catch (err) {
    document.getElementById('file-modal-body').innerHTML =
      `<div class="file-loading" style="color:#da3633">Error: ${esc(err.message)}</div>`;
  }
}

function renderFileList(files) {
  const body = document.getElementById('file-modal-body');
  if (!files.length) {
    body.innerHTML = '<div class="file-empty">No files attached yet.</div>';
    return;
  }
  body.innerHTML = files.map(f => {
    const size  = f.file_size > 1024 * 1024
      ? `${(f.file_size / 1024 / 1024).toFixed(1)} MB`
      : `${Math.round(f.file_size / 1024)} KB`;
    const isImg = f.mime_type && f.mime_type.startsWith('image/');
    const iconName = f.mime_type === 'application/pdf' ? 'file-text' : isImg ? 'image' : 'paperclip';
    return `<div class="file-item">
      <span class="file-icon"><i data-lucide="${iconName}"></i></span>
      <div class="file-info">
        <a class="file-name" href="/api/files/${f.id}" target="_blank" rel="noopener">${esc(f.original_name)}</a>
        <span class="file-size">${size}</span>
      </div>
      <button class="btn-row-action btn-row-delete" onclick="deleteFile(${f.id})" title="Delete">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/></svg>
      </button>
    </div>`;
  }).join('');
  if (window.lucide) lucide.createIcons();
}

async function uploadFile(input) {
  if (!input.files.length) return;
  const formData = new FormData();
  formData.append('file', input.files[0]);
  if (fileCtx.storeId)      formData.append('store_id',      fileCtx.storeId);
  if (fileCtx.orderId)      formData.append('order_id',      fileCtx.orderId);
  if (fileCtx.dealId)       formData.append('deal_id',       fileCtx.dealId);
  if (fileCtx.accountingId) formData.append('accounting_id', fileCtx.accountingId);

  try {
    const res = await fetch('/api/files/upload', { method: 'POST', body: formData });
    if (res.status === 401) { redirect('/login.html'); return; }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    await refreshFileList();
    toast('File uploaded');
  } catch (err) {
    toast('Upload failed: ' + err.message, 'error');
  }
  input.value = '';
}

// ── Edit Order Slide Panel ────────────────────────────────────────────────────

let _editOrderCtx = null;

function openEditOrder(storeId, orderId, isB2b, name, status, description, total) {
  _editOrderCtx = { storeId, orderId, isB2b };
  const panel   = document.getElementById('edit-order-panel');
  const overlay = document.getElementById('edit-order-overlay');

  document.getElementById('eo-name').value  = name || '';
  document.getElementById('eo-notes').value = '';

  const statusRow = document.getElementById('eo-status-row');
  const b2bFields  = document.getElementById('eo-b2b-fields');
  statusRow.hidden = !!isB2b;
  b2bFields.hidden = !isB2b;

  if (!isB2b) {
    document.getElementById('eo-status').value = status || '';
  } else {
    document.getElementById('eo-desc').value   = description || '';
    document.getElementById('eo-amount').value = total || '';
  }

  panel.classList.add('open');
  overlay.classList.add('visible');
}

function closeEditOrder() {
  document.getElementById('edit-order-panel').classList.remove('open');
  document.getElementById('edit-order-overlay').classList.remove('visible');
  _editOrderCtx = null;
}

async function saveEditOrder() {
  if (!_editOrderCtx) return;
  const { storeId, orderId, isB2b } = _editOrderCtx;
  const data = {};

  if (isB2b) {
    const name   = document.getElementById('eo-name').value.trim();
    const amount = document.getElementById('eo-amount').value;
    const desc   = document.getElementById('eo-desc').value.trim();
    if (name)   data.customer_name = name;
    if (amount) data.amount        = parseFloat(amount);
    if (desc)   data.description   = desc;
  } else {
    const status = document.getElementById('eo-status').value;
    if (status) data.status = status;
  }

  try {
    await api(`/api/orders/${encodeURIComponent(storeId)}/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    toast('Užsakymas atnaujintas');
    closeEditOrder();
    await loadOrders();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

async function deleteFile(id) {
  if (!confirm('Delete this file?')) return;
  try {
    await api(`/api/files/${id}`, { method: 'DELETE' });
    await refreshFileList();
    toast('File deleted');
  } catch (err) {
    toast('Delete failed: ' + err.message, 'error');
  }
}
