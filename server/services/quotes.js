'use strict';

// Quotations: drafts, sent versions and the printable document. A quotation is
// not revenue; moving one to the sales pipeline creates an unpaid "quoted" deal.
const db = require('../database');
const math = require('../../public/js/pricing-math');
const seller = require('./seller');
const deals = require('./deals');

const LANGUAGES = ['lt', 'en', 'de', 'fr', 'nl', 'da', 'lv', 'sv'];
const STATUSES = ['draft', 'sent', 'accepted', 'rejected'];

const DEFAULT_SETTINGS = {
  // the two moss prices carried over from the earlier calculator; nothing else is assumed
  materials: { kupstines: { price: 199.2, verified: false }, misrios: { price: 160, verified: false }, plokscios: { price: '', verified: false }, elnines: { price: '', verified: false } },
  rates: { frame_per_m: { price: '', verified: false }, backing_per_m2: { price: '', verified: false }, labour_per_hour: { price: '', verified: false }, other_per_piece: { price: '', verified: false } },
  vat_rate: 21, target_margin: 60,
};

const parse = (json, fallback) => { try { return JSON.parse(json) ?? fallback; } catch { return fallback; } };
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const text = (v, max) => String(v ?? '').trim().slice(0, max);
// an empty field is missing, not zero
const amount = v => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n >= 0 && n <= 1e7 ? n : null; };

function settings() {
  const saved = parse(db.prepare("SELECT value FROM settings WHERE key = 'pricing_settings'").get()?.value, {});
  return { ...DEFAULT_SETTINGS, ...saved, materials: { ...DEFAULT_SETTINGS.materials, ...saved.materials }, rates: { ...DEFAULT_SETTINGS.rates, ...saved.rates } };
}

function saveSettings(input) {
  const entry = e => ({ price: e?.price === '' || e?.price == null ? '' : amount(e.price) ?? '', verified: !!e?.verified });
  const next = {
    materials: Object.fromEntries(Object.keys(math.MOSS).map(k => [k, entry(input?.materials?.[k])])),
    rates: Object.fromEntries(Object.keys(math.RATES).map(k => [k, entry(input?.rates?.[k])])),
    vat_rate: Math.min(amount(input?.vat_rate) ?? 21, 50),
    target_margin: Math.min(amount(input?.target_margin) || 60, 95),
  };
  db.prepare("INSERT INTO settings (key, value) VALUES ('pricing_settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next));
  return next;
}

function read(input) {
  const customer_name = text(input?.customer_name, 200);
  if (!customer_name) return { error: 'Įrašykite klientą' };
  const lines = [];
  for (const l of Array.isArray(input.lines) ? input.lines.slice(0, 60) : []) {
    const quantity = Math.round(amount(l.quantity) || 0);
    const unit_price = amount(l.unit_price);
    if (!quantity || unit_price == null) return { error: 'Kiekvienai eilutei nurodykite kiekį ir kainą' };
    const description = text(l.description, 600);
    const spec = l.spec && typeof l.spec === 'object' ? l.spec : null;
    if (!description && !spec) return { error: 'Kiekvienai eilutei įrašykite aprašymą' };
    lines.push({ description, quantity, unit_price: round2(unit_price), spec, unit_cost: l.unit_cost == null ? null : amount(l.unit_cost) });
  }
  if (!lines.length) return { error: 'Pridėkite bent vieną eilutę' };
  return {
    quote: {
      customer_name,
      customer_email: text(input.customer_email, 200),
      language: LANGUAGES.includes(input.language) ? input.language : 'lt',
      valid_until: /^\d{4}-\d{2}-\d{2}$/.test(input.valid_until || '') ? input.valid_until : '',
      notes: text(input.notes, 4000),
      vat_rate: Math.min(amount(input.vat_rate) ?? settings().vat_rate, 50),
      lines,
    },
  };
}

function totals(quote) {
  const net = round2(quote.lines.reduce((n, l) => n + l.quantity * l.unit_price, 0));
  const vat = round2(net * quote.vat_rate / 100);
  return { net, vat, gross: round2(net + vat) };
}

function hydrate(row) {
  if (!row) return null;
  const data = parse(row.data, { lines: [] });
  const quote = { ...data, id: row.id, number: row.number, status: row.status, version: row.version, deal_id: row.deal_id, created_at: row.created_at, updated_at: row.updated_at };
  return { ...quote, ...totals(quote) };
}

const get = id => hydrate(db.prepare('SELECT * FROM quotes WHERE id = ?').get(Number(id) || 0));
const list = () => db.prepare('SELECT * FROM quotes ORDER BY id DESC LIMIT 500').all().map(hydrate);
const versions = id => db.prepare('SELECT version, status, data, saved_at FROM quote_versions WHERE quote_id = ? ORDER BY version DESC')
  .all(Number(id)).map(v => ({ version: v.version, status: v.status, saved_at: v.saved_at, ...totals(parse(v.data, { lines: [], vat_rate: 21 })) }));
const version = (id, v) => {
  const row = db.prepare('SELECT data FROM quote_versions WHERE quote_id = ? AND version = ?').get(Number(id), Number(v));
  if (!row) return null;
  const data = parse(row.data, null);
  return data && { ...get(id), ...data, version: Number(v), ...totals(data) };
};

const create = db.transaction(data => {
  const year = new Date().getFullYear();
  const last = db.prepare('SELECT number FROM quotes WHERE number LIKE ? ORDER BY id DESC LIMIT 1').get(`P-${year}-%`);
  const number = `P-${year}-${String((last ? Number(last.number.split('-')[2]) : 0) + 1).padStart(3, '0')}`;
  return db.prepare('INSERT INTO quotes (number, data) VALUES (?, ?)').run(number, JSON.stringify(data)).lastInsertRowid;
});

// What was sent to a customer is kept; editing it starts the next version
const update = db.transaction((id, data) => {
  const row = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id);
  let next = row.version;
  if (row.status !== 'draft') {
    db.prepare('INSERT INTO quote_versions (quote_id, version, status, data) VALUES (?, ?, ?, ?)').run(id, row.version, row.status, row.data);
    next += 1;
  }
  db.prepare("UPDATE quotes SET data = ?, version = ?, status = 'draft', updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(data), next, id);
});

const STAGE_FOR = { draft: 'preparing', sent: 'sent', accepted: 'accepted' };

function setStatus(id, status) {
  if (!STATUSES.includes(status)) return false;
  const done = db.prepare("UPDATE quotes SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, Number(id)).changes > 0;
  const q = done && get(id);
  if (q?.deal_id && STAGE_FOR[status]) deals.advance(q.deal_id, STAGE_FOR[status]);
  return done;
}

/** A quotation started from an opportunity stays linked to it. */
function link(id, dealId) {
  if (!deals.row(dealId)) return;
  db.prepare('UPDATE quotes SET deal_id = ? WHERE id = ?').run(Number(dealId), id);
  deals.advance(Number(dealId), 'preparing');
}

/** Cost is known only when every line has one; a partial sum would overstate the contribution. */
const costOf = q => (q.lines.every(l => l.unit_cost != null) ? round2(q.lines.reduce((n, l) => n + l.quantity * l.unit_cost, 0)) : null);

/** Create or refresh the pipeline entry. A finished or lost one is left as it is. */
const toDeal = db.transaction(id => {
  const q = get(id);
  const money = { amount: q.gross, vat_rate: q.vat_rate };
  if (costOf(q) != null) money.expected_cost = costOf(q);
  const existing = q.deal_id && deals.row(q.deal_id);
  if (existing) {
    if (!['done', 'lost'].includes(existing.stage)) {
      deals.save(existing.id, money);
      deals.advance(existing.id, STAGE_FOR[q.status] || 'preparing');
    }
    return existing.id;
  }
  const description = `Pasiūlymas ${q.number}: ${q.lines.map(l => `${l.quantity} × ${l.description || describe(l.spec, 'lt')}`).join('; ')}`.slice(0, 1000);
  const { deal, error } = deals.save(null, { ...money, customer_name: q.customer_name, customer_email: q.customer_email, description, stage: STAGE_FOR[q.status] || 'preparing' });
  if (error) throw new Error(error);
  db.prepare('UPDATE quotes SET deal_id = ? WHERE id = ?').run(deal.id, q.id);
  return deal.id;
});

// ── the printed quotation, in the customer's language ────────────────────────
const L = {
  lt: ['Komercinis pasiūlymas', 'Klientas', 'Data', 'Galioja iki', 'Aprašymas', 'Kiekis', 'Vnt. kaina', 'Suma', 'Suma be PVM', 'PVM', 'Iš viso', 'Pastabos', 'Spausdinti / PDF', 'Samanų paveikslas'],
  en: ['Quotation', 'Customer', 'Date', 'Valid until', 'Description', 'Qty', 'Unit price', 'Amount', 'Subtotal', 'VAT', 'Total', 'Notes', 'Print / PDF', 'Moss wall art'],
  de: ['Angebot', 'Kunde', 'Datum', 'Gültig bis', 'Beschreibung', 'Menge', 'Einzelpreis', 'Betrag', 'Zwischensumme', 'MwSt.', 'Gesamtbetrag', 'Anmerkungen', 'Drucken / PDF', 'Moosbild'],
  fr: ['Devis', 'Client', 'Date', 'Valable jusqu’au', 'Description', 'Qté', 'Prix unitaire', 'Montant', 'Total HT', 'TVA', 'Total TTC', 'Remarques', 'Imprimer / PDF', 'Tableau végétal'],
  nl: ['Offerte', 'Klant', 'Datum', 'Geldig tot', 'Omschrijving', 'Aantal', 'Stukprijs', 'Bedrag', 'Subtotaal', 'BTW', 'Totaal', 'Opmerkingen', 'Afdrukken / PDF', 'Mosschilderij'],
  da: ['Tilbud', 'Kunde', 'Dato', 'Gyldigt til', 'Beskrivelse', 'Antal', 'Stykpris', 'Beløb', 'Subtotal', 'Moms', 'I alt', 'Bemærkninger', 'Udskriv / PDF', 'Mosvæg'],
  lv: ['Komercpiedāvājums', 'Klients', 'Datums', 'Derīgs līdz', 'Apraksts', 'Daudzums', 'Cena', 'Summa', 'Summa bez PVN', 'PVN', 'Kopā', 'Piezīmes', 'Drukāt / PDF', 'Sūnu glezna'],
  sv: ['Offert', 'Kund', 'Datum', 'Giltig till', 'Beskrivning', 'Antal', 'Styckpris', 'Belopp', 'Delsumma', 'Moms', 'Totalt', 'Anmärkningar', 'Skriv ut / PDF', 'Mosstavla'],
};
const MOSS_NAMES = {
  lt: { kupstines: 'kupstinės samanos', misrios: 'mišrios samanos', plokscios: 'plokščios samanos', elnines: 'elninės samanos' },
  en: { kupstines: 'ball moss', misrios: 'mixed moss', plokscios: 'flat moss', elnines: 'reindeer moss' },
  de: { kupstines: 'Kugelmoos', misrios: 'Moosmischung', plokscios: 'Flachmoos', elnines: 'Rentiermoos' },
  fr: { kupstines: 'mousse boule', misrios: 'mousses mélangées', plokscios: 'mousse plate', elnines: 'lichen des rennes' },
  nl: { kupstines: 'bolmos', misrios: 'gemengd mos', plokscios: 'platmos', elnines: 'rendiermos' },
  da: { kupstines: 'pudemos', misrios: 'blandet mos', plokscios: 'fladmos', elnines: 'rensdyrmos' },
  lv: { kupstines: 'spilvensūnas', misrios: 'jauktas sūnas', plokscios: 'plakanās sūnas', elnines: 'ziemeļbriežu ķērpis' },
  sv: { kupstines: 'bollmossa', misrios: 'blandad mossa', plokscios: 'plattmossa', elnines: 'renlav' },
};

function describe(spec, language) {
  if (!spec) return '';
  const names = MOSS_NAMES[language] || MOSS_NAMES.lt;
  const size = spec.shape === 'round' ? `ø${Number(spec.diameter) || Number(spec.radius) * 2} cm`
    : spec.shape === 'rect' ? `${spec.width} × ${spec.height} cm` : `${spec.area} m²`;
  const moss = (spec.moss || []).filter(m => Number(m.pct) > 0);
  const mossText = moss.map(m => (moss.length > 1 ? `${names[m.type]} ${m.pct} %` : names[m.type])).join(', ');
  return `${(L[language] || L.lt)[13]} ${size}${mossText ? `, ${mossText}` : ''}`;
}

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function html(q) {
  const [title, customer, date, valid, description, qty, unit, sum, sub, vat, total, notes, print] = L[q.language] || L.lt;
  const money = n => new Intl.NumberFormat(q.language === 'en' ? 'en-IE' : q.language, { style: 'currency', currency: 'EUR' }).format(n);
  return `<!DOCTYPE html>
<html lang="${q.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} ${q.number}</title>
<style>
body{font:13px/1.5 -apple-system,'Segoe UI',sans-serif;color:#1b1f1c;max-width:760px;margin:32px auto;padding:0 20px}
h1{font-size:22px;margin:0}header{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #2d6a4f;padding-bottom:14px;margin-bottom:18px;flex-wrap:wrap}
table{width:100%;border-collapse:collapse;margin:18px 0}th,td{padding:8px 6px;border-bottom:1px solid #ddd;text-align:right;vertical-align:top}th:first-child,td:first-child{text-align:left}
tfoot td{border:0;padding:3px 6px}tfoot tr:last-child td{font-weight:700;font-size:15px}.notes{white-space:pre-wrap}
button{position:fixed;right:20px;bottom:20px;background:#2d6a4f;color:#fff;border:0;border-radius:6px;padding:10px 20px;cursor:pointer}@media print{button{display:none}body{margin:0 auto}}
</style></head><body>
<header><div><h1>${title} ${q.number}${q.version > 1 ? ` · v${q.version}` : ''}</h1>
<div>${date}: ${esc((q.updated_at || '').slice(0, 10))}${q.valid_until ? `<br>${valid}: ${esc(q.valid_until)}` : ''}</div></div>
<div><strong>${esc(seller.name)}</strong><br>${esc(seller.address)}<br>${esc(seller.code)} · ${esc(seller.vat)}<br>${esc(seller.email)} · ${esc(seller.phone)}</div></header>
<div><strong>${customer}:</strong> ${esc(q.customer_name)}${q.customer_email ? `, ${esc(q.customer_email)}` : ''}</div>
<table><thead><tr><th>${description}</th><th>${qty}</th><th>${unit}</th><th>${sum}</th></tr></thead>
<tbody>${q.lines.map(l => `<tr><td>${esc(l.description || describe(l.spec, q.language))}</td><td>${l.quantity}</td><td>${money(l.unit_price)}</td><td>${money(round2(l.quantity * l.unit_price))}</td></tr>`).join('')}</tbody>
<tfoot><tr><td colspan="3">${sub}</td><td>${money(q.net)}</td></tr><tr><td colspan="3">${vat} ${q.vat_rate} %</td><td>${money(q.vat)}</td></tr><tr><td colspan="3">${total}</td><td>${money(q.gross)}</td></tr></tfoot></table>
${q.notes ? `<strong>${notes}</strong><div class="notes">${esc(q.notes)}</div>` : ''}
<button type="button" id="print">${print}</button><script src="/js/print-button.js"></script>
</body></html>`;
}

module.exports = { LANGUAGES, settings, saveSettings, read, totals, get, list, versions, version, create, update, setStatus, link, toDeal, describe, html };
