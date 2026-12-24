'use strict';

// Which business an expense belongs to, and what kind of cost it is. The sheet
// holds the whole company (MB Sydzei), so nothing is assumed to be Mossbloom
// unless a default, a rule or a manual choice says so.
// Precedence: manual choice > user rule (newest first) > built-in default.
const STORES = require('../../public/js/stores');

const BUSINESSES = ['mossbloom', ...STORES.map(s => s.id), 'b2b', 'other', 'shared', 'unclassified'];
// material: covered by the estimated gross margin · operating: running cost
// vat / profit_tax / transfer: never an operating cost, only a cash movement
const KINDS = ['material', 'operating', 'vat', 'profit_tax', 'transfer'];
const MOSSBLOOM = new Set(['mossbloom', 'b2b', ...STORES.map(s => s.id)]);

const fold = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** The sheet's own TIPAS and PASTABA, recovered from a mirrored entry. */
function sheetFields(e) {
  const description = String(e.description || '');
  if (e.source !== 'google_sheets') return { type: e.category || '', note: description };
  const note = e.sheet_note ?? description.split(' — ').slice(1).join(' — ');
  const type = note && description.endsWith(` — ${note}`) ? description.slice(0, -(note.length + 3)) : description.split(' — ')[0];
  return { type, note };
}

function builtIn(type, note) {
  const t = fold(type);
  const n = fold(note);
  const out = (biz, kind) => ({ biz, kind });
  if (/^(samanos|remai)$/.test(t)) return out('mossbloom', 'material');
  // the owner's own salary is not necessarily production pay: left for review
  if (t === 'alga') return out(/\bsau\b/.test(n) ? 'unclassified' : 'mossbloom', 'operating');
  if (t === 'sodra') return out('mossbloom', 'operating');
  if (t === 'kitos prekes') {
    const material = /klij|daz|rem|samano|sakos|pakav|vazon/.test(n) ? 'material' : 'operating';
    return out(/klij/.test(n) ? 'mossbloom' : 'unclassified', material);
  }
  if (/lemodus|promiless/.test(t)) return out('other', 'operating');
  if (t === 'pvm') return out('unclassified', 'vat');
  if (t === 'vmi') return out('unclassified', /pelno/.test(n) ? 'profit_tax' : 'operating');
  if (t === 'kita' && /skol|grazin|permetu|savinink|sau pinig|inesu/.test(n)) return out('unclassified', 'transfer');
  return out('unclassified', 'operating');
}

function ruleMatches(rule, type, note, date) {
  if (rule.category && fold(rule.category) !== fold(type)) return false;
  if (rule.text && !fold(note).includes(fold(rule.text))) return false;
  if (rule.date_from && date < rule.date_from) return false;
  if (rule.date_to && date > rule.date_to) return false;
  return true;
}

function loadRules(db) {
  return db.prepare('SELECT * FROM expense_rules ORDER BY id DESC').all();
}

function classify(entry, rules) {
  const { type, note } = sheetFields(entry);
  const base = builtIn(type, note);
  const rule = rules.find(r => ruleMatches(r, type, note, entry.entry_date));
  let biz = base.biz;
  let sharePct = null;
  let kind = base.kind;
  let by = biz === 'unclassified' ? 'none' : 'default';
  if (rule) {
    biz = rule.biz; sharePct = rule.share_pct; kind = rule.cost_kind || kind; by = 'rule';
  }
  if (entry.biz) {
    biz = entry.biz; sharePct = entry.biz_share; by = 'manual';
  }
  if (entry.cost_kind) kind = entry.cost_kind;
  const share = MOSSBLOOM.has(biz) ? 1 : biz === 'shared' ? (sharePct ?? 0) / 100 : 0;
  return {
    biz, share, kind, by, sheetType: type, sheetNote: note,
    sharePct: biz === 'shared' ? sharePct : null,
    storeKey: biz === 'b2b' || STORES.some(s => s.id === biz) ? biz : '',
  };
}

module.exports = { BUSINESSES, KINDS, classify, loadRules, sheetFields, fold };
