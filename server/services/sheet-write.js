'use strict';

// Adds approved bank transactions to the bookkeeping spreadsheet. Only empty
// rows below the last entry are written: columns A, B, C and E. The SF checkbox
// (D) is never set here.
const { google } = require('googleapis');

const fold = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const serial = date => Date.parse(`${date}T00:00:00Z`) / 86400000 + 25569;
const blank = v => v === undefined || v === null || String(v).trim() === '';

function client() {
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: (process.env.GOOGLE_SERVICE_ACCOUNT_KEY || '').replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  return google.sheets({ version: 'v4', auth });
}

const tabName = (direction, date) => `${direction === 'income' ? 'PAJAMOS' : 'IŠLAIDOS'} ${date.slice(0, 4)}`;
const findTab = (sheets, name) => sheets.find(s => fold(s.properties.title) === fold(name));

/** The dropdown values of column C, per direction, for one year. */
async function categories(year, api = client(), spreadsheetId = process.env.GOOGLE_SHEET_ID) {
  const meta = await api.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const out = {};
  for (const direction of ['income', 'expenses']) {
    const tab = findTab(meta.data.sheets, tabName(direction, year));
    if (!tab) { out[direction] = []; continue; }
    const res = await api.spreadsheets.get({
      spreadsheetId, ranges: [`'${tab.properties.title}'!C2:C50`], fields: 'sheets.data.rowData.values.dataValidation',
    });
    const rule = (res.data.sheets?.[0]?.data?.[0]?.rowData || []).map(r => r.values?.[0]?.dataValidation).find(v => v?.condition?.type === 'ONE_OF_LIST');
    out[direction] = (rule?.condition.values || []).map(v => v.userEnteredValue);
  }
  return out;
}

/**
 * @param entries [{ id, direction, date, cents, type, note }]
 * @returns [{ id, tab, row }]
 */
async function append(entries, api = client(), spreadsheetId = process.env.GOOGLE_SHEET_ID) {
  const meta = await api.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const groups = new Map();
  for (const e of entries) {
    const name = tabName(e.direction, e.date);
    const tab = findTab(meta.data.sheets, name);
    if (!tab) throw new Error(`Lentelėje nėra lapo „${name}“`);
    if (!groups.has(tab)) groups.set(tab, []);
    groups.get(tab).push(e);
  }

  // everything is located first, so a missing tab or column stops the whole batch
  const plan = [];
  for (const [tab, list] of groups) {
    const { title, sheetId, gridProperties } = tab.properties;
    const quoted = `'${title.replace(/'/g, "''")}'`;
    const res = await api.spreadsheets.values.get({ spreadsheetId, range: `${quoted}!A:E`, valueRenderOption: 'UNFORMATTED_VALUE' });
    const values = res.data.values || [];
    const head = (values[0] || []).map(fold);
    if (!head[0]?.includes('data') || head[1] !== 'suma' || head[2] !== 'tipas' || head[4] !== 'pastaba') {
      throw new Error(`Lapo „${title}“ stulpeliai pasikeitė, nieko neįrašyta`);
    }
    let last = values.length;
    while (last > 1 && [0, 1, 2, 4].every(i => blank(values[last - 1]?.[i]))) last--;
    list.sort((a, b) => a.date.localeCompare(b.date));
    plan.push({ title, quoted, sheetId, rowCount: gridProperties.rowCount, last, list });
  }

  const done = [];
  for (const { title, quoted, sheetId, rowCount, last, list } of plan) {
    const first = last + 1, end = last + list.length;
    const requests = [];
    if (end > rowCount) requests.push({ appendDimension: { sheetId, dimension: 'ROWS', length: end - rowCount } });
    // new rows look and behave like the one above: date format, dropdown, checkbox
    if (last > 1) {
      for (const pasteType of ['PASTE_FORMAT', 'PASTE_DATA_VALIDATION']) {
        requests.push({ copyPaste: {
          source: { sheetId, startRowIndex: last - 1, endRowIndex: last, startColumnIndex: 0, endColumnIndex: 5 },
          destination: { sheetId, startRowIndex: last, endRowIndex: end, startColumnIndex: 0, endColumnIndex: 5 },
          pasteType,
        } });
      }
    }
    if (requests.length) await api.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
    await api.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        // RAW: a bank description can never turn into a formula
        valueInputOption: 'RAW',
        data: [
          { range: `${quoted}!A${first}:C${end}`, values: list.map(e => [serial(e.date), e.cents / 100, e.type]) },
          { range: `${quoted}!E${first}:E${end}`, values: list.map(e => [e.note || '']) },
        ],
      },
    });
    list.forEach((e, i) => done.push({ id: e.id, tab: title, row: first + i }));
  }
  return done;
}

/**
 * What the earlier records say about this counterparty: a past approval first,
 * then a spreadsheet note that names it. No match means no guess.
 */
function suggest(transaction, { written, rows, categories: allowed }) {
  const name = fold(transaction.counterparty);
  const past = written.find(w => fold(w.counterparty) === name && (w.amount_cents > 0) === (transaction.amount_cents > 0));
  if (past && allowed.includes(past.type)) return { type: past.type, note: past.note };
  const text = fold(`${transaction.counterparty} ${transaction.description}`);
  const words = new Set(text.split(/[^a-z0-9]+/));
  const tally = new Map();
  for (const row of rows) {
    const note = fold(row.note);
    // a short supplier name in the note, found as whole words in the bank text
    const parts = note.split(/[^a-z0-9]+/).filter(Boolean);
    if (note.length < 4 || !parts.length || parts.length > 3 || !parts.every(p => words.has(p))) continue;
    if (!allowed.includes(row.type)) continue;
    const key = JSON.stringify([row.type, row.note]);
    tally.set(key, (tally.get(key) || 0) + 1);
  }
  const best = [...tally].sort((a, b) => b[1] - a[1])[0];
  if (!best) return { type: '', note: '' };
  const [type, note] = JSON.parse(best[0]);
  return { type, note };
}

module.exports = { append, categories, suggest };
