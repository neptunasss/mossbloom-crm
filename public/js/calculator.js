'use strict';

// Kainodara: shop prices, the custom work calculator, quotations and cost settings.
(() => {
  const PM = window.PricingMath;
  const LANG = { lt: 'Lietuvių', en: 'Anglų', de: 'Vokiečių', fr: 'Prancūzų', nl: 'Olandų', da: 'Danų', lv: 'Latvių', sv: 'Švedų' };
  const STATUS = { draft: 'Juodraštis', sent: 'Išsiųstas', accepted: 'Priimtas', rejected: 'Atmestas' };
  const newSpec = () => ({ shape: 'round', diameter: '', radius: '', width: '', height: '', area: '', perimeter: '', moss: [{ type: 'kupstines', pct: 100 }], frame_cost: '', labour_hours: '', extra_cost: '', quantity: 1, price_mode: 'margin', margin: '', markup: '', price: '' });
  const newQuote = () => ({ id: null, customer_name: '', customer_email: '', language: 'lt', valid_until: '', notes: '', vat_rate: state.settings?.vat_rate ?? 21, lines: [] });

  const state = { tab: 'prices', catalog: null, quotes: [], settings: null, spec: newSpec(), quote: null, versions: [], model: 'all', dirty: false };

  const $ = id => document.getElementById(id);
  const icon = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
  const icons = () => window.lucide && lucide.createIcons();
  const money = (n, currency = 'EUR') => (n == null ? '—' : new Intl.NumberFormat('lt-LT', { style: 'currency', currency }).format(n));
  const pct = n => (n == null ? '—' : `${n.toLocaleString('lt-LT', { maximumFractionDigits: 1 })} %`);
  const tone = m => (m == null ? '' : m >= 60 ? 'good' : m >= 40 ? 'warn' : 'bad');
  const input = (name, label, value, extra = 'type="number" min="0" step="any" inputmode="decimal"') => `<label class="gm-field"><span>${label}</span><input name="${name}" value="${esc(value ?? '')}" ${extra}></label>`;
  const select = (name, label, options, value) => `<label class="gm-field"><span>${label}</span><select name="${name}">${options.map(([v, l]) => `<option value="${v}"${String(v) === String(value) ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;

  // ── standard prices ────────────────────────────────────────────────────────
  function pricesView() {
    const shops = state.catalog.stores.filter(s => s.listings);
    const list = state.catalog.products.filter(p => p.standard && (state.model === 'all' || p.model === state.model) && p.stores.length)
      .sort((a, b) => a.model.localeCompare(b.model) || (parseInt(a.size.replace('ø', ''), 10) || 0) - (parseInt(b.size.replace('ø', ''), 10) || 0));
    const cell = (p, shop) => {
      const rows = p.listings.filter(l => l.store_id === shop.id && l.status === 'live' && l.gross != null);
      if (!rows.length) return '<span class="gm-card-sub">—</span>';
      const low = rows.reduce((a, b) => (b.netEUR < a.netEUR ? b : a));
      return `<span class="kn-price"><strong>${money(low.gross, low.currency)}</strong><span class="gm-card-order">be PVM ${money(low.netEUR)}</span>${low.margin != null ? `<span class="gm-chip ${tone(low.margin)}">${pct(low.margin)}</span>` : ''}</span>`;
    };
    return `
      <div class="gm-toolbar">
        <select id="kn-model" class="gm-control" aria-label="Tipas">
          ${[['all', 'Visi tipai'], ['ball', 'Kupstinės samanos'], ['mix', 'Mišrios samanos'], ['trio', 'Trio rinkiniai']].map(([v, l]) => `<option value="${v}"${v === state.model ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
        <span class="gm-card-sub">Kainos, kurias šiuo metu rodo parduotuvės (didelė suma – su PVM). Keičiamos pačiose parduotuvėse.</span>
      </div>
      ${list.length ? `<table class="gm-table">
        <thead><tr><th>Gaminys</th><th>Savikaina be PVM</th>${shops.map(s => `<th>${esc(s.name)}</th>`).join('')}<th><span class="sr-only">Veiksmai</span></th></tr></thead>
        <tbody>${list.map(p => `<tr>
          <td data-label="Gaminys"><span class="gm-card-name">${esc(p.name)}</span></td>
          <td data-label="Savikaina">${money(p.cost)}</td>
          ${shops.map(s => `<td data-label="${esc(s.name)}">${cell(p, s)}</td>`).join('')}
          <td><button type="button" class="gm-btn" data-add-product="${p.id}">Į pasiūlymą</button></td>
        </tr>`).join('')}</tbody>
      </table>` : '<p class="gm-empty gm-empty-page">Parduotuvių kainos dar neatsiųstos. Atnaujinkite jas skiltyje „Produktai“.</p>'}`;
  }

  // ── custom work ────────────────────────────────────────────────────────────
  function calcView() {
    const s = state.spec;
    const dims = s.shape === 'round' ? input('diameter', 'Skersmuo, cm', s.diameter) + input('radius', 'arba spindulys, cm', s.radius)
      : s.shape === 'rect' ? input('width', 'Plotis, cm', s.width) + input('height', 'Aukštis, cm', s.height)
        : input('area', 'Plotas, m²', s.area) + input('perimeter', 'Perimetras, m (rėmui)', s.perimeter);
    const mode = s.price_mode === 'manual' ? input('price', 'Vieneto kaina be PVM, €', s.price)
      : s.price_mode === 'markup' ? input('markup', 'Antkainis nuo savikainos, %', s.markup)
        : input('margin', `Norima marža, % (numatyta ${state.settings.target_margin})`, s.margin);
    return `
      <div class="kn-calc">
        <form id="kn-form" class="kn-card">
          <div class="gm-grid">
            ${select('shape', 'Forma', [['round', 'Apskritimas'], ['rect', 'Stačiakampis'], ['area', 'Laisva forma']], s.shape)}
            ${input('quantity', 'Kiekis', s.quantity, 'type="number" min="1" step="1"')}
            ${dims}
          </div>
          <h4>Samanų padengimas</h4>
          ${s.moss.map((m, i) => `<div class="kn-moss">
            <select name="moss_type_${i}" class="gm-control" aria-label="Samanų rūšis">${Object.entries(PM.MOSS).map(([v, l]) => `<option value="${v}"${v === m.type ? ' selected' : ''}>${l}</option>`).join('')}</select>
            <input name="moss_pct_${i}" class="gm-control" type="number" min="0" max="100" value="${esc(m.pct)}" aria-label="Padengimas procentais"> %
            ${s.moss.length > 1 ? `<button type="button" class="gm-move" data-del-moss="${i}" aria-label="Pašalinti rūšį">${icon('x')}</button>` : ''}
          </div>`).join('')}
          <button type="button" class="gm-btn" data-action="add-moss">${icon('plus')} Pridėti rūšį</button>
          <div class="gm-grid">
            ${input('frame_cost', 'Rėmo kaina, € (jei žinoma)', s.frame_cost)}
            ${input('labour_hours', 'Darbo valandos', s.labour_hours)}
            ${input('extra_cost', 'Kitos šio darbo išlaidos, €', s.extra_cost)}
            ${select('price_mode', 'Kaip nustatyti kainą', [['margin', 'Pagal maržą'], ['markup', 'Pagal antkainį'], ['manual', 'Įvesti kainą']], s.price_mode)}
            ${mode}
          </div>
        </form>
        <div class="kn-card" id="kn-result" aria-live="polite"></div>
      </div>`;
  }

  function renderResult() {
    const r = PM.calculate(state.spec, state.settings);
    const row = (label, value, cls = '') => `<div class="kn-row ${cls}"><span>${label}</span><strong>${value}</strong></div>`;
    $('kn-result').innerHTML = `
      ${r.errors.map(e => `<p class="gm-note">${esc(e)}</p>`).join('')}
      ${r.missing.length ? `<p class="gm-note cat-warn">Nėra kainos: ${r.missing.map(esc).join(', ')}. Įveskite ją skiltyje „Savikainos“, kitaip savikaina neišsami.</p>` : ''}
      ${row('Plotas', `${r.area.toLocaleString('lt-LT')} m²`)}
      ${r.lines.map(l => row(`${esc(l.label)} ${l.verified ? '' : '<span class="gm-chip warn">nepatikrinta</span>'}`, money(l.amount))).join('')}
      ${row('Vieneto savikaina', money(r.cost), 'total')}
      ${row('Vieneto kaina be PVM', money(r.price), 'total')}
      ${row('Marža', r.margin == null ? '—' : `<span class="gm-chip ${tone(r.margin)}">${pct(r.margin)}</span>`)}
      ${r.quantity > 1 ? row(`Suma be PVM (× ${r.quantity})`, money(r.net)) : ''}
      ${row(`PVM ${state.settings.vat_rate} %`, money(r.vat))}
      ${row('Klientui su PVM', money(r.gross), 'total')}
      ${row('Pelnas', money(r.profit))}
      ${r.scenarios.length ? `<h4>Kainos pagal maržą (vienetui)</h4><div class="kn-scenarios">${r.scenarios.map(x => `<button type="button" class="kn-scenario" data-margin="${x.margin}"><span>${x.margin} %</span><strong>${money(x.price)}</strong><small>su PVM ${money(x.gross)}</small></button>`).join('')}</div>` : ''}
      <button type="button" class="gm-btn primary" data-action="add-custom" ${r.price == null || r.errors.length ? 'disabled' : ''}>Pridėti į pasiūlymą</button>`;
  }

  function readSpec() {
    const data = Object.fromEntries(new FormData($('kn-form')));
    const moss = state.spec.moss.map((_, i) => ({ type: data[`moss_type_${i}`], pct: data[`moss_pct_${i}`] }));
    for (const k of Object.keys(data)) if (k.startsWith('moss_')) delete data[k];
    state.spec = { ...state.spec, ...data, moss };
  }

  // ── quotations ─────────────────────────────────────────────────────────────
  const autoText = l => {
    if (!l.spec) return '';
    const s = l.spec;
    const size = s.shape === 'round' ? `ø${Number(s.diameter) || Number(s.radius) * 2} cm` : s.shape === 'rect' ? `${s.width} × ${s.height} cm` : `${s.area} m²`;
    return `Samanų paveikslas ${size}, ${(s.moss || []).filter(m => Number(m.pct)).map(m => PM.MOSS[m.type].toLowerCase()).join(', ')}`;
  };
  const totals = q => {
    const net = q.lines.reduce((n, l) => n + (Number(l.quantity) || 0) * (Number(l.unit_price) || 0), 0);
    return { net, vat: net * q.vat_rate / 100, gross: net * (1 + q.vat_rate / 100) };
  };

  function quotesView() {
    if (state.quote) return editorView();
    return `
      <div class="gm-toolbar"><button type="button" class="gm-btn primary" data-action="new-quote">Naujas pasiūlymas</button>
        <span class="gm-card-sub">Pasiūlymas nėra pajamos ir nesukuria užsakymo.</span></div>
      ${state.quotes.length ? `<table class="gm-table">
        <thead><tr><th>Numeris</th><th>Klientas</th><th>Suma su PVM</th><th>Būsena</th><th>Atnaujinta</th></tr></thead>
        <tbody>${state.quotes.map(q => `<tr>
          <td data-label="Numeris"><button type="button" class="gm-row-open" data-quote="${q.id}"><span><span class="gm-card-name">${esc(q.number)}${q.version > 1 ? ` · v${q.version}` : ''}</span></span></button></td>
          <td data-label="Klientas">${esc(q.customer_name)}</td>
          <td data-label="Suma">${money(q.gross)}</td>
          <td data-label="Būsena"><span class="gm-chip ${q.status === 'accepted' ? 'good' : q.status === 'rejected' ? 'bad' : ''}">${STATUS[q.status]}</span></td>
          <td data-label="Atnaujinta">${esc((q.updated_at || '').slice(0, 10))}</td>
        </tr>`).join('')}</tbody>
      </table>` : '<p class="gm-empty gm-empty-page">Pasiūlymų dar nėra.</p>'}`;
  }

  function editorView() {
    const q = state.quote;
    const t = totals(q);
    return `
      <div class="gm-toolbar">
        <button type="button" class="gm-btn" data-action="back">${icon('arrow-left')} Visi pasiūlymai</button>
        <strong>${q.id ? `${esc(q.number)}${q.version > 1 ? ` · v${q.version}` : ''}` : 'Naujas pasiūlymas'}</strong>
        ${q.id ? `<select id="kn-status" class="gm-control" aria-label="Būsena">${Object.entries(STATUS).map(([v, l]) => `<option value="${v}"${v === q.status ? ' selected' : ''}>${l}</option>`).join('')}</select>` : ''}
      </div>
      <form id="kn-quote" class="kn-card">
        <div class="gm-grid">
          ${input('customer_name', 'Klientas', q.customer_name, 'required')}
          ${input('customer_email', 'El. paštas', q.customer_email, 'type="email"')}
          ${select('language', 'PDF kalba', Object.entries(LANG), q.language)}
          ${input('valid_until', 'Galioja iki', q.valid_until, 'type="date"')}
          ${input('vat_rate', 'PVM tarifas, %', q.vat_rate)}
        </div>
        <h4>Eilutės</h4>
        ${q.lines.map((l, i) => `<div class="kn-line">
          <label class="gm-field kn-desc"><span>Aprašymas${l.spec ? ' (tuščias – sugeneruojamas kliento kalba)' : ''}</span><input name="d${i}" value="${esc(l.description || '')}" placeholder="${esc(autoText(l))}"></label>
          ${input(`q${i}`, 'Kiekis', l.quantity, 'type="number" min="1" step="1"')}
          ${input(`p${i}`, 'Vnt. kaina be PVM, €', l.unit_price)}
          <button type="button" class="gm-move" data-del-line="${i}" aria-label="Pašalinti eilutę">${icon('trash-2')}</button>
        </div>`).join('') || '<p class="gm-empty">Eilučių dar nėra. Pridėkite čia arba iš skaičiuoklės.</p>'}
        <button type="button" class="gm-btn" data-action="add-line">${icon('plus')} Pridėti eilutę</button>
        <label class="gm-field"><span>Pastabos klientui</span><textarea name="notes" rows="3">${esc(q.notes || '')}</textarea></label>
        <div class="kn-totals" id="kn-totals">${totalsHtml(t)}</div>
        <div class="gm-toolbar">
          <button type="submit" class="gm-btn primary">Išsaugoti</button>
          ${q.id ? `<a class="gm-btn" href="/api/quotes/${q.id}/print" target="_blank" rel="noopener">${icon('printer')} PDF klientui</a>
          <button type="button" class="gm-btn" data-action="deal">${q.deal_id ? 'Atnaujinti B2B sandorį' : 'Perkelti į B2B sandorius'}</button>` : ''}
        </div>
      </form>
      ${state.versions.length ? `<div class="kn-card"><h4>Ankstesnės versijos</h4>${state.versions.map(v => `<a class="kn-row" href="/api/quotes/${q.id}/print?v=${v.version}" target="_blank" rel="noopener"><span>v${v.version} · ${STATUS[v.status] || ''} · ${esc((v.saved_at || '').slice(0, 10))}</span><strong>${money(v.gross)}</strong></a>`).join('')}</div>` : ''}`;
  }
  const totalsHtml = t => `<span>Be PVM <strong>${money(t.net)}</strong></span><span>PVM <strong>${money(t.vat)}</strong></span><span>Iš viso <strong>${money(t.gross)}</strong></span>`;

  function readQuote() {
    const form = $('kn-quote');
    if (!form) return;
    const data = Object.fromEntries(new FormData(form));
    Object.assign(state.quote, {
      customer_name: data.customer_name, customer_email: data.customer_email, language: data.language,
      valid_until: data.valid_until, vat_rate: Number(data.vat_rate) || 0, notes: data.notes,
      lines: state.quote.lines.map((l, i) => ({ ...l, description: data[`d${i}`], quantity: data[`q${i}`], unit_price: data[`p${i}`] })),
    });
  }

  function addLine(line) {
    state.quote ||= newQuote();
    state.quote.lines.push(line);
    state.dirty = true;
    state.tab = 'quotes';
    render();
    toast('Eilutė pridėta į pasiūlymą');
  }

  async function openQuote(id) {
    try {
      const { quote, versions } = await api(`/api/quotes/${id}`);
      state.quote = quote;
      state.versions = versions;
      state.dirty = false;
      render();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function saveQuote() {
    readQuote();
    try {
      const id = state.quote.id;
      const { quote } = await api(id ? `/api/quotes/${id}` : '/api/quotes', { method: id ? 'PUT' : 'POST', body: JSON.stringify(state.quote) });
      await refreshQuotes();
      await openQuote(quote.id);
      toast('Išsaugota');
    } catch (e) { toast(e.message, 'error'); }
  }

  const refreshQuotes = async () => { const d = await api('/api/quotes'); state.quotes = d.quotes; state.settings = d.settings; };

  // ── cost settings ──────────────────────────────────────────────────────────
  function settingsView() {
    const s = state.settings;
    const rows = (group, labels, unit) => Object.entries(labels).map(([key, label]) => {
      const e = s[group][key] || {};
      return `<div class="kn-rate">
        <label class="gm-field"><span>${label}${unit}</span><input name="${group}.${key}.price" type="number" min="0" step="any" value="${esc(e.price ?? '')}" placeholder="nenurodyta"></label>
        <label class="kn-check"><input type="checkbox" name="${group}.${key}.verified"${e.verified ? ' checked' : ''}> Patikrinta su tiekėju</label>
      </div>`;
    }).join('');
    return `
      <form id="kn-settings" class="kn-card">
        <p class="gm-note">Kainos be PVM. Nepažymėtos kaip patikrintos skaičiuoklėje rodomos su įspėjimu. Kupstinių ir mišrių samanų kainos perkeltos iš senos skaičiuoklės.</p>
        <h4>Samanos (€ už m² padengimo)</h4>${rows('materials', PM.MOSS, ', € už m²')}
        <h4>Kitos sąnaudos</h4>${rows('rates', PM.RATES, '')}
        <h4>Numatytosios reikšmės</h4>
        <div class="gm-grid">${input('vat_rate', 'PVM tarifas, %', s.vat_rate)}${input('target_margin', 'Norima marža, %', s.target_margin)}</div>
        <button type="submit" class="gm-btn primary">Išsaugoti savikainas</button>
      </form>`;
  }

  async function saveSettings(form) {
    const body = { materials: {}, rates: {}, vat_rate: form.vat_rate.value, target_margin: form.target_margin.value };
    for (const el of form.querySelectorAll('[name*="."]')) {
      const [group, key, field] = el.name.split('.');
      (body[group][key] ||= {})[field] = el.type === 'checkbox' ? el.checked : el.value;
    }
    try {
      state.settings = (await api('/api/quotes/settings', { method: 'PUT', body: JSON.stringify(body) })).settings;
      toast('Savikainos išsaugotos');
      render();
    } catch (e) { toast(e.message, 'error'); }
  }

  // ── shell ──────────────────────────────────────────────────────────────────
  function render() {
    document.querySelectorAll('#view-calculator [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === state.tab)));
    $('kn-content').innerHTML = { prices: pricesView, calc: calcView, quotes: quotesView, settings: settingsView }[state.tab]();
    if (state.tab === 'calc') renderResult();
    icons();
  }

  async function load() {
    try {
      const [catalog] = await Promise.all([api('/api/catalog'), refreshQuotes()]);
      state.catalog = catalog;
      render();
    } catch {
      $('kn-content').innerHTML = '<p class="gm-empty gm-empty-page">Nepavyko įkelti. <button type="button" class="gm-btn" data-action="reload">Bandyti dar kartą</button></p>';
    }
  }

  let bound = false;
  function bind() {
    bound = true;
    const root = $('view-calculator');
    root.addEventListener('click', async e => {
      const scenario = e.target.closest('.kn-scenario');
      if (scenario) { state.spec.price_mode = 'margin'; state.spec.margin = scenario.dataset.margin; render(); return; }
      const t = e.target.closest('button');
      if (!t) return;
      const d = t.dataset;
      if (d.tab) { if (state.tab === 'quotes') readQuote(); state.tab = d.tab; render(); }
      else if (d.action === 'reload') load();
      else if (d.action === 'add-moss') { readSpec(); state.spec.moss.push({ type: 'plokscios', pct: '' }); render(); }
      else if (d.delMoss) { readSpec(); state.spec.moss.splice(Number(d.delMoss), 1); render(); }
      else if (d.action === 'add-custom') {
        const r = PM.calculate(state.spec, state.settings);
        addLine({ description: '', quantity: r.quantity, unit_price: r.price, unit_cost: r.missing.length ? null : r.cost, spec: structuredClone(state.spec) });
      } else if (d.addProduct) {
        const p = state.catalog.products.find(x => x.id === Number(d.addProduct));
        const listing = p.listings.find(l => l.store_id === 'bloom_lt' && l.status === 'live' && l.netEUR != null) || p.listings.find(l => l.status === 'live' && l.netEUR != null);
        addLine({ description: p.name, quantity: 1, unit_price: listing?.netEUR ?? '', unit_cost: p.cost });
      } else if (d.action === 'new-quote') { state.quote = newQuote(); state.versions = []; render(); }
      else if (d.action === 'back') {
        if (state.dirty && !confirm('Neišsaugoti pakeitimai bus prarasti. Grįžti?')) return;
        state.quote = null; state.dirty = false; render();
      }
      else if (d.quote) openQuote(Number(d.quote));
      else if (d.action === 'add-line') { readQuote(); state.quote.lines.push({ description: '', quantity: 1, unit_price: '' }); state.dirty = true; render(); }
      else if (d.delLine) { readQuote(); state.quote.lines.splice(Number(d.delLine), 1); state.dirty = true; render(); }
      else if (d.action === 'deal') {
        if (state.dirty) return toast('Pirmiausia išsaugokite pakeitimus', 'error');
        try {
          await api(`/api/quotes/${state.quote.id}/deal`, { method: 'POST' });
          await openQuote(state.quote.id);
          toast('Įrašyta į B2B sandorius');
        } catch (err) { toast(err.message, 'error'); }
      }
    });
    root.addEventListener('input', e => {
      if (e.target.closest('#kn-form') && e.target.tagName === 'INPUT') { readSpec(); renderResult(); }
      else if (e.target.closest('#kn-quote')) { state.dirty = true; readQuote(); $('kn-totals').innerHTML = totalsHtml(totals(state.quote)); }
    });
    root.addEventListener('change', async e => {
      const t = e.target;
      if (t.id === 'kn-model') { state.model = t.value; render(); }
      else if (t.id === 'kn-status') {
        try {
          await api(`/api/quotes/${state.quote.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: t.value }) });
          await refreshQuotes();
          state.quote.status = t.value;
          toast('Būsena pakeista');
        } catch (err) { toast(err.message, 'error'); }
      } else if (t.closest('#kn-form') && t.tagName === 'SELECT') {
        readSpec();
        // these two change which fields are shown
        if (t.name === 'shape' || t.name === 'price_mode') render(); else renderResult();
      }
    });
    root.addEventListener('submit', e => {
      e.preventDefault();
      if (e.target.id === 'kn-quote') saveQuote();
      else if (e.target.id === 'kn-settings') saveSettings(e.target);
    });
  }

  /** Start a quotation for a B2B opportunity. */
  window.kainQuoteFor = deal => {
    state.tab = 'quotes';
    state.quote = { ...newQuote(), customer_name: deal.company || deal.customer_name, customer_email: deal.customer_email || '', deal_id: deal.id };
    state.versions = [];
    switchView('calculator');
  };
  window.kainOpenQuote = id => { state.tab = 'quotes'; switchView('calculator'); openQuote(id); };

  window.initCalculator = () => {
    if (!bound) bind();
    load();
  };
})();
