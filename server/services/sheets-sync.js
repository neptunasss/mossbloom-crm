'use strict';

// Google Sheets is the source of truth for B2B income (PAJAMOS tabs, TIPAS
// "B2B ORDER") and for expenses (IŠLAIDOS tabs). The database mirrors it.
const { google } = require('googleapis');
const db = require('../database');
const { matchRows } = require('./sheet-match');

const CRM_CATEGORIES = [
  'Pardavimai', 'Žaliavos', 'Darbo užmokestis', 'Reklama',
  'Mokesčiai', 'Siuntimas', 'Paslaugos', 'Kitos išlaidos',
  'Nuoma', 'Transportas', 'Komisiniai', 'Kita',
];

// Checked in order; keys are compared without diacritics
const CATEGORY_RULES = [
  [/b2b paslaug|paslaug|services/, 'Paslaugos'],
  [/samanos|remai|zaliav|material/, 'Žaliavos'],
  [/nuoma|rent\b/, 'Nuoma'],
  [/\bads\b|reklama|advertising/, 'Reklama'],
  [/siunt/, 'Siuntimas'],
  [/transport|pristatym/, 'Transportas'],
  [/uzmokest|atlygin|\balga|salary|darbuotoj/, 'Darbo užmokestis'],
  [/mokesc|\bpvm|sodra|\bvmi|taxes/, 'Mokesčiai'],
  [/kitos (islaidos|preke)/, 'Kitos išlaidos'],
  [/komisin|commission/, 'Komisiniai'],
];

function fold(v) {
  return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function mapCategory(tipas) {
  const raw = String(tipas || '').trim();
  if (CRM_CATEGORIES.includes(raw)) return raw;
  const hit = CATEGORY_RULES.find(([re]) => re.test(fold(raw)));
  return hit ? hit[1] : 'Kita';
}

const pad = n => String(n).padStart(2, '0');

/** Sheets serial number, ISO or DD.MM.YYYY → YYYY-MM-DD */
function parseDateCell(raw) {
  if (typeof raw === 'number') {
    if (raw < 1 || raw > 100000) return null;
    return new Date(Math.round((raw - 25569) * 86400000)).toISOString().slice(0, 10);
  }
  const s = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  return dmy ? `${dmy[3]}-${pad(dmy[2])}-${pad(dmy[1])}` : null;
}

/** Accepts numbers, "€3,025.00", "3.025,00" and "3 025,00" */
function parseAmount(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw !== 0 ? raw : null;
  let s = String(raw ?? '').trim();
  const negative = /^\(.*\)$/.test(s) || /^[€\s]*[-−–]/.test(s);
  s = s.replace(/[^\d.,]/g, '');
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    // the separator that comes last is the decimal one
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  }
  const n = parseFloat(s);
  if (!Number.isFinite(n) || n === 0) return null;
  return negative ? -n : n;
}

/** Turn a tab's raw values into objects, finding columns by their header names. */
function parseTab(tab, values) {
  const headerAt = values.slice(0, 5).findIndex(r => r.map(fold).includes('suma'));
  if (headerAt < 0) throw Object.assign(new Error(`Tab "${tab}": header row with SUMA not found`), { noRetry: true });
  const header = values[headerAt].map(fold);
  const col = test => header.findIndex(test);
  const at = {
    date: col(c => c.includes('data')),
    amount: col(c => c === 'suma'),
    type: col(c => c === 'tipas'),
    invoice: col(c => c === 'sf'),
    note: col(c => c === 'pastaba'),
    id: col(c => c === 'id' || c === 'crm id'),
  };
  if (at.date < 0 || at.amount < 0 || at.type < 0) {
    throw Object.assign(new Error(`Tab "${tab}": needs TRANSAKCIJOS DATA, SUMA and TIPAS columns`), { noRetry: true });
  }

  const rows = [];
  const invalid = [];
  values.slice(headerAt + 1).forEach((r, i) => {
    const type = String(r[at.type] ?? '').trim();
    const rawAmount = r[at.amount];
    if (!type && (rawAmount === undefined || rawAmount === '')) return; // empty row
    const date = parseDateCell(r[at.date]);
    const amount = parseAmount(rawAmount);
    if (!date || amount == null) { invalid.push({ tab, row: headerAt + 2 + i, type }); return; }
    const flag = at.invoice >= 0 ? r[at.invoice] : '';
    rows.push({
      tab,
      date,
      amount,
      cents: Math.round(amount * 100),
      type,
      note: at.note >= 0 ? String(r[at.note] ?? '').trim() : '',
      invoice: flag === true || /^(true|taip|yes|1|sf|✓)$/i.test(String(flag).trim()),
      key: at.id >= 0 && r[at.id] ? String(r[at.id]).trim() : null,
    });
  });
  return { rows, invalid };
}

function isConfigured() {
  return !!(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_KEY && process.env.GOOGLE_SHEET_ID);
}

async function fetchTabs() {
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: (process.env.GOOGLE_SERVICE_ACCOUNT_KEY || '').replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
  const api = google.sheets({ version: 'v4', auth });
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  const meta = await api.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties.title' }, { timeout: 20000 });
  const titles = meta.data.sheets.map(s => s.properties.title);

  const read = async prefix => {
    // every year's tab, so January does not silently stop the sync
    const tabs = titles.filter(t => new RegExp(`^${prefix}( \\d{4})?$`).test(fold(t).replace(/\s+/g, ' ')));
    if (!tabs.length) throw Object.assign(new Error(`No "${prefix}" tab in the spreadsheet`), { noRetry: true });
    const out = { rows: [], invalid: [], tabs };
    for (const tab of tabs) {
      const res = await api.spreadsheets.values.get({
        spreadsheetId,
        range: `'${tab.replace(/'/g, "''")}'!A:Z`,
        valueRenderOption: 'UNFORMATTED_VALUE',
        dateTimeRenderOption: 'SERIAL_NUMBER',
      }, { timeout: 20000 });
      const parsed = parseTab(tab, res.data.values || []);
      out.rows.push(...parsed.rows);
      out.invalid.push(...parsed.invalid);
    }
    return out;
  };

  return { income: await read('pajamos'), expenses: await read('islaidos') };
}

/** Refuse to apply a sync that would drop a large share of stored records at once. */
function guardRemovals(label, removed, total, force) {
  if (!force && removed > 3 && removed > total * 0.2) {
    throw Object.assign(
      new Error(`${label}: ${removed} of ${total} records are missing from the sheet — nothing was changed. Check the spreadsheet, then sync again with "force".`),
      { noRetry: true },
    );
  }
}

const dayGap = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
const cents = v => Math.round(v * 100);
const isB2b = row => /^b2b (order|uzsakym)/.test(fold(row.type));

function mirrorB2b(rows, { force = false } = {}) {
  const sheet = rows.filter(isB2b);
  return db.transaction(() => {
    const records = db.prepare("SELECT * FROM b2b_orders WHERE status != 'cancelled'").all();
    const synced = r => r.source === 'sheet' && !r.removed_at;
    const unlinked = r => r.source !== 'sheet';
    const note = r => fold(r.sheet_note);
    const { pairs, newRows, orphans } = matchRows(sheet, records, [
      (s, r) => !!s.key && s.key === r.sheet_key && 0,
      (s, r) => r.source === 'sheet' && s.tab === r.sheet_tab && s.date === r.order_date && s.cents === cents(r.amount) && fold(s.note) === note(r) && (r.removed_at ? 1 : 0),
      (s, r) => r.source === 'sheet' && s.date === r.order_date && s.cents === cents(r.amount) && 0,
      (s, r) => unlinked(r) && s.date === r.order_date && s.cents === cents(r.amount) && 0,
      (s, r) => synced(r) && !!s.note && fold(s.note) === note(r) && s.cents === cents(r.amount) && dayGap(s.date, r.order_date),
      (s, r) => synced(r) && !!s.note && fold(s.note) === note(r) && s.date === r.order_date && 0,
      // entered in the CRM first, paid later: link the payment to that order
      (s, r) => unlinked(r) && s.cents === cents(r.amount) && dayGap(s.date, r.order_date) <= 45 && dayGap(s.date, r.order_date),
    ]);

    const gone = orphans.filter(synced);
    guardRemovals('B2B', gone.length, records.filter(synced).length, force);
    if (!sheet.length && records.some(synced) && !force) guardRemovals('B2B', records.filter(synced).length, 0, false);

    let updated = 0;
    for (const [s, r] of pairs) {
      const same = r.source === 'sheet' && !r.removed_at && r.status === 'paid' && r.order_date === s.date &&
        cents(r.amount) === s.cents && r.sheet_note === s.note && r.sheet_tab === s.tab &&
        !!r.has_invoice === s.invoice && (r.sheet_key || null) === (s.key || r.sheet_key || null);
      if (same) continue;
      const keepName = r.name_locked || (r.source !== 'sheet' && r.customer_name !== 'B2B užsakymas');
      db.prepare(`
        UPDATE b2b_orders SET source = 'sheet', status = 'paid', removed_at = NULL, order_date = ?, amount = ?,
          has_invoice = ?, sheet_tab = ?, sheet_key = COALESCE(?, sheet_key), sheet_note = ?, customer_name = ?,
          updated_at = datetime('now') WHERE id = ?
      `).run(s.date, s.amount, s.invoice ? 1 : 0, s.tab, s.key, s.note,
        keepName ? r.customer_name : (s.note || 'B2B užsakymas'), r.id);
      updated++;
    }

    const insert = db.prepare(`
      INSERT INTO b2b_orders (customer_name, amount, currency, description, has_invoice, order_date,
        source, status, sheet_tab, sheet_key, sheet_note, updated_at)
      VALUES (?, ?, 'EUR', ?, ?, ?, 'sheet', 'paid', ?, ?, ?, datetime('now'))
    `);
    for (const s of newRows) {
      insert.run(s.note || 'B2B užsakymas', s.amount, s.note, s.invoice ? 1 : 0, s.date, s.tab, s.key, s.note);
    }

    // Nothing is deleted: rows that left the sheet, and old records the sheet
    // never had, stay visible but stop counting as revenue.
    for (const r of gone) {
      db.prepare("UPDATE b2b_orders SET status = 'removed', removed_at = datetime('now') WHERE id = ?").run(r.id);
    }
    const unverified = orphans.filter(r => r.source === 'legacy');
    for (const r of unverified) db.prepare("UPDATE b2b_orders SET status = 'unverified' WHERE id = ?").run(r.id);

    return { sheetRows: sheet.length, added: newRows.length, updated, removed: gone.length, unverified: unverified.length };
  }).immediate();
}

function mirrorExpenses(rows, { force = false } = {}) {
  return db.transaction(() => {
    const records = db.prepare("SELECT * FROM accounting_entries WHERE source = 'google_sheets' AND type = 'expense'").all();
    const description = s => [s.type, s.note].filter(Boolean).join(' — ') || 'Google Sheets';
    const sameText = (s, r) => fold(r.description) === fold(description(s));
    const sameType = (s, r) => fold(r.description).startsWith(fold(s.type));
    const amount = (s, r) => cents(r.amount) === s.cents;
    // earlier imports read "€4,248.00" as 4.248
    const misread = (s, r) => s.amount >= 1000 && Math.abs(r.amount * 1000 - s.amount) < 0.01;
    const { pairs, newRows, orphans } = matchRows(rows, records, [
      (s, r) => !!s.key && s.key === r.sheet_key && 0,
      (s, r) => s.date === r.entry_date && amount(s, r) && sameText(s, r) && (r.excluded_at ? 1 : 0),
      (s, r) => s.date === r.entry_date && sameText(s, r) && misread(s, r) && 0,
      (s, r) => s.date === r.entry_date && amount(s, r) && 0,
      (s, r) => s.date === r.entry_date && sameType(s, r) && misread(s, r) && 0,
      (s, r) => !r.excluded_at && sameText(s, r) && amount(s, r) && dayGap(s.date, r.entry_date),
      (s, r) => !r.excluded_at && s.date === r.entry_date && sameText(s, r) && 0,
    ]);

    const gone = orphans.filter(r => !r.excluded_at);
    const active = records.filter(r => !r.excluded_at).length;
    guardRemovals('Expenses', gone.length, active, force);

    let updated = 0;
    for (const [s, r] of pairs) {
      const text = description(s);
      if (!r.excluded_at && r.entry_date === s.date && cents(r.amount) === s.cents && r.description === text && r.sheet_tab === s.tab) continue;
      db.prepare(`
        UPDATE accounting_entries SET entry_date = ?, amount = ?, description = ?, category = ?, notes = ?,
          sheet_tab = ?, sheet_key = COALESCE(?, sheet_key), sheet_note = ?, excluded_at = NULL WHERE id = ?
      `).run(s.date, s.amount, text, mapCategory(s.type), s.invoice ? 'SF išrašyta' : '', s.tab, s.key, s.note, r.id);
      updated++;
    }

    const insert = db.prepare(`
      INSERT INTO accounting_entries
        (type, source, store_id, reference_id, description, amount, currency, entry_date, category, notes, sheet_tab, sheet_key, sheet_note)
      VALUES ('expense', 'google_sheets', '', '', ?, ?, 'EUR', ?, ?, ?, ?, ?, ?)
    `);
    for (const s of newRows) {
      insert.run(description(s), s.amount, s.date, mapCategory(s.type), s.invoice ? 'SF išrašyta' : '', s.tab, s.key, s.note);
    }
    for (const r of gone) db.prepare("UPDATE accounting_entries SET excluded_at = datetime('now') WHERE id = ?").run(r.id);

    return { sheetRows: rows.length, added: newRows.length, updated, excluded: gone.length };
  }).immediate();
}

async function runSync(opts = {}) {
  if (!isConfigured()) {
    return { ok: false, skipped: true, reason: 'not_configured' };
  }
  const { income, expenses } = await fetchTabs();
  const b2b = mirrorB2b(income.rows, opts);
  const exp = mirrorExpenses(expenses.rows, opts);
  const invalid = [...income.invalid, ...expenses.invalid];
  console.log(`[sheets-sync] B2B +${b2b.added} ~${b2b.updated} -${b2b.removed}; expenses +${exp.added} ~${exp.updated} -${exp.excluded}; unreadable rows ${invalid.length}`);
  return {
    ok: true,
    b2b,
    expenses: exp,
    invalid: invalid.slice(0, 20),
    total: { added: b2b.added + exp.added, skipped: b2b.sheetRows + exp.sheetRows - b2b.added - exp.added, errors: invalid.length },
  };
}

module.exports = { runSync, isConfigured, fetchTabs, parseTab, parseAmount, parseDateCell, mapCategory, mirrorB2b, mirrorExpenses };
