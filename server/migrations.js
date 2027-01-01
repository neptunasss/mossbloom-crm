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

  ['004_inbox', db => db.exec(`
    CREATE TABLE inbox_mailboxes (
      store_id TEXT PRIMARY KEY,
      signature TEXT DEFAULT '',
      notify INTEGER DEFAULT 1,
      backfilled_at TEXT,
      last_sync_at TEXT,
      last_error TEXT,
      retry_after TEXT
    );
    CREATE TABLE inbox_folders (
      store_id TEXT NOT NULL, role TEXT NOT NULL, path TEXT NOT NULL,
      uidvalidity TEXT, last_uid INTEGER DEFAULT 0,
      PRIMARY KEY (store_id, role)
    );
    CREATE TABLE inbox_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      thread_id INTEGER,
      folder TEXT NOT NULL,          -- inbox | sent | archive | gone
      uid INTEGER,
      direction TEXT NOT NULL,       -- in | out
      from_name TEXT, from_email TEXT, reply_to TEXT,
      to_list TEXT, cc_list TEXT,
      subject TEXT, date TEXT,
      in_reply_to TEXT, refs TEXT,
      body_text TEXT, body_html TEXT, snippet TEXT,
      attachments TEXT DEFAULT '[]',
      seen INTEGER DEFAULT 0, flagged INTEGER DEFAULT 0, answered INTEGER DEFAULT 0,
      automated TEXT DEFAULT '',
      notify_state TEXT DEFAULT 'none', notify_attempts INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(store_id, message_id)
    );
    CREATE INDEX idx_inbox_thread ON inbox_messages(thread_id, date);
    CREATE INDEX idx_inbox_folder ON inbox_messages(folder, date);
    CREATE INDEX idx_inbox_from ON inbox_messages(from_email);
    CREATE INDEX idx_inbox_notify ON inbox_messages(notify_state);
  `)],

  ['005_todo_links', db => db.exec(`
    ALTER TABLE todos ADD COLUMN store_id TEXT;
    ALTER TABLE todos ADD COLUMN customer_email TEXT;
    ALTER TABLE todos ADD COLUMN order_ref TEXT;
    ALTER TABLE todos ADD COLUMN deal_id INTEGER;
    ALTER TABLE todos ADD COLUMN thread_id INTEGER;
    ALTER TABLE todos ADD COLUMN remind INTEGER DEFAULT 0;
    ALTER TABLE todos ADD COLUMN reminded_at TEXT;
    ALTER TABLE todos ADD COLUMN overdue_reminded_at TEXT;
  `)],

  // biz / biz_share / cost_kind hold manual choices only; sheet syncs never touch them
  ['006_expense_classification', db => db.exec(`
    ALTER TABLE accounting_entries ADD COLUMN biz TEXT;
    ALTER TABLE accounting_entries ADD COLUMN biz_share REAL;
    ALTER TABLE accounting_entries ADD COLUMN cost_kind TEXT;
    UPDATE accounting_entries SET biz = store_id WHERE type = 'expense' AND COALESCE(store_id, '') != '';
    CREATE TABLE expense_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT DEFAULT '', text TEXT DEFAULT '', date_from TEXT DEFAULT '', date_to TEXT DEFAULT '',
      biz TEXT NOT NULL, share_pct REAL, cost_kind TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE margin_overrides (
      scope TEXT NOT NULL, key TEXT NOT NULL, margin_pct REAL NOT NULL,
      PRIMARY KEY (scope, key)
    );
  `)],

  // Production cards are identified by store + order + line; rates are kept per day
  ['007_integrity', db => db.exec(`
    ALTER TABLE production_queue ADD COLUMN line_item_id INTEGER;
    ALTER TABLE production_queue ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE production_queue ADD COLUMN delivered_at TEXT;
    CREATE UNIQUE INDEX idx_production_line ON production_queue(store_id, order_id, line_item_id) WHERE line_item_id IS NOT NULL;
    CREATE TABLE fx_rates (date TEXT NOT NULL, currency TEXT NOT NULL, rate REAL NOT NULL, PRIMARY KEY (date, currency));
    CREATE TABLE inbox_skipped (
      store_id TEXT NOT NULL, role TEXT NOT NULL, uid INTEGER NOT NULL,
      attempts INTEGER DEFAULT 0, error TEXT, updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (store_id, role, uid)
    );
    ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 1;
  `)],

  // conversation state lives apart from the mirrored messages, which a resync may rewrite
  ['008_inbox_workspace', db => db.exec(`
    CREATE TABLE inbox_threads (
      thread_id INTEGER PRIMARY KEY, category TEXT NOT NULL DEFAULT 'customer', reason TEXT DEFAULT '',
      manual INTEGER NOT NULL DEFAULT 0, priority TEXT NOT NULL DEFAULT 'normal',
      resolved_at TEXT, snoozed_until TEXT, order_ref TEXT
    );
    CREATE TABLE inbox_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, match TEXT NOT NULL, value TEXT NOT NULL,
      category TEXT, created_at TEXT DEFAULT (datetime('now')), UNIQUE(match, value)
    );
    CREATE TABLE inbox_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER NOT NULL, text TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE inbox_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
    CREATE INDEX idx_inbox_messages_thread ON inbox_messages(thread_id);
  `)],

  ['009_notification_outbox', db => db.exec(`
    CREATE TABLE notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL, store_id TEXT, dedupe_key TEXT NOT NULL UNIQUE,
      body TEXT NOT NULL, markup TEXT, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT, error TEXT, created_at TEXT DEFAULT (datetime('now')), sent_at TEXT
    );
    CREATE INDEX idx_notifications_status ON notifications(status);
  `)],

  // workshop details on each card; delivery times come only from what the store recorded
  ['010_production_workspace', db => db.exec(`
    ALTER TABLE production_queue ADD COLUMN customer_name TEXT;
    ALTER TABLE production_queue ADD COLUMN frame_color TEXT;
    ALTER TABLE production_queue ADD COLUMN moss_type TEXT;
    ALTER TABLE production_queue ADD COLUMN requirements TEXT;
    ALTER TABLE production_queue ADD COLUMN assignee TEXT;
    ALTER TABLE production_queue ADD COLUMN materials TEXT;
    ALTER TABLE production_queue ADD COLUMN checklist TEXT;
    ALTER TABLE production_queue ADD COLUMN packaging TEXT;
    ALTER TABLE production_queue ADD COLUMN carrier TEXT;
    ALTER TABLE production_queue ADD COLUMN tracking TEXT;
    ALTER TABLE production_queue ADD COLUMN stage_changed_at TEXT;
    ALTER TABLE order_files ADD COLUMN production_id INTEGER;
    UPDATE production_queue SET delivered_at = (
      SELECT json_extract(o.data, '$.date_completed') FROM orders_cache o
      WHERE o.store_id = production_queue.store_id AND CAST(o.order_id AS TEXT) = production_queue.order_id)
    WHERE stage = 'pristatyta' AND delivered_at IS NULL;
  `)],

  // shop listings, the products they belong to, and dated costs (excluding VAT)
  ['011_catalog', db => db.exec(`
    CREATE TABLE catalog_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, model TEXT NOT NULL,
      size TEXT NOT NULL DEFAULT '', sku TEXT DEFAULT '', notes TEXT DEFAULT ''
    );
    CREATE TABLE catalog_listings (
      store_id TEXT NOT NULL, wc_id INTEGER NOT NULL, variation_id INTEGER NOT NULL DEFAULT 0,
      name TEXT, variant TEXT, size TEXT, frame TEXT, price REAL, currency TEXT, price_includes_tax INTEGER,
      tax_rate REAL, stock_status TEXT, status TEXT, image TEXT, url TEXT, sku TEXT, categories TEXT,
      product_id INTEGER NOT NULL, manual INTEGER NOT NULL DEFAULT 0, synced_at TEXT,
      PRIMARY KEY (store_id, wc_id, variation_id)
    );
    CREATE TABLE cost_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL,
      frame_cost REAL NOT NULL DEFAULT 0, moss_cost REAL NOT NULL DEFAULT 0, extras_cost REAL NOT NULL DEFAULT 0,
      consumption TEXT DEFAULT '', note TEXT DEFAULT '', source TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT DEFAULT (datetime('now'))
    );
  `)],

  ['012_quotes', db => db.exec(`
    CREATE TABLE quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'draft',
      version INTEGER NOT NULL DEFAULT 1, deal_id INTEGER, data TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE quote_versions (
      quote_id INTEGER NOT NULL, version INTEGER NOT NULL, status TEXT, data TEXT NOT NULL,
      saved_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (quote_id, version)
    );
  `)],

  ['013_classification_history', db => db.exec(`
    CREATE TABLE classification_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, summary TEXT NOT NULL, data TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')), undone_at TEXT
    );
  `)],

  // the sales stage and project details; status stays for the revenue rules
  ['014_b2b_workspace', db => db.exec(`
    ALTER TABLE custom_deals ADD COLUMN stage TEXT NOT NULL DEFAULT 'new';
    ALTER TABLE custom_deals ADD COLUMN company TEXT DEFAULT '';
    ALTER TABLE custom_deals ADD COLUMN inquiry TEXT DEFAULT '';
    ALTER TABLE custom_deals ADD COLUMN requirements TEXT DEFAULT '';
    ALTER TABLE custom_deals ADD COLUMN dimensions TEXT DEFAULT '';
    ALTER TABLE custom_deals ADD COLUMN follow_up TEXT DEFAULT '';
    ALTER TABLE custom_deals ADD COLUMN lost_reason TEXT DEFAULT '';
    ALTER TABLE custom_deals ADD COLUMN deposit_amount REAL NOT NULL DEFAULT 0;
    ALTER TABLE custom_deals ADD COLUMN paid_amount REAL NOT NULL DEFAULT 0;
    ALTER TABLE custom_deals ADD COLUMN expected_cost REAL;
    ALTER TABLE custom_deals ADD COLUMN vat_rate REAL NOT NULL DEFAULT 21;
    ALTER TABLE custom_deals ADD COLUMN thread_id INTEGER;
    UPDATE custom_deals SET stage = CASE status WHEN 'quoted' THEN 'sent' WHEN 'negotiating' THEN 'negotiating'
      WHEN 'won' THEN 'done' WHEN 'lost' THEN 'lost' ELSE 'new' END;
    UPDATE custom_deals SET paid_amount = amount WHERE status = 'won';
    CREATE TABLE deal_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, deal_id INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX idx_deal_events ON deal_events(deal_id);
  `)],

  // task owners, recurrence and reminder lead time; reversible client merges
  ['015_tasks_and_clients', db => db.exec(`
    ALTER TABLE todos ADD COLUMN assignee TEXT;
    ALTER TABLE todos ADD COLUMN repeat TEXT;
    ALTER TABLE todos ADD COLUMN remind_days INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE todos ADD COLUMN next_id INTEGER;
    ALTER TABLE clients ADD COLUMN alt_emails TEXT NOT NULL DEFAULT '';
    CREATE TABLE client_merges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kept_id INTEGER NOT NULL, removed TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE client_not_duplicates (a INTEGER NOT NULL, b INTEGER NOT NULL, PRIMARY KEY (a, b));
  `)],

  // website availability, one row per shop
  ['016_site_checks', db => db.exec(`
    CREATE TABLE site_checks (
      store_id TEXT PRIMARY KEY, checked_at TEXT, status INTEGER, ms INTEGER,
      fails INTEGER NOT NULL DEFAULT 0, last_ok TEXT, error TEXT
    );
  `)],

  // staff roles; the existing login becomes the owner
  ['017_staff_roles', db => db.exec(`
    ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'owner';
    ALTER TABLE users ADD COLUMN name TEXT NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
  `)],

  // bookkeeping: imported bank statements and their transactions
  ['018_bank_statements', db => db.exec(`
    CREATE TABLE bank_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT, filename TEXT NOT NULL, sha256 TEXT NOT NULL,
      row_count INTEGER NOT NULL, added INTEGER NOT NULL DEFAULT 0, checks TEXT NOT NULL, skipped TEXT NOT NULL,
      created_by INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE bank_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, import_id INTEGER NOT NULL REFERENCES bank_imports(id),
      dedupe_key TEXT NOT NULL UNIQUE, account TEXT NOT NULL, ref TEXT, booked_date TEXT NOT NULL, value_date TEXT,
      amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, orig_cents INTEGER, orig_currency TEXT,
      fee_cents INTEGER NOT NULL DEFAULT 0, balance_cents INTEGER,
      counterparty TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', reference TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX idx_bank_transactions_date ON bank_transactions(booked_date);
  `)],

  // which transactions the CRM itself wrote into the spreadsheet, and where
  ['019_bank_sheet_writes', db => db.exec(`
    CREATE TABLE bank_sheet_writes (
      transaction_id INTEGER PRIMARY KEY REFERENCES bank_transactions(id),
      tab TEXT NOT NULL, row_number INTEGER NOT NULL, type TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
      created_by INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `)],

  // invoices found for bank transactions
  ['020_bank_documents', db => db.exec(`
    CREATE TABLE bank_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sha256 TEXT NOT NULL UNIQUE, ext TEXT NOT NULL, source TEXT NOT NULL, filename TEXT NOT NULL,
      mail_from TEXT NOT NULL DEFAULT '', mail_subject TEXT NOT NULL DEFAULT '', mail_date TEXT NOT NULL DEFAULT '',
      number TEXT NOT NULL DEFAULT '', amounts TEXT NOT NULL DEFAULT '[]', proforma INTEGER NOT NULL DEFAULT 0, invoice INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL DEFAULT '', created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE bank_matches (
      transaction_id INTEGER NOT NULL REFERENCES bank_transactions(id), document_id INTEGER NOT NULL REFERENCES bank_documents(id),
      confidence TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'suggested',
      PRIMARY KEY (transaction_id, document_id)
    );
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
