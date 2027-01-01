'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { read } = require('../server/services/invoice-read');
const { candidates } = require('../server/services/invoice-match');

// invented documents
const doc = (id, text, extra = {}) => ({ id, text, mail_from: '', mail_subject: '', filename: '', mail_date: '2026-12-16', ...read(text), ...extra });
const tx = (cents, counterparty) => ({ amount_cents: cents, counterparty, booked_date: '2026-12-16' });

test('reads totals, number and kind from invoice text', () => {
  const d = read('PVM sąskaita faktūra Serija ABC Nr. 000123\nData 2026.12.01\nSuma 1 000,00 PVM 210,00 Iš viso 1.210,00 EUR, 2026-12-31');
  assert.deepEqual(d.amounts, [100000, 21000, 121000]);
  assert.equal(d.number, '000123');
  assert.ok(d.invoice && !d.proforma);
  assert.ok(read('Išankstinė sąskaita Nr. 5').proforma);
});

test('prefers the named final invoice and explains itself', () => {
  const found = candidates(tx(-10900, 'Facebk *mm5njhjgd4'), [
    doc(1, 'Invoice 5 total 109.00 Other Shop'),
    doc(2, 'Meta Platforms receipt total 109.00'),
    doc(3, 'Meta Platforms pro forma total 109.00'),
  ]);
  assert.equal(found[0].document_id, 2);
  assert.equal(found[0].confidence, 'aukšta');
  assert.match(found[0].reason, /sutampa suma/);
  assert.equal(found.find(f => f.document_id === 1).confidence, 'žema');
});

test('finds two invoices of one supplier paid together, and otherwise nothing', () => {
  const documents = [doc(1, 'Frames invoice total 40,00'), doc(2, 'Frames invoice total 2,50')];
  assert.deepEqual(candidates(tx(-4250, 'UAB Frames'), documents).map(f => f.document_id), [1, 2]);
  assert.deepEqual(candidates(tx(-9999, 'UAB Frames'), documents), []);
});

test('a payment in another currency is matched by its original amount', () => {
  const paid = { ...tx(-1299, 'Hostinger'), orig_cents: -1400, orig_currency: 'USD', currency: 'EUR' };
  assert.equal(candidates(paid, [doc(1, 'Hostinger invoice total USD 14.00')])[0].document_id, 1);
});
