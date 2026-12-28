'use strict';

// What Apskaita does on top of the ledger: classification with undo, rule
// previews, VAT by how it is known, and month-by-month totals.
// Nothing here touches the Google Sheet; only the CRM's own mirror columns.
const classification = require('./classification');
const ledger = require('./ledger');

const get = (db, id) => db.prepare("SELECT * FROM accounting_entries WHERE id = ? AND type = 'expense'").get(id);
const label = e => { const f = classification.sheetFields(e); return [f.type, f.note].filter(Boolean).join(' — '); };
const log = (db, action, summary, data) => db.prepare('INSERT INTO classification_history (action, summary, data) VALUES (?, ?, ?)')
  .run(action, summary, JSON.stringify(data)).lastInsertRowid;

/** choice = { biz, share, kind }; an empty biz returns the entry to automatic. */
function classify(db, ids, choice) {
  return db.transaction(() => {
    const write = db.prepare('UPDATE accounting_entries SET biz = ?, biz_share = ?, cost_kind = ? WHERE id = ?');
    const changes = [];
    for (const id of ids) {
      const e = get(db, id);
      if (!e) continue;
      write.run(choice.biz, choice.share, choice.kind, id);
      changes.push({ id, before: [e.biz, e.biz_share, e.cost_kind], after: [choice.biz, choice.share, choice.kind] });
    }
    if (changes.length) log(db, 'classify', choice.biz ? 'Priskirta' : 'Grąžinta į automatinį', { changes, biz: choice.biz });
    return changes.length;
  })();
}

function addRule(db, r) {
  return db.transaction(() => {
    const id = db.prepare('INSERT INTO expense_rules (category, text, date_from, date_to, biz, share_pct, cost_kind) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(r.category, r.text, r.date_from, r.date_to, r.biz, r.share_pct, r.cost_kind).lastInsertRowid;
    log(db, 'rule-add', 'Sukurta taisyklė', { rule: { id, ...r } });
    return id;
  })();
}

function deleteRule(db, id) {
  return db.transaction(() => {
    const rule = db.prepare('SELECT * FROM expense_rules WHERE id = ?').get(id);
    if (!rule) return false;
    db.prepare('DELETE FROM expense_rules WHERE id = ?').run(id);
    log(db, 'rule-delete', 'Ištrinta taisyklė', { rule });
    return true;
  })();
}

/** Which expenses a rule would move, before it is saved. Manual choices stay. */
function previewRule(db, rule) {
  const rules = classification.loadRules(db);
  const changes = [];
  let manual = 0;
  for (const e of db.prepare("SELECT * FROM accounting_entries WHERE type = 'expense' AND excluded_at IS NULL ORDER BY entry_date DESC").all()) {
    const before = classification.classify(e, rules);
    const after = classification.classify({ ...e, biz: null }, [rule, ...rules]);
    const matches = classification.classify({ ...e, biz: null }, [{ ...rule, biz: '__match__' }]).biz === '__match__';
    if (!matches) continue;
    if (e.biz) { manual++; continue; }
    if (before.biz === after.biz && before.kind === after.kind && before.sharePct === after.sharePct) continue;
    changes.push({ id: e.id, date: e.entry_date, text: label(e), amount: e.amount, currency: e.currency || 'EUR', from: before.biz, to: after.biz });
  }
  return { changes, manual };
}

function history(db) {
  return db.prepare('SELECT * FROM classification_history ORDER BY id DESC LIMIT 30').all().map(h => {
    const data = JSON.parse(h.data);
    const ids = (data.changes || []).map(c => c.id);
    const first = ids.length ? get(db, ids[0]) : null;
    return {
      id: h.id, action: h.action, summary: h.summary, created_at: h.created_at, undone_at: h.undone_at, count: ids.length,
      example: data.rule ? [data.rule.category, data.rule.text].filter(Boolean).join(' · ') : first ? label(first) : '',
      biz: data.rule?.biz || data.biz || null,
    };
  });
}

/** Restores what was there before, but never over a newer choice. */
function undo(db, id) {
  return db.transaction(() => {
    const h = db.prepare('SELECT * FROM classification_history WHERE id = ? AND undone_at IS NULL').get(id);
    if (!h) return null;
    const data = JSON.parse(h.data);
    let restored = 0, skipped = 0;
    if (h.action === 'classify') {
      const write = db.prepare('UPDATE accounting_entries SET biz = ?, biz_share = ?, cost_kind = ? WHERE id = ?');
      for (const c of data.changes) {
        const e = get(db, c.id);
        if (!e || e.biz !== c.after[0] || e.biz_share !== c.after[1] || e.cost_kind !== c.after[2]) { skipped++; continue; }
        write.run(...c.before, c.id);
        restored++;
      }
    } else if (h.action === 'rule-add') {
      restored = db.prepare('DELETE FROM expense_rules WHERE id = ?').run(data.rule.id).changes;
    } else {
      const r = data.rule;
      restored = db.prepare(`INSERT OR IGNORE INTO expense_rules (id, category, text, date_from, date_to, biz, share_pct, cost_kind, created_at)
        VALUES (@id, @category, @text, @date_from, @date_to, @biz, @share_pct, @cost_kind, @created_at)`).run(r).changes;
    }
    db.prepare("UPDATE classification_history SET undone_at = datetime('now') WHERE id = ?").run(id);
    return { restored, skipped };
  })();
}

/**
 * Sales VAT split by how it is known:
 *   shop      the shop or the record states the tax
 *   zero      a zero rate that was really applied
 *   estimated no VAT data: 21 % assumed
 * Input VAT on purchases is not recorded anywhere.
 */
function vatReport(rows) {
  const blank = () => ({ count: 0, grossEUR: 0, vatEUR: 0 });
  const totals = { shop: blank(), zero: blank(), estimated: blank() };
  const stores = {};
  const sales = rows.filter(r => r.type === 'income' && r.paid && !r.duplicate && !r.unconverted);
  for (const r of sales) {
    const store = (stores[r.storeKey || ''] ||= { shop: blank(), zero: blank(), estimated: blank() });
    for (const t of [totals[r.vatSource], store[r.vatSource]]) {
      t.count++; t.grossEUR += r.amountEUR; t.vatEUR += r.vatEUR;
    }
  }
  const pick = r => ({ id: r.id, date: r.entry_date, text: r.description, store: r.storeKey, grossEUR: r.amountEUR, vatEUR: r.vatEUR });
  const taxes = kind => rows.filter(r => r.type === 'expense' && r.costKind === kind && !r.unconverted)
    .map(r => ({ id: r.id, date: r.entry_date, text: r.description, amountEUR: r.amountEUR }));
  return {
    totals, stores,
    estimated: sales.filter(r => r.vatSource === 'estimated').map(pick),
    zero: sales.filter(r => r.vatSource === 'zero').map(pick),
    vatPayments: taxes('vat'),
    profitTaxPayments: taxes('profit_tax'),
  };
}

function monthly(db, rate, year, storeId, today) {
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const month = `${year}-${String(m).padStart(2, '0')}`;
    if (month > today.slice(0, 7)) break;
    let rows = ledger.getRows(db, rate, `${month}-01`, `${month}-31`);
    if (storeId) rows = rows.filter(r => (r.storeKey || r.store_id) === storeId);
    const t = ledger.summarize(rows);
    months.push({
      month, orders: t.orderCount, salesEUR: t.incomeEUR, vatEUR: t.vatEUR, netEUR: t.netIncomeEUR, cogsEUR: t.cogsEUR,
      opexEUR: t.opexEUR, profitEUR: t.profitEUR, cashInEUR: t.cashInEUR, cashOutEUR: t.cashOutEUR, cashFlowEUR: t.cashFlowEUR,
      unclassifiedCount: t.unclassifiedCount, unclassifiedEUR: t.unclassifiedEUR, running: month === today.slice(0, 7),
    });
  }
  return months;
}

module.exports = { classify, addRule, deleteRule, previewRule, history, undo, vatReport, monthly };
