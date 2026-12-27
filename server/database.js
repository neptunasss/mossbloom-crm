// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
// NEVER DROP accounting_entries OR invoices TABLES — they hold real business
// data (B2B income, expenses, invoices). Use ALTER TABLE / ADD COLUMN only.
// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!

const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const dbPath = path.join(DATA_DIR, 'mossbloom.db');

const isExisting = fs.existsSync(dbPath);
const db = new Database(dbPath);
const backupDir = path.join(DATA_DIR, 'backups');

// Consistent snapshot, including data still in the WAL file (a plain file copy misses it).
function backupTo(filename) {
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir);
  const dest = path.join(backupDir, filename);
  if (!fs.existsSync(dest)) {
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    console.log(`[db] backup created: backups/${filename}`);
  }
  return dest;
}

// One backup per day, keep the last 7
function dailyBackup() {
  backupTo(`mossbloom-${new Date().toISOString().slice(0, 10)}.db`);
  const files = fs.readdirSync(backupDir).filter(f => /^mossbloom-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  while (files.length > 7) fs.unlinkSync(path.join(backupDir, files.shift()));
}
if (isExisting) dailyBackup();

db.exec('PRAGMA journal_mode = WAL');
// Web server and outreach worker are separate processes sharing this file —
// wait up to 5s for the other process's write lock instead of failing.
db.exec('PRAGMA busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders_cache (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL,
    order_id INTEGER NOT NULL,
    customer_name TEXT,
    customer_email TEXT,
    status TEXT,
    total TEXT,
    currency TEXT,
    date_created TEXT,
    data TEXT NOT NULL,
    synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(store_id, order_id)
  );

  CREATE TABLE IF NOT EXISTS sync_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT,
    status TEXT,
    orders_fetched INTEGER DEFAULT 0,
    error_message TEXT,
    synced_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS custom_deals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT NOT NULL,
    customer_email TEXT DEFAULT '',
    customer_phone TEXT DEFAULT '',
    store_id TEXT DEFAULT 'custom',
    description TEXT NOT NULL,
    amount REAL DEFAULT 0,
    currency TEXT DEFAULT 'EUR',
    status TEXT DEFAULT 'pending',
    payment_method TEXT DEFAULT 'bank_transfer',
    notes TEXT DEFAULT '',
    deal_date TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS telegram_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL,
    order_id INTEGER NOT NULL,
    message_id INTEGER DEFAULT 0,
    sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(store_id, order_id)
  );



  CREATE TABLE IF NOT EXISTS order_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT,
    order_id INTEGER,
    deal_id INTEGER,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT DEFAULT 'application/pdf',
    file_size INTEGER DEFAULT 0,
    uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS accounting_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL DEFAULT 'income',
    source TEXT DEFAULT 'manual',
    store_id TEXT DEFAULT '',
    reference_id TEXT DEFAULT '',
    description TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    currency TEXT DEFAULT 'EUR',
    entry_date TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Migrations — add columns if they don't exist yet
try { db.exec('ALTER TABLE orders_cache ADD COLUMN producer_status TEXT'); } catch {}
try { db.exec('ALTER TABLE custom_deals ADD COLUMN product TEXT DEFAULT ""'); } catch {}
try { db.exec('ALTER TABLE custom_deals ADD COLUMN size TEXT DEFAULT ""'); } catch {}
try { db.exec('ALTER TABLE telegram_notifications ADD COLUMN reminded_at DATETIME'); } catch {}
try { db.exec("ALTER TABLE accounting_entries ADD COLUMN category TEXT DEFAULT 'Kita'"); } catch {}
try { db.exec("ALTER TABLE accounting_entries ADD COLUMN notes TEXT DEFAULT ''"); } catch {}
try { db.exec('ALTER TABLE order_files ADD COLUMN accounting_id INTEGER'); } catch {}
try {
  db.exec(`CREATE TABLE IF NOT EXISTS b2b_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    currency TEXT DEFAULT 'EUR',
    description TEXT DEFAULT '',
    has_invoice INTEGER DEFAULT 0,
    order_date TEXT NOT NULL,
    accounting_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
} catch {}
// Back-fill category for auto-synced entries
try { db.exec("UPDATE accounting_entries SET category='Pardavimai' WHERE source IN ('woocommerce','sandoriai') AND (category IS NULL OR category='Kita')"); } catch {}
// Normalize expense categories from Google Sheets
try { db.exec("UPDATE accounting_entries SET category='Žaliavos' WHERE type='expense' AND (description LIKE '%RĖMAI%' OR description LIKE '%REMAI%' OR description LIKE '%SAMANOS%')"); } catch {}
try { db.exec("UPDATE accounting_entries SET category='Darbo užmokestis' WHERE type='expense' AND description LIKE '%ALGA%'"); } catch {}
try { db.exec("UPDATE accounting_entries SET category='Mokesčiai' WHERE type='expense' AND (description LIKE '%PVM%' OR description LIKE '%SODRA%' OR description LIKE '%VMI%')"); } catch {}
try { db.exec("UPDATE accounting_entries SET category='Reklama' WHERE type='expense' AND (description LIKE '%GOOGLE ADS%' OR description LIKE '%FACEBOOK ADS%')"); } catch {}
try { db.exec("UPDATE accounting_entries SET category='Siuntimas' WHERE type='expense' AND description LIKE '%SIUNTIMO%'"); } catch {}
try { db.exec("UPDATE accounting_entries SET category='Paslaugos' WHERE type='expense' AND description LIKE '%B2B PASLAUGOS%'"); } catch {}
try { db.exec("UPDATE accounting_entries SET category='Kitos išlaidos' WHERE type='expense' AND (description LIKE '%KITOS PREKE%' OR description LIKE '%KITOS IŠLAIDOS%' OR description LIKE '%KITOS ISLAIDOS%')"); } catch {}
// Clean up (SF: TRUE/FALSE) suffix from imported descriptions
try { db.exec("UPDATE accounting_entries SET description = REPLACE(REPLACE(description, ' (SF: FALSE)', ''), ' (SF: TRUE)', '') WHERE description LIKE '%(SF:%'"); } catch {}
// Todos
try {
  db.exec(`CREATE TABLE IF NOT EXISTS todos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    priority TEXT DEFAULT 'medium',
    due_date TEXT,
    status TEXT DEFAULT 'pending',
    category TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    completed_at TEXT
  )`);
} catch {}

// Production queue
try {
  db.exec(`CREATE TABLE IF NOT EXISTS production_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT,
    store_id TEXT,
    order_number TEXT,
    product_name TEXT,
    product_size TEXT,
    product_image TEXT,
    country TEXT,
    country_flag TEXT,
    due_date TEXT,
    stage TEXT DEFAULT 'gauta',
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

// Products catalog
try {
  db.exec(`CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT UNIQUE,
    name TEXT,
    moss_type TEXT,
    store TEXT,
    frame_cost REAL,
    moss_cost REAL,
    extras_cost REAL,
    total_cost REAL,
    sell_price_eur REAL,
    sell_price_dkk REAL,
    gross_profit REAL,
    margin_pct REAL
  )`);

  const prow = db.prepare('SELECT COUNT(*) as cnt FROM products').get();
  if (prow.cnt === 0) {
    const SEED = [
      // LT - Ball moss
      {sku:'lt-30-ball',    name:'ø30cm — ball moss',   moss_type:'mini ball moss',     store:'LT', frame_cost:9.90,  moss_cost:12.47,  extras_cost:0,     sell_price_eur:79,     sell_price_dkk:null},
      {sku:'lt-40-ball',    name:'ø40cm — ball moss',   moss_type:'mini ball moss',     store:'LT', frame_cost:13.52, moss_cost:22.17,  extras_cost:0,     sell_price_eur:129,    sell_price_dkk:null},
      {sku:'lt-50-ball',    name:'ø50cm — ball moss',   moss_type:'pole moss (5) CN',   store:'LT', frame_cost:18.90, moss_cost:31.29,  extras_cost:0,     sell_price_eur:189,    sell_price_dkk:null},
      {sku:'lt-60-ball',    name:'ø60cm — ball moss',   moss_type:'pole moss (5) CN',   store:'LT', frame_cost:27.90, moss_cost:45.06,  extras_cost:0,     sell_price_eur:239,    sell_price_dkk:null},
      {sku:'lt-70-ball',    name:'ø70cm — ball moss',   moss_type:'pole moss (5) CN',   store:'LT', frame_cost:36.91, moss_cost:61.33,  extras_cost:0,     sell_price_eur:327.99, sell_price_dkk:null},
      {sku:'lt-80-ball',    name:'ø80cm — ball moss',   moss_type:'pole moss (5) CN',   store:'LT', frame_cost:48.59, moss_cost:80.10,  extras_cost:0,     sell_price_eur:399,    sell_price_dkk:null},
      {sku:'lt-90-ball',    name:'ø90cm — ball moss',   moss_type:'pole moss (5) CN',   store:'LT', frame_cost:61.20, moss_cost:101.38, extras_cost:0,     sell_price_eur:478,    sell_price_dkk:null},
      {sku:'lt-100-ball',   name:'ø100cm — ball moss',  moss_type:'pole moss (5) CN',   store:'LT', frame_cost:76.50, moss_cost:125.16, extras_cost:0,     sell_price_eur:599,    sell_price_dkk:null},
      {sku:'lt-120x30-ball',name:'120×30cm — ball moss',moss_type:'pole moss (5) CN',   store:'LT', frame_cost:25,    moss_cost:57.37,  extras_cost:0,     sell_price_eur:299,    sell_price_dkk:null},
      // LT - Mix
      {sku:'lt-30-mix',     name:'ø30cm — mix',         moss_type:'mix',                store:'LT', frame_cost:9.90,  moss_cost:15.41,  extras_cost:12.89, sell_price_eur:79,     sell_price_dkk:null},
      {sku:'lt-40-mix',     name:'ø40cm — mix',         moss_type:'mix',                store:'LT', frame_cost:13.52, moss_cost:27.40,  extras_cost:17.01, sell_price_eur:99,     sell_price_dkk:null},
      {sku:'lt-50-mix',     name:'ø50cm — mix',         moss_type:'mix',                store:'LT', frame_cost:18.90, moss_cost:42.81,  extras_cost:22.30, sell_price_eur:189,    sell_price_dkk:null},
      {sku:'lt-60-mix',     name:'ø60cm — mix',         moss_type:'mix',                store:'LT', frame_cost:27.90, moss_cost:61.64,  extras_cost:28.77, sell_price_eur:239,    sell_price_dkk:null},
      {sku:'lt-70-mix',     name:'ø70cm — mix',         moss_type:'mix',                store:'LT', frame_cost:36.91, moss_cost:83.90,  extras_cost:36.42, sell_price_eur:327.99, sell_price_dkk:null},
      {sku:'lt-80-mix',     name:'ø80cm — mix',         moss_type:'mix',                store:'LT', frame_cost:48.59, moss_cost:109.59, extras_cost:45.24, sell_price_eur:399,    sell_price_dkk:null},
      {sku:'lt-90-mix',     name:'ø90cm — mix',         moss_type:'mix',                store:'LT', frame_cost:61.20, moss_cost:138.70, extras_cost:55.24, sell_price_eur:478,    sell_price_dkk:null},
      {sku:'lt-100-mix',    name:'ø100cm — mix',        moss_type:'mix',                store:'LT', frame_cost:76.50, moss_cost:171.23, extras_cost:66.42, sell_price_eur:599,    sell_price_dkk:null},
      {sku:'lt-120x30-mix', name:'120×30cm — mix',      moss_type:'mix',                store:'LT', frame_cost:25,    moss_cost:78.49,  extras_cost:34.56, sell_price_eur:299,    sell_price_dkk:null},
      {sku:'lt-60x90-mix',  name:'60×90cm — mix',       moss_type:'mix',                store:'LT', frame_cost:25,    moss_cost:117.73, extras_cost:48.04, sell_price_eur:389,    sell_price_dkk:null},
      {sku:'lt-trio',       name:'TRIO bundle',          moss_type:'mini + pole (5) CN', store:'LT', frame_cost:42.30, moss_cost:65.93,  extras_cost:0,     sell_price_eur:349,    sell_price_dkk:null},
      // DK - Ball moss
      {sku:'dk-30-ball',    name:'ø30cm — ball moss',   moss_type:'mini ball',          store:'DK', frame_cost:9.90,  moss_cost:12.47,  extras_cost:0,     sell_price_eur:93.66,  sell_price_dkk:700},
      {sku:'dk-50-ball',    name:'ø50cm — ball moss',   moss_type:'pole (5) CN',        store:'DK', frame_cost:18.90, moss_cost:31.29,  extras_cost:0,     sell_price_eur:247.40, sell_price_dkk:1849},
      {sku:'dk-60-ball',    name:'ø60cm — ball moss',   moss_type:'pole (5) CN',        store:'DK', frame_cost:27.90, moss_cost:45.06,  extras_cost:0,     sell_price_eur:300.92, sell_price_dkk:2249},
      {sku:'dk-70-ball',    name:'ø70cm — ball moss',   moss_type:'pole (5) CN',        store:'DK', frame_cost:36.91, moss_cost:61.33,  extras_cost:0,     sell_price_eur:361.13, sell_price_dkk:2699},
      {sku:'dk-80-ball',    name:'ø80cm — ball moss',   moss_type:'pole (5) CN',        store:'DK', frame_cost:48.59, moss_cost:80.10,  extras_cost:0,     sell_price_eur:508.31, sell_price_dkk:3799},
      {sku:'dk-90-ball',    name:'ø90cm — ball moss',   moss_type:'pole (5) CN',        store:'DK', frame_cost:61.20, moss_cost:101.38, extras_cost:0,     sell_price_eur:642.11, sell_price_dkk:4799},
      {sku:'dk-100-ball',   name:'ø100cm — ball moss',  moss_type:'pole (5) CN',        store:'DK', frame_cost:76.50, moss_cost:125.16, extras_cost:0,     sell_price_eur:735.77, sell_price_dkk:5499},
      // DK - Mix
      {sku:'dk-50-mix',     name:'ø50cm — mix',         moss_type:'mix',                store:'DK', frame_cost:18.90, moss_cost:42.81,  extras_cost:22.30, sell_price_eur:240.71, sell_price_dkk:1799},
      {sku:'dk-60-mix',     name:'ø60cm — mix',         moss_type:'mix',                store:'DK', frame_cost:27.90, moss_cost:61.64,  extras_cost:28.77, sell_price_eur:320.99, sell_price_dkk:2399},
      {sku:'dk-70-mix',     name:'ø70cm — mix',         moss_type:'mix',                store:'DK', frame_cost:36.91, moss_cost:83.90,  extras_cost:36.42, sell_price_eur:401.27, sell_price_dkk:2999},
      {sku:'dk-80-mix',     name:'ø80cm — mix',         moss_type:'mix',                store:'DK', frame_cost:48.59, moss_cost:109.59, extras_cost:45.24, sell_price_eur:508.31, sell_price_dkk:3799},
      {sku:'dk-90-mix',     name:'ø90cm — mix',         moss_type:'mix',                store:'DK', frame_cost:61.20, moss_cost:138.70, extras_cost:55.24, sell_price_eur:628.73, sell_price_dkk:4699},
      {sku:'dk-100-mix',    name:'ø100cm — mix',        moss_type:'mix',                store:'DK', frame_cost:76.50, moss_cost:171.23, extras_cost:66.42, sell_price_eur:722.39, sell_price_dkk:5399},
      {sku:'dk-trio',       name:'TRIO bundle',          moss_type:'mini+pole5',         store:'DK', frame_cost:42.30, moss_cost:65.93,  extras_cost:0,     sell_price_eur:401.27, sell_price_dkk:2999},
    ];
    const ins = db.prepare(`
      INSERT OR IGNORE INTO products
        (sku,name,moss_type,store,frame_cost,moss_cost,extras_cost,total_cost,sell_price_eur,sell_price_dkk,gross_profit,margin_pct)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    for (const p of SEED) {
      const tc = p.frame_cost + p.moss_cost + p.extras_cost;
      const gp = p.sell_price_eur - tc;
      const mp = (gp / p.sell_price_eur) * 100;
      ins.run(p.sku, p.name, p.moss_type, p.store, p.frame_cost, p.moss_cost, p.extras_cost,
        Math.round(tc * 100) / 100, p.sell_price_eur, p.sell_price_dkk || null,
        Math.round(gp * 100) / 100, Math.round(mp * 100) / 100);
    }
    console.log(`[db] seeded ${SEED.length} products`);
  }

  // DK: set EUR price from DKK at 7.46, then correct margin for 21% LT VAT (idempotent)
  db.prepare(`
    UPDATE products
    SET sell_price_eur = ROUND(sell_price_dkk / 7.46 * 100) / 100,
        gross_profit   = ROUND((sell_price_dkk / 7.46 / 1.21 - total_cost) * 100) / 100,
        margin_pct     = ROUND((sell_price_dkk / 7.46 / 1.21 - total_cost) / (sell_price_dkk / 7.46 / 1.21) * 100 * 100) / 100
    WHERE store = 'DK' AND sell_price_dkk IS NOT NULL
  `).run();
} catch (e) {
  console.error('[db] products setup error:', e.message);
}

// WooCommerce product names per store
try { db.exec('ALTER TABLE products ADD COLUMN lt_name TEXT'); } catch {}
try { db.exec('ALTER TABLE products ADD COLUMN dk_name TEXT'); } catch {}

// Invoices — safe schema migration (NEVER drop — add missing columns instead)
try {
  const invCols = db.prepare('PRAGMA table_info(invoices)').all().map(c => c.name);
  if (invCols.length > 0 && !invCols.includes('series')) {
    db.exec("ALTER TABLE invoices ADD COLUMN series TEXT DEFAULT 'PAV'");
    console.log('[db] invoices: migrated — added series column');
  }
} catch {}
try {
  db.exec(`CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number TEXT UNIQUE,
    series TEXT DEFAULT 'PAV',
    issue_date TEXT,
    due_date TEXT,
    seller_name TEXT DEFAULT 'MB Sydzei',
    seller_code TEXT DEFAULT '306918032',
    seller_vat TEXT DEFAULT 'LT100017928619',
    seller_address TEXT DEFAULT 'Draugystės 1-takas 8, Raseiniai',
    seller_phone TEXT DEFAULT '+3706 31 333 13',
    seller_email TEXT DEFAULT 'info@bloom.lt',
    seller_bank TEXT DEFAULT 'Revolut',
    seller_iban TEXT DEFAULT 'LT353250018909471506',
    seller_signee TEXT DEFAULT 'Simonas Jovaišas',
    buyer_name TEXT,
    buyer_code TEXT,
    buyer_vat TEXT,
    buyer_address TEXT,
    line_items TEXT DEFAULT '[]',
    subtotal REAL DEFAULT 0,
    vat_amount REAL DEFAULT 0,
    total REAL DEFAULT 0,
    order_id TEXT,
    store_id TEXT,
    status TEXT DEFAULT 'draft',
    created_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

// Clients
try {
  db.exec(`CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT DEFAULT 'b2c',
    name TEXT,
    company TEXT,
    email TEXT,
    phone TEXT,
    address TEXT,
    country TEXT,
    company_code TEXT,
    vat_code TEXT,
    notes TEXT,
    source TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_email ON clients(email) WHERE email IS NOT NULL AND email != ''`);
} catch {}

// Soft-delete flag for WC orders (B2B are hard-deleted)
try { db.exec('ALTER TABLE orders_cache ADD COLUMN hidden INTEGER DEFAULT 0'); } catch {}

// Settings (seller details for invoices)
try {
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`);
  const si = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  si.run('seller_name', 'UAB Mossbloom');
  si.run('seller_address', '');
  si.run('seller_vat', '');
  si.run('seller_bank', '');
  si.run('seller_iban', '');
} catch {}

// Order source tagging
try {
  db.exec(`CREATE TABLE IF NOT EXISTS order_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(store_id, order_id)
  )`);
} catch {}

// ── Cold email outreach module (new, isolated — no existing tables/routes touched) ──

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_domains (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    domain TEXT NOT NULL,
    daily_limit INTEGER DEFAULT 100,
    status TEXT DEFAULT 'active',
    created_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_mailboxes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    domain_id INTEGER,
    email TEXT NOT NULL,
    display_name TEXT,
    smtp_host TEXT,
    smtp_port INTEGER,
    smtp_user TEXT,
    smtp_pass TEXT,
    imap_host TEXT,
    imap_port INTEGER,
    imap_user TEXT,
    imap_pass TEXT,
    daily_limit INTEGER DEFAULT 30,
    hourly_limit INTEGER DEFAULT 5,
    warmup_mode INTEGER DEFAULT 1,
    warmup_day INTEGER DEFAULT 0,
    warmup_start_limit INTEGER DEFAULT 3,
    warmup_end_limit INTEGER DEFAULT 30,
    bounce_rate REAL DEFAULT 0,
    status TEXT DEFAULT 'warmup',
    created_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_name TEXT,
    first_name TEXT,
    last_name TEXT,
    email TEXT,
    phone TEXT,
    website TEXT,
    industry TEXT,
    city TEXT,
    country TEXT,
    status TEXT DEFAULT 'new',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'draft',
    daily_limit INTEGER,
    track_opens INTEGER DEFAULT 1,
    track_clicks INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_campaign_mailboxes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    mailbox_id INTEGER NOT NULL
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_campaign_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    lead_id INTEGER NOT NULL,
    status TEXT DEFAULT 'pending',
    added_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_sequences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    step_number INTEGER NOT NULL,
    subject TEXT,
    body_html TEXT,
    body_text TEXT,
    delay_days INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_email_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    lead_id INTEGER NOT NULL,
    mailbox_id INTEGER,
    sequence_id INTEGER,
    scheduled_at TEXT,
    sent_at TEXT,
    status TEXT DEFAULT 'pending',
    message_id TEXT,
    open_count INTEGER DEFAULT 0,
    last_opened_at TEXT,
    error_message TEXT
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_id INTEGER,
    lead_id INTEGER,
    mailbox_id INTEGER,
    received_at TEXT,
    subject TEXT,
    body_text TEXT,
    is_bounce INTEGER DEFAULT 0,
    sentiment TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_suppressions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    reason TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_system_settings (
    key TEXT PRIMARY KEY,
    value TEXT
  )`);
  const osi = db.prepare('INSERT OR IGNORE INTO outreach_system_settings (key, value) VALUES (?, ?)');
  osi.run('global_paused', 'false');
  osi.run('hourly_system_limit', '50');
  // Safety default: worker logs what it would send but never sends until
  // this is switched to 'false' manually.
  osi.run('dry_run', 'true');
  osi.run('yolo_mode', 'false');
  // Campaign send window (Europe/Vilnius); days 0 = Sunday … 6 = Saturday
  osi.run('send_24_7', 'false');
  osi.run('send_days', '1,2,3,4,5');
  osi.run('send_start_hour', '8');
  osi.run('send_end_hour', '17');
} catch {}

// Outreach worker columns/tables
try { db.exec('ALTER TABLE outreach_email_queue ADD COLUMN subject TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_email_queue ADD COLUMN in_reply_to TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_email_queue ADD COLUMN thread_references TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_email_queue ADD COLUMN claimed_at TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_email_queue ADD COLUMN dry_run_at TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN warmup_daily_limit INTEGER'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN warmup_last_date TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN next_send_at TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN consecutive_smtp_errors INTEGER DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN pause_reason TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN imap_uidvalidity TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN imap_last_uid INTEGER'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN imap_last_check_at TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_replies ADD COLUMN from_email TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_replies ADD COLUMN message_id TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_replies ADD COLUMN deal_id INTEGER'); } catch {}
try { db.exec("ALTER TABLE outreach_leads ADD COLUMN list_name TEXT DEFAULT ''"); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN paused_until TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_email_queue ADD COLUMN retry_count INTEGER DEFAULT 0'); } catch {}

// Warmup (seed inboxes) — per-mailbox switch + pacing on outreach_mailboxes
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN seed_warmup_enabled INTEGER DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN seed_warmup_started_at TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN next_warmup_at TEXT'); } catch {}
try { db.exec('ALTER TABLE outreach_mailboxes ADD COLUMN warmup_smtp_errors INTEGER DEFAULT 0'); } catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_warmup_seeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    provider TEXT DEFAULT 'other',
    smtp_host TEXT, smtp_port INTEGER, smtp_user TEXT, smtp_pass TEXT,
    imap_host TEXT, imap_port INTEGER, imap_user TEXT, imap_pass TEXT,
    can_automate INTEGER DEFAULT 1,
    status TEXT DEFAULT 'active',
    last_error TEXT,
    last_check_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_warmup_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mailbox_id INTEGER,
    seed_id INTEGER,
    direction TEXT NOT NULL,
    subject TEXT,
    message_id TEXT,
    in_reply_to TEXT,
    references_header TEXT,
    code TEXT,
    status TEXT DEFAULT 'sent',
    error TEXT,
    sent_at TEXT,
    landed_in TEXT DEFAULT 'unknown',
    rescued_from_spam INTEGER DEFAULT 0,
    flagged INTEGER DEFAULT 0,
    opened_at TEXT,
    replied_at TEXT,
    reply_planned INTEGER,
    reply_due_at TEXT,
    continue_due_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_wu_msg_mailbox_sent ON outreach_warmup_messages(mailbox_id, direction, sent_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_wu_msg_code ON outreach_warmup_messages(code)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_wu_msg_message_id ON outreach_warmup_messages(message_id)');
} catch {}
try {
  db.prepare("INSERT OR IGNORE INTO outreach_system_settings (key, value) VALUES ('warmup_enabled', 'false')").run();
} catch {}
// Seed providers: gmail / google_workspace / other_imap / receive_only
try { db.exec('ALTER TABLE outreach_warmup_seeds ADD COLUMN spam_folder TEXT'); } catch {}
try { db.exec("UPDATE outreach_warmup_seeds SET provider = 'other_imap' WHERE provider IS NULL OR provider NOT IN ('gmail', 'google_workspace', 'other_imap', 'receive_only')"); } catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_worker_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT DEFAULT (datetime('now')),
    level TEXT NOT NULL,
    mailbox_id INTEGER,
    message TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_outreach_worker_log_ts ON outreach_worker_log(timestamp)');
} catch {}

try {
  db.exec(`CREATE TABLE IF NOT EXISTS outreach_processed_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mailbox_id INTEGER NOT NULL,
    message_key TEXT NOT NULL,
    result TEXT,
    processed_at TEXT DEFAULT (datetime('now')),
    UNIQUE(mailbox_id, message_key)
  )`);
} catch {}

try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_outreach_queue_status_sched ON outreach_email_queue(status, scheduled_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_outreach_queue_mailbox_sent ON outreach_email_queue(mailbox_id, sent_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_outreach_queue_lead ON outreach_email_queue(lead_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_outreach_queue_message_id ON outreach_email_queue(message_id)');
} catch {}

// Migrate old deal statuses → pipeline statuses
db.exec(`
  UPDATE custom_deals SET status = 'lead'        WHERE status = 'pending';
  UPDATE custom_deals SET status = 'negotiating' WHERE status = 'processing';
  UPDATE custom_deals SET status = 'won'         WHERE status = 'completed';
  UPDATE custom_deals SET status = 'lost'        WHERE status = 'cancelled';
`);


// ── Versioned migrations (each runs once, in a transaction, after a backup) ──
require('./migrations')(db, { backupTo, isExisting });

// Create default admin user if not exists
const existing = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
if (!existing) {
  // no built-in password: without ADMIN_PASSWORD a random one is made and shown once
  const password = process.env.ADMIN_PASSWORD || require('crypto').randomBytes(12).toString('base64url');
  if (!process.env.ADMIN_PASSWORD) console.log(`First login: admin / ${password}`);
  const hash = bcrypt.hashSync(password, 10);
  db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run('admin', hash);
  console.log('Admin user created (password from ADMIN_PASSWORD)');
}

db.backupTo = backupTo;
db.dailyBackup = dailyBackup;
module.exports = db;
