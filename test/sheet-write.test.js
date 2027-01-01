'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { append, suggest } = require('../server/services/sheet-write');

// a stand-in for the Sheets API that records what would be written
function fake(values, rowCount = 1000) {
  const calls = [];
  const properties = title => ({ properties: { title, sheetId: title.length, gridProperties: { rowCount } } });
  return { calls, spreadsheets: {
    get: async () => ({ data: { sheets: [properties('PAJAMOS 2026'), properties('IŠLAIDOS 2026')] } }),
    batchUpdate: async r => calls.push(['format', r.requestBody.requests]),
    values: {
      get: async () => ({ data: { values } }),
      batchUpdate: async r => calls.push(['values', r.requestBody]),
    },
  } };
}

const HEAD = ['TRANSAKCIJOS DATA', 'SUMA', 'TIPAS', 'SF', 'PASTABA'];
const entry = (id, date, cents = 1299) => ({ id, direction: 'expenses', date, cents, type: 'B2B PASLAUGOS', note: '=HOSTINGER' });

test('writes only below the last entry and never the SF column', async () => {
  // rows that hold nothing but an unticked checkbox are empty
  const api = fake([HEAD, [46027, 10, 'KITA', true, ''], ['', '', '', false], ['', '', '', false]]);
  const done = await append([entry(2, '2026-12-14'), entry(1, '2026-12-11')], api, 'x');
  assert.deepEqual(done, [{ id: 1, tab: 'IŠLAIDOS 2026', row: 3 }, { id: 2, tab: 'IŠLAIDOS 2026', row: 4 }]);
  const written = api.calls.find(c => c[0] === 'values')[1];
  assert.equal(written.valueInputOption, 'RAW');
  assert.deepEqual(written.data.map(d => d.range), ["'IŠLAIDOS 2026'!A3:C4", "'IŠLAIDOS 2026'!E3:E4"]);
  assert.deepEqual(written.data[0].values[0], [46367, 12.99, 'B2B PASLAUGOS']);
  assert.ok(api.calls[0][1].every(r => r.copyPaste && r.copyPaste.destination.startRowIndex === 2));
});

test('stops before writing when the year has no tab or the columns moved', async () => {
  const api = fake([HEAD]);
  await assert.rejects(append([entry(1, '2027-01-02')], api, 'x'), /IŠLAIDOS 2027/);
  await assert.rejects(append([entry(1, '2026-12-11')], fake([['DATA', 'TIPAS', 'SUMA']]), 'x'), /stulpeliai/);
  assert.equal(api.calls.length, 0);
});

test('suggests from earlier records and otherwise says nothing', () => {
  const t = (counterparty, cents = -999) => ({ counterparty, description: counterparty, amount_cents: cents });
  const context = { categories: ['B2B PASLAUGOS', 'KURAS'], rows: [{ note: 'HOSTINGER', type: 'B2B PASLAUGOS' }, { note: 'sau', type: 'KURAS' }], written: [] };
  assert.deepEqual(suggest(t('Hostinger'), context), { type: 'B2B PASLAUGOS', note: 'HOSTINGER' });
  assert.deepEqual(suggest(t('Sausainiai'), context), { type: '', note: '' });
  context.written = [{ counterparty: 'Viada', type: 'KURAS', note: 'dyzelis', amount_cents: -100 }];
  assert.deepEqual(suggest(t('VIADA'), context), { type: 'KURAS', note: 'dyzelis' });
});
