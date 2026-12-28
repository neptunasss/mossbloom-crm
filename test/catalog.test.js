'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const catalog = require('../server/services/catalog');
const { stores } = require('../server/services/woocommerce');

catalog.seedCosts();

const listing = (extra = {}) => ({
  wc_id: 8393, variation_id: 1, name: 'Apvalus stabilizuotų samanų paveikslas', variant: '⌀50cm, Juoda', size: '⌀50cm', frame: 'Juoda',
  price: 100, currency: 'EUR', price_includes_tax: 0, tax_rate: 21, stock_status: 'instock', image: '', url: '', sku: '', categories: '', ...extra,
});
const product = key => catalog.list({ dkkRate: 7.46 }).products.find(p => p.key === key);

test('the same design groups across shops by size and moss, and gift cards are left out', () => {
  assert.equal(catalog.classify(listing()).key, 'mix:ø50');
  assert.equal(catalog.classify(listing({ name: 'Rundt stabiliseret mosvæg - pude mos', size: 'ø50cm' })).key, 'ball:ø50');
  assert.equal(catalog.classify(listing({ name: 'Mosschilderij 60 × 90 cm', size: '' })).key, 'mix:90×60');
  assert.equal(catalog.classify(listing({ name: 'Ensemble de trois tableaux végétaux ronds (Ø 50, 40)' })).key, 'trio');
  assert.equal(catalog.classify(listing({ name: 'Uniek mosschilderij 120 × 30 cm', categories: 'Unieke werken' })).model, 'unique');
  assert.equal(catalog.classify(listing({ name: 'Platmos', size: '' })).model, 'material');
  assert.equal(catalog.classify(listing({ name: 'BLOOM dovanų kuponas' })), null);
});

test('margin is worked out without VAT whether or not the shop price includes it', () => {
  catalog.save('bloom_lt', [listing()]);
  catalog.save('mossbloom_nl', [listing({ price: 121, price_includes_tax: 1 })]);
  catalog.save('mossbloom_de', [listing({ price: 100, tax_rate: null })]);
  const p = product('mix:ø50');
  const by = Object.fromEntries(p.listings.map(l => [l.store_id, l]));
  assert.equal(p.cost, 84.01);
  assert.equal(by.bloom_lt.gross, 121);
  assert.equal(by.mossbloom_nl.net, 100);
  assert.equal(by.mossbloom_de.gross, 100);
  for (const l of p.listings) assert.equal(l.margin, 16);
});

test('a manual link and a vanished listing both survive the next sync', () => {
  const other = product('mix:ø50').id;
  const target = catalog.ensureProduct({ key: 'ball:ø50', model: 'ball', size: 'ø50', label: 'ø50' });
  db.prepare("UPDATE catalog_listings SET product_id = ?, manual = 1 WHERE store_id = 'bloom_lt'").run(target);
  catalog.save('bloom_lt', [listing()]);
  catalog.save('mossbloom_nl', []);
  assert.equal(product('ball:ø50').listings[0].store_id, 'bloom_lt');
  assert.equal(db.prepare("SELECT product_id p, status s FROM catalog_listings WHERE store_id = 'mossbloom_nl'").get().s, 'gone');
  assert.ok(other);
});

test('seeding twice adds no second cost version', () => {
  const count = () => db.prepare('SELECT COUNT(*) c FROM cost_versions').get().c;
  const before = count();
  catalog.seedCosts();
  assert.equal(count(), before);
});

test('a shop is read with its own tax setting, currency and variations', async () => {
  const answers = {
    'settings/tax/woocommerce_prices_include_tax': { value: 'no' },
    'settings/general/woocommerce_currency': { value: 'DKK' },
    'taxes?per_page=100': [{ country: 'DK', rate: '21.0000' }],
    'products?status=publish&per_page=100&page=1': [{ id: 1, name: 'Rund mosvæg', type: 'variable', tax_status: 'taxable', images: [], categories: [] }],
    'products/1/variations?per_page=100&page=1': [{ id: 2, price: '1000', stock_status: 'instock', attributes: [{ name: 'Størrelse', option: 'ø50cm' }, { name: 'Rammens farve', option: 'Sort' }] }],
  };
  const [l] = await catalog.fetchStore(stores.find(s => s.id === 'mossbloom_dk'), async p => answers[p]);
  assert.deepEqual([l.size, l.frame, l.currency, l.tax_rate, l.price], ['ø50cm', 'Sort', 'DKK', 21, 1000]);
});
