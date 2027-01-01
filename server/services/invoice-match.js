'use strict';

// Which documents could belong to a bank transaction, and why.
const { fold } = require('./invoice-read');

const DAY = 86400000;
const GENERIC = new Set(['uab', 'mb', 'as', 'ab', 'vsi', 'ltd', 'gmbh', 'inc', 'llc', 'oy', 'sia', 'the', 'and', 'for', 'www', 'com', 'money', 'added', 'from', 'payment', 'transfer', 'fee', 'plan']);

/** The words that identify the other party: "Facebk *756p9l2hd4" → facebk. */
const nameWords = name => fold(name).split(/[^a-z0-9]+/).filter(w => w.length > 2 && !GENERIC.has(w) && !/\d/.test(w));
const ALIASES = { facebk: ['facebook', 'meta platforms'], maksekeskus: ['makecommerce'], europiniu: ['europiniu korteliu'] };

function names(transaction, document) {
  const hay = fold(`${document.text} ${document.mail_from} ${document.mail_subject} ${document.filename}`);
  return nameWords(transaction.counterparty).flatMap(w => [w, ...(ALIASES[w] || [])]).some(w => hay.includes(w));
}

const daysFrom = (transaction, document) => (document.mail_date ? Math.abs(Date.parse(document.mail_date) - Date.parse(transaction.booked_date)) / DAY : 999);

function score(transaction, document) {
  const named = names(transaction, document);
  const days = daysFrom(transaction, document);
  let points = (named ? 40 : 0) + (document.invoice ? 10 : 0) - (document.proforma ? 15 : 0);
  points += days <= 7 ? 20 : days <= 45 ? 10 : 0;
  // the total of an invoice is usually the largest figure on it
  if (Math.max(...document.amounts) === Math.abs(transaction.amount_cents)) points += 10;
  return { document, named, points };
}

const why = ({ named, document }, transaction) => [
  'sutampa suma', named ? `minima „${transaction.counterparty}“` : 'kita šalis dokumente nerasta',
  document.mail_date ? `gauta ${document.mail_date.slice(0, 10)}` : '', document.proforma ? 'išankstinė sąskaita' : '',
].filter(Boolean).join(', ');

/**
 * @returns [{ document_id, confidence: 'aukšta'|'žema', reason }] best first.
 * A payment may also cover two invoices of the same party.
 */
function candidates(transaction, documents) {
  const cents = Math.abs(transaction.amount_cents);
  const within = documents.filter(d => daysFrom(transaction, d) <= 75 || !d.mail_date);
  // a card payment abroad is invoiced in the original currency
  const figures = [cents, transaction.orig_cents && transaction.orig_currency !== transaction.currency ? Math.abs(transaction.orig_cents) : cents];
  const single = within.filter(d => figures.some(f => d.amounts.includes(f))).map(d => score(transaction, d)).sort((a, b) => b.points - a.points);
  if (single.length) {
    return single.slice(0, 4).map(s => ({
      document_id: s.document.id,
      confidence: s.named && s.document.invoice && !s.document.proforma ? 'aukšta' : 'žema',
      reason: why(s, transaction),
    }));
  }
  const own = within.filter(d => d.invoice && !d.proforma && names(transaction, d));
  for (let i = 0; i < own.length; i++) {
    for (let j = i + 1; j < own.length; j++) {
      const totals = [own[i], own[j]].map(d => Math.max(...d.amounts));
      if (totals[0] + totals[1] !== cents) continue;
      return [own[i], own[j]].map((d, n) => ({ document_id: d.id, confidence: 'žema', reason: `dvi sąskaitos kartu sudaro sumą (${(totals[n] / 100).toFixed(2)} €)` }));
    }
  }
  return [];
}

module.exports = { candidates, nameWords };
