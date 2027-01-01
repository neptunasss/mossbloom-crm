'use strict';

const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const s = require('../server/services/statements');
const { allowed } = require('../server/services/permissions');

const HEAD = 'Date started (UTC),Date completed (UTC),ID,Type,State,Description,Reference,Payer,Card number,Orig currency,Orig amount,Payment currency,Amount,Total amount,Fee,Balance,Account';
// newest first, as the bank lists them; amounts are invented
const CSV = [HEAD,
  '2027-01-05,2027-01-06,c3,CARD_PAYMENT,COMPLETED,Hostinger,,Card Holder,1234,USD,-14.00,EUR,-12.99,-12.99,0.00,174.01,Main',
  '2027-01-04,2027-01-04,b2,TOPUP,COMPLETED,Money added from MAKECOMMERCE,PO-1,,,EUR,200.00,EUR,200.00,200.00,0.00,187.00,Main',
  '2027-01-03,2027-01-03,a1,FEE,COMPLETED,Basic plan fee,,,,EUR,-10.00,EUR,-10.00,-10.00,0.00,-13.00,Main',
  '2027-01-03,,d4,CARD_PAYMENT,DECLINED,Shop,,Card Holder,1234,EUR,-5.00,EUR,-5.00,-5.00,0.00,,Main',
  '2027-01-02,2027-01-02,e5,TRANSFER,COMPLETED,"To Frames, UAB",INV-7,,,EUR,-3.00,EUR,-3.00,-3.00,0.00,-3.00,Main',
].join('\n');

test('reads a bank export, keeps every row and checks the balances', () => {
  const { transactions, skipped, checks } = s.parseStatement(Buffer.from(CSV), 'x.csv');
  assert.equal(transactions.length, 4);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].reason, /DECLINED/);
  // the card holder is not the counterparty
  assert.equal(transactions[0].counterparty, 'Hostinger');
  assert.equal(transactions[3].counterparty, 'Frames, UAB');
  assert.equal(transactions[0].orig_currency, 'USD');
  assert.deepEqual([checks.total_in, checks.total_out], [20000, 2599]);
  assert.deepEqual(checks.balances[0], { account: 'Main EUR', ok: true, gaps: 0, opening: 0, closing: 17401 });
  const broken = s.parseStatement(Buffer.from(CSV.replace(',200.00,200.00,', ',150.00,150.00,')), 'x.csv');
  assert.equal(broken.checks.balances[0].ok, false);
});

test('the same payment twice stays two; the same statement twice adds nothing', () => {
  const csv = Buffer.from('Data;Suma;Paskirtis\n2027-01-05;-9,99;Reklama\n2027-01-05;-9,99;Reklama\n');
  const keys = s.parseStatement(csv, 'a.csv').transactions.map(t => t.dedupe_key);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(s.parseStatement(csv, 'b.csv').transactions.map(t => t.dedupe_key), keys);
  assert.equal(s.toCents('1 234,56'), 123456);
  assert.equal(s.toCents('-1,234.5'), -123450);
  assert.equal(s.toCents('n/a'), null);
});

test('reads an xlsx export', () => {
  const files = {
    'xl/sharedStrings.xml': '<sst><si><t>Data</t></si><si><t>Suma</t></si><si><t>Paskirtis</t></si><si><t>Dažai &amp; klijai</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'
      + '<row r="2"><c r="A2"><v>46027</v></c><c r="B2"><v>-5.5</v></c><c r="C2" t="s"><v>3</v></c></row></sheetData>',
  };
  const locals = [], central = [];
  let offset = 0;
  for (const [name, xml] of Object.entries(files)) {
    const data = zlib.deflateRawSync(Buffer.from(xml));
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), data); central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(2, 10); end.writeUInt32LE(offset, 16);
  const [t] = s.parseStatement(Buffer.concat([...locals, ...central, end]), 'x.xlsx').transactions;
  assert.deepEqual([t.booked_date, t.amount_cents, t.description], ['2026-01-05', -550, 'Dažai & klijai']);
});

test('one spreadsheet row answers for one transaction only', () => {
  const t = (id, date, cents) => ({ id, booked_date: date, amount_cents: cents });
  const row = { date: '2027-01-06', cents: 999 };
  const found = s.matchSheet([t(1, '2027-01-04', -999), t(2, '2027-01-06', -999), t(3, '2027-01-06', 999)], { income: [], expenses: [row] });
  assert.deepEqual([...found.keys()], [2]);
});

test('bookkeeping is for the owner and accounting', () => {
  for (const role of ['owner', 'accounting']) assert.ok(allowed(role, 'POST', '/api/bookkeeping/import'), role);
  for (const role of ['manager', 'support', 'production']) assert.ok(!allowed(role, 'GET', '/api/bookkeeping'), role);
});
