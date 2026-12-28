'use strict';

// One catalogue across the shops. Listings are read from each shop (never written
// back); products group them; costs are kept as dated versions, excluding VAT.
const db = require('../database');
const fx = require('./fx');
const { stores, shopGet } = require('./woocommerce');

const SIZE_ATTR = /(dydis|size|st[øo]rrelse|gr(ö|oe)(ß|ss)e|formaat|format|afmeting|taille|izm[ēe]r|storlek)/i;
const FRAME_ATTR = /(r[eė]mel|ramme|rahmen|frame|lijst|kleur|cadre|couleur|r[āa]mj)/i;
const GIFT = /dovan|gavekort|gutschein|cadeaubon|carte cadeau|gift.?card|kupon/i;
const FLOWERS = /g[ėe]li[ųu]|blomst|blume|bloemen|fleurs|flower/i;
const WALL = /paveiksl|mosv[æa]g|moosbild|schilderij|tableau|moss (wall|art|painting)/i;
const MOSS = /saman|mos|moos|mousse|lichen|hjortebregne/i;
const BALL = /kupstin|pude|kugel|bolmos|boule|ball moss/i;
const DESIGN = /bonsai|medis|livets tr|levensboom|arbre de vie|lebensbaum|mandala/i;
const UNIQUE_CATEGORY = /vienetin|uniek|unique|einzelst|klar til/i;
const MODEL_LABEL = { ball: 'Kupstinės samanos', mix: 'Mišrios samanos', trio: 'Trio rinkinys', unique: 'Vienetinis kūrinys', flowers: 'Dirbtinės gėlės', material: 'Samanos (medžiaga)', other: 'Kita' };
const STANDARD = ['ball', 'mix', 'trio'];

/** "⌀40cm", "Ø 40 cm" → "ø40"; "60x90" → "90×60"; anything else → "" */
function sizeKey(text) {
  const s = String(text || '');
  const round = s.match(/[ø⌀Ø]\s*(\d{2,3})/) || s.match(/^o(\d{2,3})\s*cm$/i);
  if (round) return `ø${round[1]}`;
  const rect = s.match(/(\d{2,3})\s*[x×X]\s*(\d{2,3})/);
  if (!rect) return '';
  const [a, b] = [Number(rect[1]), Number(rect[2])].sort((x, y) => y - x);
  return `${a}×${b}`;
}

/** Which catalogue product a shop listing belongs to; null for gift cards. */
function classify({ wc_id, name, size, categories = '' }) {
  if (GIFT.test(name)) return null;
  const dims = sizeKey(size) || sizeKey(name);
  const own = (model, label) => ({ key: `${model}:${wc_id}`, model, size: dims, label });
  if (FLOWERS.test(name)) return own('flowers', name);
  if (!WALL.test(name)) return MOSS.test(name) ? own('material', name) : own('other', name);
  if (DESIGN.test(name) || UNIQUE_CATEGORY.test(categories)) return own('unique', name);
  if (/trio|drie ronde|trois tableaux|drei runde/i.test(name)) return { key: 'trio', model: 'trio', size: '', label: 'Trio rinkinys (ø50, ø40, ø30 cm)' };
  if (!dims) return own('other', name);
  const model = BALL.test(name) ? 'ball' : 'mix';
  return { key: `${model}:${dims}`, model, size: dims, label: `${dims} cm — ${MODEL_LABEL[model].toLowerCase()}` };
}

function ensureProduct(c) {
  db.prepare('INSERT OR IGNORE INTO catalog_products (key, name, model, size) VALUES (?, ?, ?, ?)').run(c.key, c.label, c.model, c.size);
  return db.prepare('SELECT id FROM catalog_products WHERE key = ?').get(c.key).id;
}

/** The starting cost table that came with the CRM, carried over as the first version. */
function seedCosts() {
  const rows = db.prepare("SELECT * FROM products ORDER BY store = 'LT' DESC, id").all();
  for (const p of rows) {
    const trio = /trio/i.test(p.sku);
    const model = trio ? 'trio' : /mix/i.test(p.sku) ? 'mix' : 'ball';
    const size = trio ? '' : sizeKey(p.name);
    if (!trio && !size) continue;
    const id = ensureProduct({ key: trio ? 'trio' : `${model}:${size}`, model, size,
      label: trio ? 'Trio rinkinys (ø50, ø40, ø30 cm)' : `${size} cm — ${MODEL_LABEL[model].toLowerCase()}` });
    if (db.prepare('SELECT 1 FROM cost_versions WHERE product_id = ?').get(id)) continue;
    db.prepare('INSERT INTO cost_versions (product_id, frame_cost, moss_cost, extras_cost, source) VALUES (?, ?, ?, ?, ?)')
      .run(id, p.frame_cost || 0, p.moss_cost || 0, p.extras_cost || 0, 'seed');
  }
}

const rateFor = (taxes, label) => {
  const hit = taxes.find(t => t.country === label) || taxes.find(t => !t.country);
  return hit ? Number(hit.rate) : null;
};

/** Read one shop's published products and variations. */
async function fetchStore(store, get = path => shopGet(store, path)) {
  const [inclusive, currency, taxes] = await Promise.all([
    get('settings/tax/woocommerce_prices_include_tax'),
    get('settings/general/woocommerce_currency'),
    get('taxes?per_page=100'),
  ]);
  const shop = { includes: inclusive.value === 'yes', currency: currency.value || 'EUR', rate: rateFor(taxes, store.label) };
  const all = async path => {
    const out = [];
    for (let page = 1; page <= 20; page++) {
      const batch = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out;
  };
  const listings = [];
  for (const p of await all('products?status=publish')) {
    const base = {
      wc_id: p.id, name: p.name, url: p.permalink || '', image: p.images?.[0]?.src || '',
      categories: (p.categories || []).map(c => c.name).join(' / '),
      price_includes_tax: shop.includes ? 1 : 0, currency: shop.currency,
      tax_rate: p.tax_status === 'none' ? 0 : shop.rate,
    };
    const variations = p.type === 'variable' ? await all(`products/${p.id}/variations`) : [null];
    for (const v of variations) {
      const attrs = v?.attributes || [];
      const price = parseFloat((v || p).price);
      listings.push({
        ...base,
        variation_id: v?.id || 0,
        variant: attrs.map(a => a.option).join(', '),
        size: attrs.find(a => SIZE_ATTR.test(a.name))?.option || '',
        frame: attrs.find(a => FRAME_ATTR.test(a.name))?.option || '',
        price: Number.isFinite(price) ? price : null,
        stock_status: (v || p).stock_status || '',
        sku: (v || p).sku || '',
        image: v?.image?.src || base.image,
      });
    }
  }
  return listings;
}

/** Store what a shop returned. A listing that disappeared is kept and marked gone. */
const save = db.transaction((storeId, listings) => {
  db.prepare("UPDATE catalog_listings SET status = 'gone' WHERE store_id = ?").run(storeId);
  const upsert = db.prepare(`
    INSERT INTO catalog_listings (store_id, wc_id, variation_id, name, variant, size, frame, price, currency,
      price_includes_tax, tax_rate, stock_status, status, image, url, sku, categories, product_id, synced_at)
    VALUES (@store_id, @wc_id, @variation_id, @name, @variant, @size, @frame, @price, @currency,
      @price_includes_tax, @tax_rate, @stock_status, 'live', @image, @url, @sku, @categories, @product_id, datetime('now'))
    ON CONFLICT(store_id, wc_id, variation_id) DO UPDATE SET
      name = excluded.name, variant = excluded.variant, size = excluded.size, frame = excluded.frame,
      price = excluded.price, currency = excluded.currency, price_includes_tax = excluded.price_includes_tax,
      tax_rate = excluded.tax_rate, stock_status = excluded.stock_status, status = 'live', image = excluded.image,
      url = excluded.url, sku = excluded.sku, categories = excluded.categories, synced_at = excluded.synced_at,
      product_id = CASE WHEN catalog_listings.manual = 1 THEN catalog_listings.product_id ELSE excluded.product_id END
  `);
  for (const l of listings) {
    const c = classify(l);
    if (c) upsert.run({ ...l, store_id: storeId, product_id: ensureProduct(c) });
  }
});

async function sync() {
  const results = {};
  for (const store of stores) {
    if (!store.url || !store.key || !store.secret) { results[store.id] = 'neprijungta'; continue; }
    try {
      const listings = await fetchStore(store);
      save(store.id, listings);
      results[store.id] = listings.length;
    } catch (err) {
      console.error(`[catalog] ${store.id} failed: ${err.message}`);
      results[store.id] = 'klaida';
    }
  }
  return results;
}

const round2 = n => (n == null ? null : Math.round(n * 100) / 100);

/** A shop price split into net and gross, and in euros. No configured tax means none is charged. */
function priceOf(l, dkkRate) {
  if (l.price == null) return { net: null, gross: null, netEUR: null };
  const k = 1 + (l.tax_rate || 0) / 100;
  const net = l.price_includes_tax ? l.price / k : l.price;
  const gross = l.price_includes_tax ? l.price : l.price * k;
  return { net: round2(net), gross: round2(gross), netEUR: round2(fx.toEur(net, l.currency, dkkRate)) };
}

/** Units and revenue without VAT per listing over the last year. */
function sales(dkkRate) {
  const out = new Map();
  const rows = db.prepare(`SELECT store_id, currency, date_created, data FROM orders_cache
    WHERE date_created > datetime('now', '-365 days') AND status IN ('processing', 'completed')`).all();
  for (const row of rows) {
    let order;
    try { order = JSON.parse(row.data); } catch { continue; }
    for (const item of order.line_items || []) {
      const key = `${row.store_id}:${item.product_id}:${item.variation_id || 0}`;
      const entry = out.get(key) || { units: 0, revenue: 0 };
      entry.units += item.quantity || 1;
      entry.revenue += fx.toEur(parseFloat(item.total) || 0, row.currency, dkkRate, row.date_created) ?? 0;
      out.set(key, entry);
    }
  }
  return out;
}

const margin = (netEUR, cost) => (netEUR > 0 && cost != null ? Math.round((netEUR - cost) / netEUR * 1000) / 10 : null);

function list({ dkkRate = fx.currentRate() } = {}) {
  const sold = sales(dkkRate);
  const versions = new Map();
  for (const v of db.prepare('SELECT * FROM cost_versions ORDER BY id').all()) {
    const all = versions.get(v.product_id) || [];
    all.unshift({ ...v, total: round2(v.frame_cost + v.moss_cost + v.extras_cost) });
    versions.set(v.product_id, all);
  }
  const listings = new Map();
  for (const l of db.prepare('SELECT * FROM catalog_listings ORDER BY store_id, price').all()) {
    const all = listings.get(l.product_id) || [];
    all.push(l);
    listings.set(l.product_id, all);
  }

  const products = db.prepare('SELECT * FROM catalog_products').all().map(p => {
    const history = versions.get(p.id) || [];
    const cost = history[0]?.total ?? null;
    const rows = (listings.get(p.id) || []).map(l => {
      const price = priceOf(l, dkkRate);
      const s = sold.get(`${l.store_id}:${l.wc_id}:${l.variation_id}`) || { units: 0, revenue: 0 };
      return { ...l, ...price, profit: price.netEUR != null && cost != null ? round2(price.netEUR - cost) : null,
        margin: margin(price.netEUR, cost), units: s.units, revenue: round2(s.revenue) };
    });
    const live = rows.filter(r => r.status === 'live');
    const margins = live.map(r => r.margin).filter(m => m != null);
    const prices = live.map(r => r.netEUR).filter(n => n != null);
    return {
      ...p,
      model_label: MODEL_LABEL[p.model] || p.model,
      shape: p.size.startsWith('ø') ? 'round' : p.size ? 'rect' : '',
      standard: STANDARD.includes(p.model),
      image: (live.find(r => r.image) || rows.find(r => r.image))?.image || '',
      stores: [...new Set(live.map(r => r.store_id))],
      cost, history, listings: rows,
      price_min: prices.length ? Math.min(...prices) : null,
      price_max: prices.length ? Math.max(...prices) : null,
      margin_min: margins.length ? Math.min(...margins) : null,
      margin_max: margins.length ? Math.max(...margins) : null,
      margin_avg: margins.length ? Math.round(margins.reduce((a, b) => a + b, 0) / margins.length * 10) / 10 : null,
      in_stock: live.some(r => r.stock_status === 'instock'),
      units: rows.reduce((n, r) => n + r.units, 0),
      revenue: round2(rows.reduce((n, r) => n + r.revenue, 0)),
    };
  });

  const shops = stores.map(s => {
    const l = db.prepare("SELECT tax_rate, price_includes_tax, currency, MAX(synced_at) AS synced_at, COUNT(*) AS n FROM catalog_listings WHERE store_id = ? AND status = 'live' AND tax_rate IS NOT 0").get(s.id);
    return { id: s.id, name: s.name, label: s.label, connected: !!(s.url && s.key && s.secret),
      listings: l.n, synced_at: l.synced_at, tax_rate: l.n ? l.tax_rate : null, includes_tax: !!l.price_includes_tax, currency: l.currency };
  });

  // a product nobody lists and nobody costed has nothing to show
  return { products: products.filter(p => p.listings.length || p.history.length), stores: shops };
}

module.exports = { classify, sizeKey, seedCosts, fetchStore, save, sync, list, priceOf, ensureProduct, MODEL_LABEL };
