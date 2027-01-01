'use strict';

// Bank statements: reading, identifying, checking and comparing them with the
// bookkeeping spreadsheet. Nothing here writes anywhere.
const crypto = require('crypto');
const { readXlsx } = require('./xlsx-read');

const fold = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// header names, best first
const COLUMNS = {
  date: ['date completed (utc)', 'date completed', 'completed date', 'booking date', 'operacijos data', 'data', 'date'],
  valueDate: ['date started (utc)', 'date started', 'value date', 'valiutavimo data'],
  id: ['id', 'transaction id', 'bank reference', 'archyvo nr', 'operacijos nr', 'operacijos numeris'],
  total: ['total amount'],
  amount: ['amount', 'suma'],
  fee: ['fee'],
  balance: ['balance', 'likutis'],
  currency: ['payment currency', 'currency', 'valiuta'],
  origAmount: ['orig amount', 'original amount'],
  origCurrency: ['orig currency', 'original currency'],
  counterparty: ['counterparty', 'beneficiary/payer', 'moketojas ar gavejas', 'moketojas/gavejas', 'gavejas', 'payer', 'name'],
  description: ['description', 'details', 'paskirtis', 'mokejimo paskirtis'],
  reference: ['reference', 'payment reference', 'imokos kodas'],
  account: ['account', 'saskaita'],
  state: ['state', 'status', 'busena'],
  type: ['type', 'tipas'],
  side: ['d/k', 'd / k', 'debit/credit', 'cr/dr'],
  card: ['card number'],
};

function parseCsv(text) {
  const head = text.slice(0, 4000).split(/\r?\n/)[0];
  const delimiter = [',', ';', '\t'].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function toRows(buffer, filename) {
  if (/\.xlsx$/i.test(filename)) return readXlsx(buffer);
  if (!/\.(csv|txt)$/i.test(filename)) throw new Error('Kol kas skaitomi CSV ir XLSX išrašai');
  let text = buffer.toString('utf8');
  if (text.includes('\uFFFD')) text = new TextDecoder('windows-1257').decode(buffer);
  return parseCsv(text.replace(/^\uFEFF/, ''));
}

function toDate(v) {
  if (typeof v === 'number') return v > 20000 && v < 80000 ? new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10) : null;
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})[-./](\d{2})[-./](\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

/** "1 234,56", "-1,234.56" or a number → cents; empty or unreadable → null */
function toCents(v) {
  if (typeof v === 'number') return Math.round(v * 100);
  let s = String(v ?? '').replace(/[\s\u00a0€]|EUR/g, '').replace('−', '-');
  if (!/^[+-]?[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const decimal = s.match(/[.,](?=\d{1,2}$)/);
  s = decimal ? `${s.slice(0, decimal.index).replace(/[.,]/g, '')}.${s.slice(decimal.index + 1)}` : s.replace(/[.,]/g, '');
  return Math.round(Number(s) * 100);
}

// Revolut puts the card holder in "Payer"; the merchant is in the description
const fromDescription = d => d.replace(/^(to|payment from|money added from|transfer from|transfer to)\s+/i, '').trim();

/**
 * @returns {{transactions: object[], skipped: {row, reason, text}[], checks: object}}
 * Every data row ends up in one of the two lists.
 */
function parseStatement(buffer, filename, { account = '' } = {}) {
  const rows = toRows(buffer, filename);
  const headerAt = rows.slice(0, 15).findIndex(r => {
    const h = r.map(fold);
    return COLUMNS.date.some(n => h.includes(n)) && [...COLUMNS.amount, ...COLUMNS.total].some(n => h.includes(n));
  });
  if (headerAt < 0) throw new Error('Neatpažinta lentelė: reikia datos ir sumos stulpelių');
  const header = rows[headerAt].map(fold);
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([key, names]) => [key, names.map(n => header.indexOf(n)).find(i => i >= 0) ?? -1]));
  const revolut = at.card >= 0 && header.includes('payer');
  const get = (row, key) => (at[key] >= 0 ? row[at[key]] ?? '' : '');
  const str = (row, key) => String(get(row, key)).trim();

  const transactions = [], skipped = [];
  rows.slice(headerAt + 1).forEach((row, i) => {
    if (!row.some(c => String(c ?? '').trim())) return;
    const skip = reason => skipped.push({ row: headerAt + i + 2, reason, text: row.filter(c => c !== '').join(' · ').slice(0, 200) });
    const state = fold(get(row, 'state'));
    if (/pending|declined|reverted|failed|cancel/.test(state)) return skip(`Neįvykdyta operacija (${str(row, 'state')})`);
    const date = toDate(get(row, 'date')) || toDate(get(row, 'valueDate'));
    let cents = toCents(get(row, 'total'));
    if (cents === null) {
      cents = toCents(get(row, 'amount'));
      // a separate fee column is not yet part of "Amount"
      if (cents !== null) cents -= Math.abs(toCents(get(row, 'fee')) || 0);
    }
    if (!date) return skip('Neperskaityta data');
    if (cents === null || cents === 0) return skip('Neperskaityta arba nulinė suma');
    const side = fold(get(row, 'side'));
    if (side) cents = /^(d|debit|dr)$/.test(side) ? -Math.abs(cents) : Math.abs(cents);
    const description = str(row, 'description');
    transactions.push({
      account: str(row, 'account') || account || 'Pagrindinė',
      ref: str(row, 'id') || null,
      booked_date: date,
      value_date: toDate(get(row, 'valueDate')),
      amount_cents: cents,
      currency: str(row, 'currency').toUpperCase() || 'EUR',
      orig_cents: toCents(get(row, 'origAmount')),
      orig_currency: str(row, 'origCurrency').toUpperCase() || null,
      fee_cents: Math.abs(toCents(get(row, 'fee')) || 0),
      balance_cents: toCents(get(row, 'balance')),
      counterparty: (revolut ? fromDescription(description) : str(row, 'counterparty')) || fromDescription(description),
      description,
      reference: str(row, 'reference'),
      type: str(row, 'type'),
    });
  });
  identify(transactions);
  return { transactions, skipped, checks: check(transactions) };
}

/**
 * The bank's own reference identifies a transaction within its account. Without
 * one, everything the statement says about it does, including the balance after
 * it; rows that are still identical are numbered, never merged.
 */
function identify(transactions) {
  const seen = new Map();
  for (const t of transactions) {
    const base = t.ref
      ? [t.account, t.ref, t.currency, t.amount_cents]
      : [t.account, t.booked_date, t.amount_cents, t.currency, t.counterparty, t.description, t.reference, t.balance_cents];
    const key = JSON.stringify(base);
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    t.dedupe_key = crypto.createHash('sha256').update(`${key}#${n}`).digest('hex');
  }
}

/** Totals and, where the statement has balances, whether each row follows from the one before. */
function check(transactions) {
  const sum = list => list.reduce((a, t) => a + t.amount_cents, 0);
  const out = { total_in: sum(transactions.filter(t => t.amount_cents > 0)), total_out: -sum(transactions.filter(t => t.amount_cents < 0)), balances: [] };
  const groups = new Map();
  for (const t of transactions) groups.set(`${t.account} ${t.currency}`, [...(groups.get(`${t.account} ${t.currency}`) || []), t]);
  for (const [name, list] of groups) {
    if (list.some(t => t.balance_cents === null)) { out.balances.push({ account: name, ok: null }); continue; }
    const gaps = order => order.slice(1).filter((t, i) => order[i].balance_cents + t.amount_cents !== t.balance_cents).length;
    const forward = [...list], backward = [...list].reverse();
    const order = gaps(backward) < gaps(forward) ? backward : forward;
    out.balances.push({
      account: name,
      ok: gaps(order) === 0,
      gaps: gaps(order),
      opening: order[0].balance_cents - order[0].amount_cents,
      closing: order[order.length - 1].balance_cents,
    });
  }
  return out;
}

const DAY = 86400000;

/** One transaction to one spreadsheet row: same direction and amount, dates within 3 days. */
function matchSheet(transactions, { income, expenses }) {
  const pairs = [];
  for (const t of transactions) {
    const rows = t.amount_cents > 0 ? income : expenses;
    for (const row of rows) {
      if (row.cents !== Math.abs(t.amount_cents)) continue;
      const days = Math.abs(Date.parse(row.date) - Date.parse(t.booked_date)) / DAY;
      if (days <= 3) pairs.push({ t, row, days });
    }
  }
  const taken = new Set(), found = new Map();
  for (const { t, row } of pairs.sort((a, b) => a.days - b.days)) {
    if (found.has(t.id) || taken.has(row)) continue;
    taken.add(row);
    found.set(t.id, row);
  }
  return found;
}

module.exports = { parseStatement, parseCsv, toCents, toDate, check, matchSheet };
