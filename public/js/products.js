'use strict';

// Kept global: Kainodara and invoice suggestions read the standard price list from it.
let productsData = [];
let b2bPanelProduct = null;

// Produktai: one catalogue across the shops, with costs and margins without VAT.
(() => {
  const STANDARD_VAT = { LT: 21, DK: 25, DE: 19, NL: 21, FR: 20, LV: 21 };
  const STOCK = { instock: 'Yra', outofstock: 'Nėra', onbackorder: 'Užsakoma' };
  const STORE = Object.fromEntries(window.STORE_LIST.map(s => [s.id, s]));
  const state = { data: null, q: '', store: '', model: 'standard', size: '', stock: '', sort: 'margin', flag: '', open: null };

  const $ = id => document.getElementById(id);
  const icon = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
  const icons = () => window.lucide && lucide.createIcons();
  const money = (n, currency = 'EUR') => (n == null ? '—' : new Intl.NumberFormat('lt-LT', { style: 'currency', currency }).format(n));
  const pct = n => (n == null ? '—' : `${n.toLocaleString('lt-LT', { maximumFractionDigits: 1 })} %`);
  const range = (a, b, f) => (a == null ? '—' : a === b ? f(a) : `${f(a)} – ${f(b)}`);
  const tone = m => (m == null ? '' : m >= 60 ? 'good' : m >= 40 ? 'warn' : 'bad');
  const photo = (url, name) => (/^https?:\/\//.test(url || '')
    ? `<img class="gm-thumb" src="${esc(url)}" alt="" loading="lazy">`
    : `<span class="gm-thumb gm-thumb-empty" title="${esc(name)}">${icon('leaf')}</span>`);
  const sizeLabel = s => (s ? `${s} cm` : '');

  function visible() {
    const q = state.q.toLowerCase();
    const list = state.data.products.filter(p =>
      (state.model === 'all' || (state.model === 'standard' ? p.standard : p.model === state.model))
      && (!state.store || p.stores.includes(state.store))
      && (!state.size || p.size === state.size)
      && (!state.stock || (state.stock === 'in') === p.in_stock)
      && (state.flag !== 'nocost' || p.cost == null)
      && (!q || [p.name, p.sku, ...p.listings.map(l => l.name)].join(' ').toLowerCase().includes(q)));
    const by = {
      margin: p => -(p.margin_avg ?? -1e9), units: p => -p.units, revenue: p => -p.revenue,
      size: p => parseInt(p.size.replace('ø', ''), 10) || 1e6, name: () => 0,
    }[state.sort];
    return list.sort((a, b) => by(a) - by(b) || a.name.localeCompare(b.name, 'lt', { numeric: true }));
  }

  function renderSummary() {
    const standard = state.data.products.filter(p => p.standard);
    const rated = standard.filter(p => p.margin_avg != null).sort((a, b) => b.margin_avg - a.margin_avg);
    const sold = [...state.data.products].sort((a, b) => b.units - a.units)[0];
    const avg = rated.length ? rated.reduce((n, p) => n + p.margin_avg, 0) / rated.length : null;
    const nocost = state.data.products.filter(p => p.cost == null && !['material', 'flowers', 'other'].includes(p.model)).length;
    const tile = (label, value, sub, extra = '', attrs = '') => `<${attrs ? 'button type="button"' : 'div'} class="gm-tile ${extra}" ${attrs}><span class="gm-tile-label">${label}</span><strong>${value}</strong><span class="gm-tile-sub">${esc(sub)}</span></${attrs ? 'button' : 'div'}>`;
    $('cat-summary').innerHTML = [
      tile('Didžiausia marža', pct(rated[0]?.margin_avg), rated[0]?.name || 'Nėra duomenų', 'good'),
      tile('Mažiausia marža', pct(rated.at(-1)?.margin_avg), rated.at(-1)?.name || 'Nėra duomenų', tone(rated.at(-1)?.margin_avg)),
      tile('Vidutinė marža', pct(avg), `${rated.length} standartiniai produktai`),
      tile('Daugiausiai parduota', sold?.units || '—', sold?.units ? sold.name : 'Per 12 mėn. pardavimų nėra'),
      tile('Be savikainos', nocost, 'įveskite, kad matytumėte maržą', `${nocost ? 'warn' : ''} ${state.flag === 'nocost' ? 'on' : ''}`, `data-flag="nocost" aria-pressed="${state.flag === 'nocost'}"`),
    ].join('');
  }

  function renderVat() {
    const rows = state.data.stores.filter(s => s.connected && s.listings).map(s => {
      const std = STANDARD_VAT[s.label];
      const note = s.tax_rate == null ? `Parduotuvėje PVM tarifas nenustatytas, todėl PVM neskaičiuojamas. Šalies standartinis tarifas – ${std} %.`
        : s.tax_rate !== std ? `Parduotuvė taiko ${s.tax_rate} %, o šalies standartinis tarifas – ${std} %.` : '';
      return { s, note };
    });
    const warnings = rows.filter(r => r.note).length;
    $('cat-vat').innerHTML = rows.length ? `
      <summary>PVM parduotuvėse ${warnings ? `<span class="gm-chip warn">${warnings} patikrinti su buhaltere</span>` : ''}</summary>
      <ul>${rows.map(({ s, note }) => `<li><strong>${esc(s.name)}</strong>: kainos ${s.includes_tax ? 'su PVM' : 'be PVM'}, ${s.tax_rate == null ? 'tarifo nėra' : `tarifas ${s.tax_rate} %`}. ${note ? `<span class="cat-warn">${esc(note)}</span>` : ''}</li>`).join('')}</ul>
      <p>Marža visada skaičiuojama nuo kainos be PVM; savikaina įvedama be PVM.</p>` : '';
    $('cat-vat').hidden = !rows.length;
  }

  function render() {
    renderSummary();
    renderVat();
    const sizes = [...new Set(state.data.products.map(p => p.size).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'lt', { numeric: true }));
    $('cat-size').innerHTML = '<option value="">Visi matmenys</option>' + sizes.map(v => `<option value="${v}"${v === state.size ? ' selected' : ''}>${sizeLabel(v)}</option>`).join('');
    const synced = state.data.stores.map(s => s.synced_at).filter(Boolean).sort().at(-1);
    $('cat-synced').textContent = synced ? `Atnaujinta iš parduotuvių ${synced.slice(0, 16)} (UTC)` : 'Parduotuvių duomenys dar neatsiųsti';
    const list = visible();
    $('cat-content').innerHTML = list.length ? `
      <table class="gm-table">
        <thead><tr><th>Produktas</th><th>Parduotuvės</th><th>Savikaina be PVM</th><th>Kaina be PVM</th><th>Marža</th><th>Parduota 12 mėn.</th><th>Pajamos be PVM</th></tr></thead>
        <tbody>${list.map(p => `
          <tr>
            <td data-label="Produktas"><button type="button" class="gm-row-open" data-open="${p.id}">${photo(p.image, p.name)}<span><span class="gm-card-name">${esc(p.name)}</span><span class="gm-card-order">${esc(p.model_label)}${p.sku ? ` · ${esc(p.sku)}` : ''}</span></span></button></td>
            <td data-label="Parduotuvės"><span class="gm-chips">${p.stores.map(s => `<span class="gm-chip">${STORE[s]?.label || s}</span>`).join('') || '—'}</span></td>
            <td data-label="Savikaina">${p.cost == null ? '<span class="gm-chip warn">Neįvesta</span>' : money(p.cost)}</td>
            <td data-label="Kaina be PVM">${range(p.price_min, p.price_max, money)}</td>
            <td data-label="Marža">${p.margin_min == null ? '—' : `<span class="gm-chip ${tone(p.margin_min)}">${range(p.margin_min, p.margin_max, pct)}</span>`}</td>
            <td data-label="Parduota">${p.units || '—'}</td>
            <td data-label="Pajamos">${p.units ? money(p.revenue) : '—'}</td>
          </tr>`).join('')}
        </tbody>
      </table>` : '<p class="gm-empty gm-empty-page">Pagal šiuos filtrus produktų nėra.</p>';
    icons();
  }

  async function load() {
    try {
      state.data = await api('/api/catalog');
      render();
      if (!productsData.length) productsData = (await api('/api/products')).products || [];
    } catch {
      if (!state.data) $('cat-content').innerHTML = '<p class="gm-empty gm-empty-page">Nepavyko įkelti produktų. <button type="button" class="gm-btn" data-action="reload">Bandyti dar kartą</button></p>';
    }
  }

  // ── drawer ─────────────────────────────────────────────────────────────────
  const field = (name, label, value, extra = '') => `<label class="gm-field"><span>${label}</span><input name="${name}" value="${esc(value ?? '')}" ${extra}></label>`;

  function drawer(p) {
    const cost = p.history[0] || {};
    const others = [...state.data.products].sort((a, b) => a.name.localeCompare(b.name, 'lt', { numeric: true }));
    const byStore = {};
    for (const l of p.listings) (byStore[l.store_id] ||= []).push(l);
    const amount = name => field(name, { frame_cost: 'Rėmas, €', moss_cost: 'Samanos, €', extras_cost: 'Kita, €' }[name], cost[name] ?? '', 'type="number" min="0" step="0.01" inputmode="decimal"');
    $('cat-drawer').innerHTML = `
      <div class="gm-panel" role="dialog" aria-modal="true" aria-labelledby="cat-title">
        <header>
          <div><span class="gm-card-order">${esc([p.model_label, sizeLabel(p.size), p.shape === 'round' ? 'apvalus' : p.shape === 'rect' ? 'stačiakampis' : ''].filter(Boolean).join(' · '))}</span><h2 id="cat-title">${esc(p.name)}</h2></div>
          <button type="button" class="gm-move" data-action="close" aria-label="Uždaryti">${icon('x')}</button>
        </header>
        <div class="gm-panel-body">
          ${p.image ? `<img class="gm-photo" src="${esc(p.image)}" alt="${esc(p.name)}">` : ''}

          <form id="cat-cost" class="cat-block">
            <h4>Savikaina be PVM${p.cost != null ? `: ${money(p.cost)}` : ''}</h4>
            ${cost.source === 'seed' ? '<p class="gm-note">Šie skaičiai paimti iš pradinės lentelės ir dar nepatikrinti su tiekėjų kainomis.</p>' : ''}
            <div class="gm-grid">
              ${amount('frame_cost')}${amount('moss_cost')}${amount('extras_cost')}
              ${field('consumption', 'Medžiagų sąnaudos', cost.consumption, 'placeholder="pvz. 1,2 kg samanų"')}
              ${field('note', 'Kodėl keičiama', '', 'placeholder="pvz. nauja tiekėjo kaina"')}
            </div>
            <button type="submit" class="gm-btn primary">Išsaugoti naują savikainą</button>
          </form>
          ${p.history.length > 1 ? `<details class="cat-block"><summary>Savikainos istorija (${p.history.length})</summary><ul class="cat-history">${p.history.map(v => `<li><span>${esc((v.created_at || '').slice(0, 10))}</span><strong>${money(v.total)}</strong><span>${esc(v.source === 'seed' ? 'Pradinė lentelė' : v.note || '')}</span></li>`).join('')}</ul></details>` : ''}

          <div class="cat-block">
            <h4>Parduotuvėse</h4>
            ${Object.entries(byStore).map(([id, rows]) => `
              <div class="cat-store">
                <strong>${esc(STORE[id]?.name || id)}</strong>
                ${rows.map(l => `
                  <div class="cat-listing ${l.status === 'gone' ? 'gone' : ''}">
                    <div class="cat-listing-name">${/^https:\/\//.test(l.url || '') ? `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.name)}</a>` : esc(l.name)}${l.variant ? ` <span>${esc(l.variant)}</span>` : ''}</div>
                    <dl>
                      <div><dt>Su PVM</dt><dd>${money(l.gross, l.currency)}</dd></div>
                      <div><dt>Be PVM</dt><dd>${money(l.net, l.currency)}${l.currency !== 'EUR' ? ` <small>${money(l.netEUR)}</small>` : ''}</dd></div>
                      <div><dt>Pelnas</dt><dd>${money(l.profit)}</dd></div>
                      <div><dt>Marža</dt><dd class="cat-${tone(l.margin)}">${pct(l.margin)}</dd></div>
                      <div><dt>Likutis</dt><dd>${l.status === 'gone' ? 'Išimta' : STOCK[l.stock_status] || '—'}</dd></div>
                      <div><dt>Parduota</dt><dd>${l.units || '—'}</dd></div>
                    </dl>
                    <select class="gm-stage" data-listing="${l.store_id}/${l.wc_id}/${l.variation_id}" aria-label="Priskirta produktui">
                      ${others.map(o => `<option value="${o.id}"${o.id === p.id ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}
                    </select>
                  </div>`).join('')}
              </div>`).join('') || '<p class="gm-note">Šio produkto nė viena parduotuvė šiuo metu nerodo.</p>'}
          </div>

          <form id="cat-info" class="cat-block">
            <h4>Vidinė informacija</h4>
            <div class="gm-grid">
              ${field('name', 'Vidinis pavadinimas', p.name, 'required')}
              ${field('sku', 'SKU', p.sku)}
              <label class="gm-field wide"><span>Pastabos</span><textarea name="notes" rows="2">${esc(p.notes || '')}</textarea></label>
            </div>
            <button type="submit" class="gm-btn">Išsaugoti informaciją</button>
          </form>
        </div>
        <footer>${p.price_max != null ? `<button type="button" class="gm-btn" data-action="b2b">Pridėti į B2B užsakymą</button>` : ''}</footer>
      </div>`;
    $('cat-drawer').hidden = false;
    icons();
  }

  let opener = null;
  function open(id) {
    state.open = state.data.products.find(p => p.id === id);
    if (!state.open) return;
    opener = opener || document.activeElement;
    drawer(state.open);
    $('cat-drawer').querySelector('[data-action="close"]').focus();
  }
  function close() {
    $('cat-drawer').hidden = true;
    state.open = null;
    if (opener?.isConnected) opener.focus();
    opener = null;
  }

  async function send(url, method, body, message) {
    try {
      const result = await api(url, { method, body: JSON.stringify(body) });
      if (message) toast(message);
      await load();
      if (state.open) open(state.open.id);
      return result;
    } catch (e) {
      toast(e.message || 'Nepavyko išsaugoti', 'error');
      return null;
    }
  }

  let bound = false;
  function bind() {
    bound = true;
    const root = $('view-products');
    document.body.append($('cat-drawer'));
    root.addEventListener('click', async e => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.open) open(Number(t.dataset.open));
      else if (t.dataset.flag) { state.flag = state.flag ? '' : t.dataset.flag; state.model = state.flag ? 'all' : 'standard'; $('cat-model').value = state.model; render(); }
      else if (t.dataset.action === 'reload') load();
      else if (t.dataset.action === 'sync') {
        t.disabled = true;
        t.textContent = 'Siunčiama iš parduotuvių…';
        const result = await send('/api/catalog/sync', 'POST', {});
        t.disabled = false;
        t.textContent = 'Atnaujinti iš parduotuvių';
        if (result) {
          const failed = Object.entries(result.results).filter(([, v]) => v === 'klaida').map(([id]) => STORE[id]?.name || id);
          toast(failed.length ? `Nepavyko: ${failed.join(', ')}` : 'Atnaujinta', failed.length ? 'error' : undefined);
        }
      }
    });
    root.addEventListener('change', e => {
      const key = { 'cat-store': 'store', 'cat-model': 'model', 'cat-size': 'size', 'cat-stock': 'stock', 'cat-sort': 'sort' }[e.target.id];
      if (key) { state[key] = e.target.value; render(); }
    });
    $('cat-search').addEventListener('input', e => { state.q = e.target.value.trim(); if (state.data) render(); });

    const panel = $('cat-drawer');
    panel.addEventListener('click', e => {
      if (e.target === panel) return close();
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action === 'close') close();
      else if (action === 'b2b') {
        const p = state.open;
        const listing = p.listings.find(l => l.store_id === 'bloom_lt' && l.status === 'live') || p.listings.find(l => l.gross != null);
        close();
        openB2bPanel({ name: p.name, sell_price_eur: listing?.currency === 'EUR' ? listing.gross : p.price_max });
      }
    });
    panel.addEventListener('submit', e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      if (e.target.id === 'cat-cost') send(`/api/catalog/${state.open.id}/costs`, 'POST', body, 'Nauja savikaina išsaugota');
      else send(`/api/catalog/${state.open.id}`, 'PATCH', body, 'Išsaugota');
    });
    panel.addEventListener('change', e => {
      const ref = e.target.dataset.listing;
      if (ref) send(`/api/catalog/listings/${ref}`, 'PATCH', { product_id: Number(e.target.value) }, 'Priskirta kitam produktui');
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) close(); });
  }

  window.initProducts = () => {
    if (!bound) bind();
    load();
  };
})();

// ── B2B Slide Panel ─────────────────────────────────────────────────────────

function openB2bPanelForProduct(productId) {
  const p = productsData.find(x => x.id === productId);
  if (p) openB2bPanel(p);
}

function openB2bPanel(product, defaultQty = 1, defaultPrice = null) {
  b2bPanelProduct = product;

  document.getElementById('pb2b-product-name').value = product.name;
  document.getElementById('pb2b-product-label').textContent = product.name;
  document.getElementById('pb2b-price').value     = defaultPrice != null ? defaultPrice : product.sell_price_eur;
  document.getElementById('pb2b-qty').value        = defaultQty;
  document.getElementById('pb2b-customer').value   = '';
  document.getElementById('pb2b-date').value       = new Date().toISOString().slice(0, 10);
  document.getElementById('pb2b-notes').value      = '';
  updateB2bTotal();

  document.getElementById('b2b-panel-overlay').classList.add('visible');
  document.getElementById('b2b-slide-panel').classList.add('open');
}

function closeB2bPanel() {
  document.getElementById('b2b-panel-overlay').classList.remove('visible');
  document.getElementById('b2b-slide-panel').classList.remove('open');
  b2bPanelProduct = null;
}

function updateB2bTotal() {
  const qty   = parseFloat(document.getElementById('pb2b-qty').value)   || 1;
  const price = parseFloat(document.getElementById('pb2b-price').value) || 0;
  const el = document.getElementById('pb2b-total');
  if (el) el.textContent = `€${(qty * price).toFixed(2)}`;
}

async function submitB2bPanel() {
  if (!b2bPanelProduct) return;

  const qty      = Math.max(1, parseFloat(document.getElementById('pb2b-qty').value) || 1);
  const price    = parseFloat(document.getElementById('pb2b-price').value) || b2bPanelProduct.sell_price_eur;
  const customer = document.getElementById('pb2b-customer').value.trim();
  const date     = document.getElementById('pb2b-date').value;
  const notes    = document.getElementById('pb2b-notes').value.trim();

  if (!customer) { toast('Įveskite kliento vardą', 'error'); return; }
  if (!date)     { toast('Pasirinkite datą', 'error'); return; }

  const description = qty > 1
    ? `${qty}x ${b2bPanelProduct.name}${notes ? ' · ' + notes : ''}`
    : `${b2bPanelProduct.name}${notes ? ' · ' + notes : ''}`;

  const btn = document.getElementById('pb2b-submit-btn');
  btn.disabled = true;

  try {
    await api('/api/orders/b2b', {
      method: 'POST',
      body:   JSON.stringify({ customer_name: customer, amount: qty * price, description, order_date: date, has_invoice: false }),
    });
    toast('B2B užsakymas sukurtas!');
    closeB2bPanel();
  } catch {
    toast('Klaida kuriant užsakymą', 'error');
  } finally {
    btn.disabled = false;
  }
}
