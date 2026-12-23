'use strict';

// Additive only. Never drop accounting_entries or invoices.
const MIGRATIONS = [
  ['001_job_runs', db => db.exec(`
    CREATE TABLE IF NOT EXISTS job_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job TEXT NOT NULL, started_at TEXT, finished_at TEXT,
      ok INTEGER DEFAULT 0, detail TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_job_runs_job ON job_runs(job, id);
  `)],

  // b2b_orders becomes the one canonical table for B2B revenue
  ['002_b2b_canonical', db => {
    db.exec(`
      DROP INDEX IF EXISTS idx_b2b_orders_date_amount;
      ALTER TABLE b2b_orders ADD COLUMN source TEXT DEFAULT 'manual';
      ALTER TABLE b2b_orders ADD COLUMN status TEXT DEFAULT 'paid';
      ALTER TABLE b2b_orders ADD COLUMN vat_rate REAL DEFAULT 21;
      ALTER TABLE b2b_orders ADD COLUMN customer_email TEXT DEFAULT '';
      ALTER TABLE b2b_orders ADD COLUMN sheet_tab TEXT;
      ALTER TABLE b2b_orders ADD COLUMN sheet_key TEXT;
      ALTER TABLE b2b_orders ADD COLUMN sheet_note TEXT DEFAULT '';
      ALTER TABLE b2b_orders ADD COLUMN name_locked INTEGER DEFAULT 0;
      ALTER TABLE b2b_orders ADD COLUMN removed_at TEXT;
      ALTER TABLE b2b_orders ADD COLUMN updated_at TEXT;
      UPDATE b2b_orders SET source = 'legacy';
    `);
    const entries = db.prepare(
      "SELECT * FROM accounting_entries WHERE type = 'income' AND source IN ('b2b', 'b2b_import')"
    ).all();
    const linked = db.prepare('SELECT id FROM b2b_orders WHERE accounting_id = ?');
    const insert = db.prepare(`
      INSERT INTO b2b_orders (customer_name, amount, currency, description, has_invoice, order_date, accounting_id, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'legacy')
    `);
    for (const e of entries) {
      if (linked.get(e.id)) continue;
      insert.run(e.description || 'B2B užsakymas', e.amount, e.currency || 'EUR', e.description || '',
        /SF/.test(e.notes || '') ? 1 : 0, e.entry_date, e.id);
    }
  }],

  ['003_sheet_mirror_expenses', db => db.exec(`
    ALTER TABLE accounting_entries ADD COLUMN excluded_at TEXT;
    ALTER TABLE accounting_entries ADD COLUMN sheet_tab TEXT;
    ALTER TABLE accounting_entries ADD COLUMN sheet_key TEXT;
    ALTER TABLE accounting_entries ADD COLUMN sheet_note TEXT;
  `)],
];

module.exports = function migrate(db, { backupTo, isExisting }) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT DEFAULT (datetime(\'now\')))');
  const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE id = ?');
  const pending = MIGRATIONS.filter(([id]) => !applied.get(id));
  if (!pending.length) return;
  if (isExisting) backupTo(`pre-migration-${pending[0][0]}-${Date.now()}.db`);
  for (const [id, up] of pending) {
    // IMMEDIATE + re-check: the worker process may be starting at the same time
    db.transaction(() => {
      if (applied.get(id)) return;
      up(db);
      db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run(id);
      console.log(`[db] migration applied: ${id}`);
    }).immediate();
  }
};
