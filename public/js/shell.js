'use strict';

// Application shell: preferences, sidebar, top-bar menus and the command palette.
const mbPrefs = { period: 'this_year', from: '', to: '', store: '', hidden: [], order: [], collapsed: [], targets: {}, basis: 'gross', sidebar: 'full', tab: 'overview' };
const $mb = id => document.getElementById(id);

async function savePrefs(patch) {
  Object.assign(mbPrefs, patch);
  if (!canSee('home')) return;
  try { await api('/api/dashboard/prefs', { method: 'PUT', body: JSON.stringify(patch) }); }
  catch (err) { toast('Nustatymų išsaugoti nepavyko: ' + err.message, 'error'); }
}

function applySidebar() {
  document.body.classList.toggle('sb-mini', mbPrefs.sidebar === 'mini');
  document.querySelectorAll('.sidebar .nav-item').forEach(a => { a.title = a.querySelector('.nav-label')?.textContent || ''; });
  setTimeout(() => typeof resizeCharts === 'function' && resizeCharts(), 250);
}

/** Open the page (and item) a dashboard row or search result points at. */
function goTo(link) {
  closePalette();
  closeMenus();
  if (link.store !== undefined) return setStoreFilter(link.store);
  // filters are set before the page loads; a single record opens afterwards
  if (link.mailView) mail.view = link.mailView;
  if (link.dealFilter) window.showDeals(link.dealFilter);
  if (link.todoStatus) window.showTodos(link.todoStatus);
  if (link.productionFlag !== undefined || (link.view === 'production' && !link.card)) window.showProduction(link.productionFlag || '');
  if (link.accountingTab) window.showAccounting(link.accountingTab);
  if (link.payment) $mb('payment-filter').value = link.payment;
  if (link.view) switchView(link.view);
  else if (!link.anchor) return;
  if (link.deal) window.openDealModal(link.deal);
  if (link.todo) window.openTodoRecord(link.todo);
  if (link.card) window.openProductionCard(link.card);
  if (link.thread) loadMailboxes().then(() => openThread(link.thread));
  if (link.search !== undefined) {
    state.filters.search = link.search;
    const input = $mb('search-input');
    if (input) input.value = link.search;
    loadOrders();
  }
  if (link.anchor) setTimeout(() => $mb(link.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), link.view ? 700 : 0);
}

function setStoreFilter(store) {
  mbPrefs.store = store;
  $mb('mb-store').value = store;
  savePrefs({ store });
  if (state.currentView !== 'home') switchView('home');
  else loadHome();
}

function closeMenus() {
  document.querySelectorAll('.mb-menu').forEach(m => { m.hidden = true; });
}

function toggleMenu(id) {
  const menu = $mb(id);
  const open = menu.hidden;
  closeMenus();
  menu.hidden = !open;
}

function renderNotifications(items) {
  const count = items.filter(i => i.tone === 'bad' || i.tone === 'warn').length;
  $mb('mb-bell-count').textContent = count;
  $mb('mb-bell-count').hidden = !count;
  $mb('mb-notifications').innerHTML = items.length
    ? items.map((i, n) => `<button type="button" class="mb-row" data-note="${n}"><span class="mb-dot ${i.tone}"></span><span class="grow"><span>${esc(i.title)}</span><small>${esc(i.why)}</small></span></button>`).join('')
    : '<div class="mb-empty">Pranešimų nėra</div>';
  $mb('mb-notifications').onclick = e => {
    const row = e.target.closest('[data-note]');
    if (row) goTo(items[row.dataset.note].link);
  };
}

// ── Command palette ──────────────────────────────────────────────────────────
const PAGES = [['home', 'Apžvalga'], ['accounting', 'Apskaita ir išlaidos'], ['orders', 'Užsakymai'], ['production', 'Gamyba'], ['clients', 'Klientai'],
  ['deals', 'B2B sandoriai'], ['mail', 'Klientų laiškai'], ['todos', 'Užduotys'], ['products', 'Produktai'], ['invoices', 'Sąskaitos'],
  ['calculator', 'Kainodara'], ['or-dashboard', 'Outreach apžvalga'], ['or-campaigns', 'Kampanijos'], ['or-leads', 'Potencialūs klientai']];
let paletteItems = [];
let paletteSel = 0;
let paletteRun = 0;
let paletteTimer;

function openPalette() {
  closeMenus();
  $mb('mb-palette').hidden = false;
  $mb('mb-palette-input').value = '';
  searchPalette('');
  $mb('mb-palette-input').focus();
}

function closePalette() {
  $mb('mb-palette').hidden = true;
}

async function searchPalette(q) {
  const run = ++paletteRun;
  const needle = q.trim().toLowerCase();
  const pages = PAGES.filter(([v, l]) => canSee(v) && l.toLowerCase().includes(needle)).map(([view, label]) => ({ group: 'Puslapiai', label, link: { view } }));
  paletteItems = pages;
  paletteSel = 0;
  renderPalette(needle.length >= 2 ? 'Ieškoma…' : '');
  if (needle.length < 2) return;
  const has = (...v) => v.some(x => String(x || '').toLowerCase().includes(needle));
  const enc = encodeURIComponent(q.trim());
  const [orders, clients, mail, todos] = await Promise.allSettled([
    api(`/api/orders?limit=6&search=${enc}`), api('/api/clients'), api(`/api/inbox/threads?search=${enc}`), api('/api/todos?status=all'),
  ]);
  if (run !== paletteRun) return;
  const value = (r, key) => (r.status === 'fulfilled' ? r.value[key] || [] : []);
  paletteItems = [
    ...pages,
    ...value(orders, 'orders').slice(0, 6).map(o => ({ group: 'Užsakymai', label: `#${o.order_id} · ${o.customer_name || ''}`, hint: o.customer_email, link: { view: 'orders', search: String(o.customer_email || o.order_id) } })),
    ...value(clients, 'clients').filter(c => has(c.name, c.email, c.company)).slice(0, 5).map(c => ({ group: 'Klientai', label: c.name || c.email, hint: c.email, link: { view: 'clients' } })),
    ...value(mail, 'threads').slice(0, 5).map(t => ({ group: 'Laiškai', label: t.subject || '(be temos)', hint: t.from_email, link: { view: 'mail', thread: t.id } })),
    ...value(todos, 'todos').filter(t => has(t.title, t.description)).slice(0, 5).map(t => ({ group: 'Užduotys', label: t.title, hint: t.due_date, link: { view: 'todos' } })),
  ].filter(i => canSee(i.link.view));
  renderPalette('');
}

function renderPalette(status) {
  let group = '';
  $mb('mb-palette-list').innerHTML = paletteItems.map((it, i) => {
    const head = it.group !== group ? `<div class="mb-palette-group">${group = it.group}</div>` : '';
    return `${head}<button type="button" class="mb-row${i === paletteSel ? ' sel' : ''}" data-i="${i}"><span class="grow"><span>${esc(it.label)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</span></button>`;
  }).join('') + (status ? `<div class="mb-empty">${status}</div>` : (!paletteItems.length ? '<div class="mb-empty">Nieko nerasta</div>' : ''));
  $mb('mb-palette-list').querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}

async function initShell() {
  if (canSee('home')) try { Object.assign(mbPrefs, await api('/api/dashboard/prefs')); } catch {}
  applySidebar();

  $mb('mb-collapse').onclick = () => { savePrefs({ sidebar: mbPrefs.sidebar === 'mini' ? 'full' : 'mini' }); applySidebar(); };
  $mb('mb-search').onclick = openPalette;
  $mb('mb-bell').onclick = () => toggleMenu('mb-notifications');
  $mb('mb-user').onclick = () => toggleMenu('mb-user-menu');
  document.addEventListener('click', e => { if (!e.target.closest('.mb-pop')) closeMenus(); });

  $mb('mb-palette').onclick = e => {
    if (e.target.id === 'mb-palette') return closePalette();
    const row = e.target.closest('[data-i]');
    if (row) goTo(paletteItems[row.dataset.i].link);
  };
  $mb('mb-palette-input').oninput = e => {
    clearTimeout(paletteTimer);
    paletteTimer = setTimeout(() => searchPalette(e.target.value), 180);
  };
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopImmediatePropagation(); return openPalette(); }
    if (e.key === 'Escape') { closePalette(); closeMenus(); $mb('mb-drawer').hidden = true; }
    if ($mb('mb-palette').hidden || !paletteItems.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      paletteSel = (paletteSel + (e.key === 'ArrowDown' ? 1 : paletteItems.length - 1)) % paletteItems.length;
      renderPalette('');
    }
    if (e.key === 'Enter') { e.preventDefault(); goTo(paletteItems[paletteSel].link); }
  }, true);
}
