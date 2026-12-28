// Single list of WooCommerce stores, used by both the server (require) and the browser.
(function (stores) {
  if (typeof module !== 'undefined' && module.exports) module.exports = stores;
  else window.STORE_LIST = stores;
})([
  { id: 'bloom_lt',     name: 'bloom.lt',     label: 'LT', country: 'Lithuania',   flag: '🇱🇹', color: '#2ea043', emoji: '🟢', env: 'BLOOM_LT',     mailbox: 'info@bloom.lt' },
  { id: 'mossbloom_dk', name: 'mossbloom.dk', label: 'DK', country: 'Denmark',     flag: '🇩🇰', color: '#1f6feb', emoji: '🔵', env: 'MOSSBLOOM_DK', mailbox: 'info@mossbloom.dk' },
  { id: 'mossbloom_de', name: 'mossbloom.de', label: 'DE', country: 'Germany',     flag: '🇩🇪', color: '#da3633', emoji: '🔴', env: 'MOSSBLOOM_DE', mailbox: 'info@mossbloom.de' },
  { id: 'mossbloom_nl', name: 'mossbloom.nl', label: 'NL', country: 'Netherlands', flag: '🇳🇱', color: '#d97706', emoji: '🟠', env: 'MOSSBLOOM_NL', mailbox: 'info@mossbloom.nl' },
  { id: 'mossbloom_fr', name: 'mossbloom.fr', label: 'FR', country: 'France',      flag: '🇫🇷', color: '#db2777', emoji: '🟣', env: 'MOSSBLOOM_FR', mailbox: 'info@mossbloom.fr' },
  { id: 'mossbloom_lv', name: 'mossbloom.lv', label: 'LV', country: 'Latvia',      flag: '🇱🇻', color: '#0891b2', emoji: '🟤', env: 'MOSSBLOOM_LV', mailbox: 'info@mossbloom.lv' },
  { id: 'mossbloom_se', name: 'mossbloom.se', label: 'SE', country: 'Sweden',      flag: '🇸🇪', color: '#eab308', emoji: '🟡', env: 'MOSSBLOOM_SE', mailbox: 'info@mossbloom.se' },
]);
