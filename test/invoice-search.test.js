'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const imapflow = require('imapflow');

/** A one-page PDF holding the given line of text. */
function pdf(line) {
  const content = `BT /F1 12 Tf 40 700 Td (${line}) Tj ET`;
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', `<</Length ${content.length}>>stream\n${content}\nendstream`];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${out}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
}

const files = { 1: pdf('Meta Platforms receipt total 109.00'), 2: pdf('Dentist invoice total 55.00') };
const opened = [];

// stands in for the mail server
imapflow.ImapFlow = class {
  constructor() { this.capabilities = new Map([['X-GM-EXT-1', true]]); }
  on() {}
  async connect() {}
  async logout() {}
  async list() { return [{ path: '[Gmail]/All Mail', specialUse: '\\All' }]; }
  async getMailboxLock(path, options) { opened.push([path, options.readOnly]); return { release() {} }; }
  async search() { return [1, 2]; }
  async *fetch() {
    for (const uid of [1, 2]) {
      yield { uid, internalDate: new Date('2026-12-16T10:00:00Z'), envelope: { from: [{ address: 'x@example.com' }], subject: 'Dokumentas' },
        bodyStructure: { type: 'multipart/mixed', childNodes: [{ part: '2', type: 'application/pdf', size: 500, dispositionParameters: { filename: `${uid}.pdf` } }] } };
    }
  }
  async download(uid) { return { content: (async function* () { yield files[uid]; })() }; }
};

test('keeps only the attachments that belong to a payment', async () => {
  process.env.ACCOUNTING_MAIL_USER = 'owner@example.com';
  process.env.ACCOUNTING_MAIL_PASSWORD = 'test only';
  delete process.env.BLOOM_LT_MAIL_PASSWORD;
  const invoices = require('../server/services/invoice-search');
  const imported = db.prepare("INSERT INTO bank_imports (filename, sha256, row_count, checks, skipped) VALUES ('a.csv', 'x', 1, '{}', '[]')").run().lastInsertRowid;
  const tx = db.prepare(`INSERT INTO bank_transactions (import_id, dedupe_key, account, booked_date, amount_cents, currency, counterparty)
    VALUES (?, 'k', 'Main', '2026-12-16', -10900, 'EUR', 'Facebk *abc123')`).run(imported).lastInsertRowid;

  assert.ok(invoices.start('2026-12'));
  while (invoices.status().running) await new Promise(r => setTimeout(r, 50));

  assert.deepEqual(invoices.status().errors, []);
  assert.deepEqual([invoices.status().seen, invoices.status().kept], [2, 1]);
  assert.deepEqual(opened, [['[Gmail]/All Mail', true]]);
  assert.deepEqual(db.prepare('SELECT filename, source FROM bank_documents').all(), [{ filename: '1.pdf', source: 'asmeninis' }]);
  assert.deepEqual(db.prepare('SELECT transaction_id, confidence, status FROM bank_matches').all(), [{ transaction_id: tx, confidence: 'aukšta', status: 'suggested' }]);
});

test('uses the login already saved for the same address', () => {
  delete process.env.ACCOUNTING_MAIL_PASSWORD;
  const invoices = require('../server/services/invoice-search');
  assert.equal(invoices.sources()[0].configured, false);
  db.prepare("INSERT INTO outreach_warmup_seeds (email, provider, imap_pass) VALUES ('Owner@example.com', 'gmail', 'test only')").run();
  assert.equal(invoices.sources()[0].configured, true);
});
