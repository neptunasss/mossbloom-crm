'use strict';

// Parduotuvės: each shop's connections, each with its own state.
(() => {
  const CHECKS = [['website', 'Svetainė'], ['api', 'WooCommerce API'], ['orders', 'Užsakymų sinchronizavimas'], ['email', 'El. paštas'], ['mail_sync', 'Laiškų sinchronizavimas'],
    ['ga4', 'GA4'], ['search_console', 'Search Console'], ['google_ads', 'Google Ads'], ['merchant', 'Merchant Center']];
  const STATES = { ok: ['good', 'Veikia'], empty: ['warn', 'Prijungta, užsakymų nėra'], none: ['', 'Nesukonfigūruota'], never: ['warn', 'Dar nesinchronizuota'],
    failed: ['bad', 'Nepavyko'], stale: ['warn', 'Duomenys pasenę'] };
  const $ = id => document.getElementById(id);
  const when = v => new Date(v).toLocaleString('lt-LT', { timeZone: 'Europe/Vilnius', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

  function row(key, label, c) {
    let [tone, text] = STATES[c.state];
    if (key === 'website' && c.state === 'never') text = 'Dar netikrinta';
    if (key === 'website' && c.state === 'stale') text = 'Neatsako';
    const detail = [c.at && when(c.at), c.note].filter(Boolean).join(' · ');
    return `<div class="st-row"><span>${label}</span><span class="gm-chip ${tone}">${text}</span>${detail ? `<small>${esc(detail)}</small>` : ''}</div>`;
  }

  function render(stores) {
    $('st-content').innerHTML = `<div class="st-grid">${stores.map(s => `<article class="st-card">
      <header><span class="st-dot" style="background:${s.color}"></span><h3>${esc(s.name)}</h3><a href="${esc(s.url)}" target="_blank" rel="noopener">Atidaryti</a></header>
      ${CHECKS.map(([key, label]) => row(key, label, s.checks[key])).join('')}
    </article>`).join('')}</div>`;
  }

  async function load(check) {
    const button = $('st-check');
    button.disabled = true;
    try {
      render((await api(check ? '/api/stores/check' : '/api/stores', check ? { method: 'POST' } : {})).stores);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  window.initStores = () => {
    $('st-check').onclick = () => load(true);
    load(false);
  };
})();
