'use strict';

// One view of every shop's connections, built from what the sync jobs record,
// plus a website availability check. Each connection has its own state.
const axios = require('axios');
const db = require('../database');
const STORES = require('../../public/js/stores');
const mail = require('./mail-config');

const FAILS_BEFORE_ALERT = 3;
const siteUrl = store => {
  const raw = (process.env[`${store.env}_URL`] || store.name).trim().replace(/^https?:\/\//i, '').replace(/\/$/, '');
  return `https://${raw}`;
};
const get = url => axios.get(url, { timeout: 20000, validateStatus: () => true, maxContentLength: 5e6 });

/** 401, 403 and 429 mean the site answered (bot protection); 404 and 5xx mean visitors get nothing. */
async function checkSites(fetch = get) {
  await Promise.all(STORES.map(async store => {
    let status = null;
    let error = null;
    const started = Date.now();
    try {
      status = (await fetch(siteUrl(store))).status;
      if (status >= 500 || status === 404) error = `HTTP ${status}`;
    } catch (err) { error = err.code || err.message; }
    db.prepare(`INSERT INTO site_checks (store_id, checked_at, status, ms, fails, last_ok, error)
      VALUES (@id, datetime('now'), @status, @ms, @fail, CASE WHEN @fail = 0 THEN datetime('now') END, @error)
      ON CONFLICT(store_id) DO UPDATE SET checked_at = datetime('now'), status = @status, ms = @ms,
        fails = CASE WHEN @fail = 0 THEN 0 ELSE fails + 1 END,
        last_ok = CASE WHEN @fail = 0 THEN datetime('now') ELSE last_ok END, error = @error`)
      .run({ id: store.id, status, ms: Date.now() - started, fail: error ? 1 : 0, error: error && String(error).slice(0, 200) });
  }));
}

/** A shop is watched once it is configured or has ever answered, so an unlaunched domain stays quiet. */
function downSites() {
  const rows = Object.fromEntries(db.prepare('SELECT * FROM site_checks').all().map(r => [r.store_id, r]));
  return STORES.filter(s => rows[s.id]?.fails >= FAILS_BEFORE_ALERT && (rows[s.id].last_ok || process.env[`${s.env}_URL`]))
    .map(s => ({ store: s, ...rows[s.id] }));
}

const at = v => (v ? Date.parse(v.includes('T') ? v : `${v.replace(' ', 'T')}Z`) : null);
const older = (v, minutes, now) => now - at(v) > minutes * 60000;
const check = (state, when = null, note = '') => ({ state, at: when ? new Date(at(when)).toISOString() : null, note });
const GOOGLE = ['ga4', 'search_console', 'google_ads', 'merchant'];

function storeStatus(store, now) {
  const missing = ['URL', 'KEY', 'SECRET'].map(k => `${store.env}_${k}`).filter(k => !process.env[k]);
  const site = db.prepare('SELECT * FROM site_checks WHERE store_id = ?').get(store.id);
  const last = db.prepare('SELECT status, error_message, synced_at FROM sync_log WHERE store_id = ? ORDER BY id DESC LIMIT 1').get(store.id);
  const good = db.prepare("SELECT synced_at FROM sync_log WHERE store_id = ? AND status = 'success' ORDER BY id DESC LIMIT 1").get(store.id);
  const orders = db.prepare('SELECT COUNT(*) c FROM orders_cache WHERE store_id = ?').get(store.id).c;
  const box = db.prepare('SELECT last_sync_at, last_error FROM inbox_mailboxes WHERE store_id = ?').get(store.id);
  const mailbox = mail.mailbox(store.id);

  const website = !site ? check('never') : !site.fails ? check('ok', site.checked_at, `${site.ms} ms`)
    : !site.last_ok && missing.length === 3 ? check('none', site.checked_at, 'Svetainė neatsako, parduotuvė neprijungta')
      : check(site.fails >= FAILS_BEFORE_ALERT ? 'failed' : 'stale', site.last_ok, `${site.error} · nepavyko ${site.fails} k.`);

  let api;
  let orderSync;
  if (missing.length) {
    api = check('none', null, `Trūksta: ${missing.join(', ')}`);
    orderSync = check('none', good?.synced_at);
  } else {
    api = !last ? check('never') : last.status === 'error' ? check('failed', last.synced_at, String(last.error_message || '').slice(0, 200))
      : check('ok', last.synced_at);
    orderSync = !good ? check('never') : older(good.synced_at, 60, now) ? check('stale', good.synced_at)
      : orders ? check('ok', good.synced_at, `${orders} užs.`) : check('empty', good.synced_at);
  }

  let email;
  let mailSync;
  if (!mailbox.configured) {
    email = check('none', null, `Trūksta: ${mailbox.passwordVar}`);
    mailSync = check('none', box?.last_sync_at);
  } else {
    email = box?.last_error ? check('failed', null, box.last_error.slice(0, 200)) : box?.last_sync_at ? check('ok', null, mailbox.address) : check('never');
    mailSync = !box?.last_sync_at ? check('never') : older(box.last_sync_at, 15, now) ? check('stale', box.last_sync_at) : check('ok', box.last_sync_at);
  }

  return {
    id: store.id, name: store.name, country: store.country, color: store.color, url: siteUrl(store),
    checks: { website, api, orders: orderSync, email, mail_sync: mailSync, ...Object.fromEntries(GOOGLE.map(k => [k, check('none', null, 'Integracija dar neprijungta')])) },
  };
}

const overview = (now = Date.now()) => STORES.map(s => storeStatus(s, now));

module.exports = { checkSites, downSites, overview };
